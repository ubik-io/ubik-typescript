/*
 * Copyright 2026 UBIK inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { ConnectionError, StepUpRequiredError, UBIKError } from "../errors.js";
import type { SubscribeOptions, Subscription } from "../subscription.js";
import type { WebSocketClient, WebSocketClientSocket } from "../websocket-client.js";
import { type BackoffSettings, ExponentialBackoff } from "./backoff.js";
import { base64Decode } from "./base64.js";
import { isTokenError, queryString, type Transport } from "./transport.js";

/**
 * How the subscriptions reconnect. Internal, not exported by the package;
 * the tests set them.
 * - The backoff curve (Firestore's): 1 s, times 1.5, up to 60 s, ±50% jitter.
 * - healthyAfterMs: a socket open this long resets the curve (Firestore's
 *   HEALTHY_TIMEOUT_MS): its next reconnection waits nothing.
 * - silenceLimitMs: the routes send PING every 20 seconds; a socket silent
 *   three times as long is gone (a connection dropped without a close).
 * - firstOpeningAttempts: openings tried, on the backoff curve, before
 *   subscribe() gives up with a ConnectionError (no subscription exists yet
 *   to close, so it doesn't try forever).
 * - renewalProofAfterMs: after a RECONNECT_SOON, the old socket shows it
 *   missed nothing by a message this long after the next one opened. The
 *   route answers an opening a moment before it starts sending to it, so a
 *   message right after the opening shows nothing. A PING comes every 20 s.
 * - renewalCloseMarginMs: how far from the announced time a close can be. Any
 *   earlier, the server is stopping: it may have stopped sending updates
 *   before the PINGs. Any later, the old socket is closed here.
 */
export const reconnectSettings: BackoffSettings & {
  healthyAfterMs: number;
  silenceLimitMs: number;
  firstOpeningAttempts: number;
  openingTimeoutMs: number;
  renewalProofAfterMs: number;
  renewalCloseMarginMs: number;
  /** Waits before an opening; the tests record the delays instead. */
  pause: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
} = {
  initialDelayMs: 1_000,
  backoffFactor: 1.5,
  maxDelayMs: 60_000,
  random: () => Math.random(),
  now: () => Date.now(),
  healthyAfterMs: 10_000,
  silenceLimitMs: 60_000,
  firstOpeningAttempts: 3,
  // An opening is one round trip through the load balancer (TLS, then the
  // upgrade). Node's WebSocket waits without limit for a server that never
  // answers. 30 s is the shortest backend timeout of the load balancer in
  // front of these routes (the converter's): past it, the load balancer has
  // given up too. It is half the 60 s the SDK gives a whole call
  // (UBIK.DEFAULT_TIMEOUT_MS), which includes reading a body.
  openingTimeoutMs: 30_000,
  renewalProofAfterMs: 2_000,
  renewalCloseMarginMs: 2_000,
  pause: (ms, signal) => pause(ms, signal),
};

/** One message of a subscribe route, either way. */
interface SubscribeMessage {
  type: string;
  data_base64: string;
}

/** A subscribe route: its path, query and scopes. */
export interface SubscribeRoute {
  path: string;
  query: Record<string, string>;
  scopes: string[];
  /** The route's own message types besides DATA: each one's data, decoded, goes to its callback. */
  onMessage?: Record<string, (data: unknown) => unknown>;
}

/**
 * Follows a subscribe route: opens its websocket (the token in the
 * Authorization header only, never in a URL), gives each DATA message to
 * onUpdate and answers PING. Resolves once the first opening is open;
 * rejects with the route's refusal (NotFoundError, 410, 500...). Then
 * reconnects on its own, forever, until close() or the signal.
 */
export async function subscribe<T>(
  transport: Transport,
  route: SubscribeRoute,
  options: SubscribeOptions<T>,
): Promise<Subscription> {
  if (typeof options?.onUpdate !== "function") {
    throw new Error("onUpdate is required");
  }
  const subscription = new ReconnectingSubscription<T>(transport, route, options);
  await subscription.start();
  return { close: () => subscription.close() };
}

/** What one opening gave. */
type Outcome =
  | { kind: "open" }
  | { kind: "closed" }
  | { kind: "retry"; refusal: UBIKError | undefined }
  | { kind: "stop"; error: UBIKError };

/**
 * How a failed opening is handled:
 * - retry: no answer (ConnectionError), the token endpoint failing (5xx), or
 *   the route busy or stopping (502, 503, 504);
 * - retry-max: 429, the server asks for less load (Firestore's resetToMax);
 * - new-token: the route refused the token (401): a new one, once;
 * - stop: anything trying again can't fix: the route's own 500, 404, 403,
 *   410, a token refused by the token endpoint (401 invalid_grant, 400
 *   invalid_scope), an AuthClient that failed or gave no token.
 */
export function classify(error: UBIKError): "retry" | "retry-max" | "new-token" | "stop" {
  if (error instanceof ConnectionError) {
    return "retry";
  }
  if (error.statusCode === 429) {
    return "retry-max";
  }
  if (isTokenError(error)) {
    return error.statusCode >= 500 ? "retry" : "stop";
  }
  if ([502, 503, 504].includes(error.statusCode)) {
    return "retry";
  }
  if (error.statusCode === 401 && !(error instanceof StepUpRequiredError)) {
    return "new-token";
  }
  return "stop";
}

/**
 * Calls one of the caller's callbacks. A throw, or a promise it returns
 * that rejects, is dropped: a caller's bug never ends the subscription or
 * the process, and nothing is logged.
 */
function callSafely<A extends unknown[]>(
  callback: ((...args: A) => unknown) | undefined,
  ...args: A
): void {
  if (callback === undefined) {
    return;
  }
  try {
    const result = callback(...args);
    if (typeof (result as PromiseLike<unknown> | undefined)?.then === "function") {
      (result as PromiseLike<unknown>).then(undefined, () => {});
    }
  } catch {}
}

/** A clock that the computer's time being set doesn't move. */
const monotonicNow = (): number => performance.now();

/** The socket a planned renewal replaced, still delivering until it closes. */
interface RetiringSocket {
  socket: SubscribeSocket;
  /** The socket that took over. */
  successor: SubscribeSocket;
  /** When the successor opened (monotonicNow()). */
  openedAt: number;
  /** When the server said it would close it (monotonicNow()). */
  closesAt: number;
  /** It gave a message renewalProofAfterMs after the successor opened. */
  proven: boolean;
  /** Closes it here if the server's close never comes. */
  timer: ReturnType<typeof setTimeout>;
}

class ReconnectingSubscription<T> {
  readonly #transport: Transport;
  readonly #route: SubscribeRoute;
  readonly #options: SubscribeOptions<T>;
  readonly #url: string;
  readonly #client: WebSocketClient;
  readonly #backoff = new ExponentialBackoff(reconnectSettings);
  /** Aborts on close() or the caller's signal: stops a pause or a request. */
  readonly #closing = new AbortController();
  readonly #signal: AbortSignal;
  #closed = false;
  #socket: SubscribeSocket | undefined;
  /** The next socket, opening after a RECONNECT_SOON. */
  #next: SubscribeSocket | undefined;
  /** The previous socket, after a RECONNECT_SOON, until it closes. */
  #retiring: RetiringSocket | undefined;
  /** An update may have been missed: onReconnect, once the socket shows it works. */
  #missed = false;
  #swapping = false;
  /** Openings given up after openingTimeoutMs, for start()'s error. */
  #timeouts = 0;
  /** The first opening succeeded: subscribe() returned. */
  #started = false;
  /** The socket closed while the next one was opening. */
  #droppedWhileSwapping = false;
  /** A 401 already got a new token: another one in a row stops. */
  #newTokenTried = false;
  #healthy: ReturnType<typeof setTimeout> | undefined;
  readonly #onAbort = (): void => this.close();

  constructor(transport: Transport, route: SubscribeRoute, options: SubscribeOptions<T>) {
    this.#transport = transport;
    this.#route = route;
    this.#options = options;
    this.#client = webSocketClientOf(transport);
    this.#url = transport.host.replace(/^http/, "ws") + route.path + queryString(route.query);
    this.#signal =
      options.signal === undefined
        ? this.#closing.signal
        : AbortSignal.any([options.signal, this.#closing.signal]);
  }

  async start(): Promise<void> {
    const signal = this.#options.signal;
    signal?.throwIfAborted();
    signal?.addEventListener("abort", this.#onAbort, { once: true });
    try {
      const attempts = reconnectSettings.firstOpeningAttempts;
      let last: UBIKError | undefined;
      for (let attempt = 1; attempt <= attempts; attempt++) {
        await reconnectSettings.pause(this.#backoff.nextDelayMs(), this.#signal);
        this.#backoff.attempted();
        const outcome = await this.#openOnce();
        switch (outcome.kind) {
          case "open":
            this.#started = true;
            return;
          case "closed":
            throw signal?.reason;
          case "stop":
            throw outcome.error;
          case "retry":
            last = outcome.refusal ?? last;
        }
      }
      if (last !== undefined) {
        throw last;
      }
      const timedOut =
        this.#timeouts > 0
          ? `, ${this.#timeouts} of them timed out after ${reconnectSettings.openingTimeoutMs} ms,`
          : "";
      throw new ConnectionError(
        `The websocket ${this.#route.path} was never accepted: ${attempts} openings failed${timedOut} while the route answered a plain GET as one it would open (400 Bad Request)`,
        "",
      );
    } catch (error) {
      this.close();
      throw signal?.aborted === true ? signal.reason : error;
    }
  }

  /** Closes the sockets, a pending reconnection and every timer; idempotent. */
  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#closing.abort(new ConnectionError("The subscription was closed", ""));
    this.#options.signal?.removeEventListener("abort", this.#onAbort);
    clearTimeout(this.#healthy);
    this.#socket?.close();
    this.#socket = undefined;
    this.#next?.close();
    this.#next = undefined;
    this.#takeRetiring();
  }

  /**
   * A new socket, with the AuthClient's valid token in its header (renewed
   * after a 401); not open yet.
   */
  async #newSocket(): Promise<SubscribeSocket> {
    const transport = this.#transport;
    const token = await transport.accessToken(this.#route.scopes);
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (transport.userAgent !== undefined) {
      headers["User-Agent"] = transport.userAgent;
    }
    const socket: SubscribeSocket = new SubscribeSocket(
      this.#client.open({ url: this.#url, headers }),
      (data) => this.#receive(socket, data),
      () => this.#dropped(socket),
    );
    return socket;
  }

  /**
   * One opening. A failed one is asked why with a plain GET: a websocket
   * hides the status of a refusal, and the route checks the token, the
   * organization, the id and the status before it looks for a websocket
   * opening.
   */
  async #openOnce(): Promise<Outcome> {
    let socket: SubscribeSocket;
    try {
      socket = await this.#newSocket();
    } catch (error) {
      if (this.#closed) {
        return { kind: "closed" };
      }
      return this.#failed(asUBIKError(error, this.#route));
    }
    if (this.#closed) {
      socket.close();
      return { kind: "closed" };
    }
    this.#socket = socket;
    const opened = await socket.opened;
    if (this.#closed) {
      // close() already closed it: never handed over.
      return { kind: "closed" };
    }
    if (opened) {
      this.#isOpen();
      return { kind: "open" };
    }
    if (socket.timedOut) {
      this.#timeouts++;
    }
    this.#socket = undefined;
    let refusal: UBIKError | undefined;
    try {
      refusal = await askWhy(this.#transport, this.#route, this.#signal);
    } catch (error) {
      if (this.#closed) {
        return { kind: "closed" };
      }
      return { kind: "stop", error: asUBIKError(error, this.#route) };
    }
    if (this.#closed) {
      return { kind: "closed" };
    }
    return refusal === undefined ? { kind: "retry", refusal } : this.#failed(refusal);
  }

  #failed(error: UBIKError): Outcome {
    switch (classify(error)) {
      case "retry":
        return { kind: "retry", refusal: error };
      case "retry-max":
        // Reconnections only: subscribe() waits for its first opening, which
        // keeps the normal curve (about 2.5 s for 3 tries), then rejects with the 429.
        if (this.#started) {
          this.#backoff.resetToMax();
        }
        return { kind: "retry", refusal: error };
      case "new-token":
        if (this.#newTokenTried) {
          return { kind: "stop", error };
        }
        this.#newTokenTried = true;
        this.#transport.invalidateToken(this.#route.scopes);
        return { kind: "retry", refusal: error };
      case "stop":
        return { kind: "stop", error };
    }
  }

  /** A socket opened: the curve resets once it stays up. */
  #isOpen(): void {
    this.#newTokenTried = false;
    clearTimeout(this.#healthy);
    this.#healthy = setTimeout(() => this.#backoff.reset(), reconnectSettings.healthyAfterMs);
  }

  #receive(socket: SubscribeSocket, data: unknown): void {
    // The current socket, and during a planned renewal the next one or the
    // previous one: both deliver, so an update can come twice.
    const retiring = this.#retiring?.socket === socket ? this.#retiring : undefined;
    if (socket !== this.#socket && socket !== this.#next && retiring === undefined) {
      return;
    }
    if (
      retiring !== undefined &&
      monotonicNow() - retiring.openedAt >= reconnectSettings.renewalProofAfterMs
    ) {
      retiring.proven = true;
    }
    const message = parseMessage(data);
    if (message === undefined) {
      return;
    }
    if (this.#missed) {
      this.#callOnReconnect();
      if (this.#closed) {
        // onReconnect called close().
        return;
      }
    }
    switch (message.type) {
      case "PING":
        socket.send(JSON.stringify({ type: "PONG", data_base64: message.data_base64 }));
        return;
      case "RECONNECT_SOON":
        // The server closes this socket soon (a load balancer's limit): the
        // next one opens now, with no wait, and replaces it once open.
        if (socket === this.#socket) {
          void this.#swap(closesAt(message.data_base64));
        }
        return;
    }
    // Of the route's own; a type this library doesn't know yet is skipped.
    const callback =
      message.type === "DATA"
        ? (this.#options.onUpdate as (data: unknown) => unknown)
        : this.#route.onMessage?.[message.type];
    if (callback === undefined) {
      return;
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(new TextDecoder().decode(base64Decode(message.data_base64)));
    } catch {
      return;
    }
    callSafely(callback, decoded);
  }

  /**
   * Opens the next socket while the current one still works. Once open, it
   * takes over, and the previous one keeps delivering until the server closes
   * it: closed here at once, it could lose an update the next one doesn't get
   * either. If the opening fails, the current one stays; when it closes, the
   * normal reconnection runs.
   */
  async #swap(closesAt: number | undefined): Promise<void> {
    if (this.#swapping || this.#closed) {
      return;
    }
    this.#swapping = true;
    let socket: SubscribeSocket | undefined;
    let opened = false;
    try {
      socket = await this.#newSocket();
      if (!this.#closed) {
        this.#next = socket;
        opened = await socket.opened;
      }
    } catch {}
    this.#next = undefined;
    this.#swapping = false;
    if (this.#closed) {
      socket?.close();
      return;
    }
    const dropped = this.#droppedWhileSwapping;
    this.#droppedWhileSwapping = false;
    if (opened && socket !== undefined) {
      const old = this.#socket;
      // Still retiring the one before: no time left to see whether it missed
      // an update.
      const unfinished = this.#takeRetiring() !== undefined;
      this.#socket = socket;
      this.#isOpen();
      if (old !== undefined && closesAt !== undefined && !unfinished) {
        this.#retire(old, socket, closesAt);
        return;
      }
      old?.close();
      this.#callOnReconnect();
      return;
    }
    socket?.close();
    if (dropped) {
      void this.#reconnect();
    }
  }

  /** Keeps the previous socket until the server closes it, as announced. */
  #retire(socket: SubscribeSocket, successor: SubscribeSocket, closesAt: number): void {
    const now = monotonicNow();
    this.#retiring = {
      socket,
      successor,
      openedAt: now,
      closesAt,
      proven: false,
      timer: setTimeout(
        () => this.#retired(),
        Math.max(0, closesAt - now) + reconnectSettings.renewalCloseMarginMs,
      ),
    };
  }

  /** Closes the previous socket and forgets it. */
  #takeRetiring(): RetiringSocket | undefined {
    const retiring = this.#retiring;
    this.#retiring = undefined;
    if (retiring !== undefined) {
      clearTimeout(retiring.timer);
      retiring.socket.close();
    }
    return retiring;
  }

  /**
   * The previous socket is done. An update may have been missed when it
   * closed early, or never showed it still worked once its successor was open
   * (a computer that slept, a dead connection). What ended it may have ended
   * the successor too, so onReconnect waits for the successor's next message
   * (a PING at most 20 s later), or for the reconnection that replaces it:
   * called once, when reading again can work.
   */
  #retired(): void {
    const retiring = this.#takeRetiring();
    // The successor closed too: its reconnection calls onReconnect.
    if (retiring === undefined || retiring.successor !== this.#socket) {
      return;
    }
    const early = monotonicNow() < retiring.closesAt - reconnectSettings.renewalCloseMarginMs;
    if (early || !retiring.proven) {
      this.#missed = true;
    }
  }

  #callOnReconnect(): void {
    this.#missed = false;
    callSafely(this.#options.onReconnect);
  }

  /** The open socket closed, failed or went silent: reconnect. */
  #dropped(socket: SubscribeSocket): void {
    if (this.#retiring?.socket === socket) {
      this.#retired();
      return;
    }
    if (this.#socket !== socket || this.#closed) {
      return;
    }
    this.#socket = undefined;
    clearTimeout(this.#healthy);
    if (this.#swapping) {
      // The next socket is opening: it takes over, or the reconnection runs then.
      this.#droppedWhileSwapping = true;
      return;
    }
    void this.#reconnect();
  }

  /** Reopens on the backoff curve, forever, until open, closed or refused for good. */
  async #reconnect(): Promise<void> {
    for (;;) {
      try {
        await reconnectSettings.pause(this.#backoff.nextDelayMs(), this.#signal);
      } catch {
        return;
      }
      this.#backoff.attempted();
      let outcome: Outcome;
      try {
        outcome = await this.#openOnce();
      } catch (error) {
        if (this.#closed) {
          return;
        }
        outcome = { kind: "stop", error: asUBIKError(error, this.#route) };
      }
      switch (outcome.kind) {
        case "closed":
          return;
        case "open":
          this.#callOnReconnect();
          return;
        case "stop":
          this.#stop(outcome.error);
          return;
        case "retry":
          if (this.#closed) {
            return;
          }
      }
    }
  }

  #stop(error: UBIKError): void {
    this.close();
    callSafely(this.#options.onError, error);
  }
}

function asUBIKError(error: unknown, route: SubscribeRoute): UBIKError {
  return error instanceof UBIKError
    ? error
    : new UBIKError(`Opening the websocket ${route.path} failed`, 0, "", { cause: error });
}

/** The body of the routes' 400 to a plain GET, sent by gorilla's http.Error (trimmed). */
const NOT_A_WEBSOCKET_OPENING = "Bad Request";

/**
 * The refusal the route gives a plain GET, or undefined when it would open
 * the socket: 400 "Bad Request" (the websocket library's answer to a request
 * that isn't a websocket opening; the routes' own 400, "Missing org_id", is a
 * refusal) or 503 (the service is stopping). A failure to get the token is
 * always that failure, whatever its status: it never means "would open".
 */
export async function askWhy(
  transport: Transport,
  route: SubscribeRoute,
  signal: AbortSignal | undefined,
): Promise<UBIKError | undefined> {
  try {
    const request: Parameters<Transport["request"]>[0] = {
      method: "GET",
      path: route.path,
      query: route.query,
      scopes: route.scopes,
    };
    if (signal !== undefined) {
      request.signal = signal;
    }
    await transport.request<unknown>(request);
    return undefined;
  } catch (error) {
    if (!(error instanceof UBIKError)) {
      throw error;
    }
    if (isTokenError(error)) {
      return error;
    }
    const wouldOpen =
      error.statusCode === 503 ||
      (error.statusCode === 400 && error.message === NOT_A_WEBSOCKET_OPENING);
    return wouldOpen ? undefined : error;
  }
}

/** Waits ms; rejects with the signal's reason when it aborts. */
export function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function webSocketClientOf(transport: Transport): WebSocketClient {
  const client = transport.webSocketClient;
  if (client === undefined) {
    throw new UBIKError(
      "Following a status in a browser needs a webSocketClient: pass webSocketClient: UBIK.createBrowserWebSocketClient() to new UBIK()",
      0,
      "",
    );
  }
  return client;
}

/**
 * One websocket of a subscription. onData gets each message; onDropped is
 * called once when an open socket closes, fails or goes silent, never after
 * close().
 */
class SubscribeSocket {
  /** True once open, false when the opening failed. */
  readonly opened: Promise<boolean>;
  readonly #socket: WebSocketClientSocket;
  readonly #onDropped: () => void;
  #ended = false;
  #silence: ReturnType<typeof setTimeout> | undefined;
  #opening: ReturnType<typeof setTimeout> | undefined;
  /** Settles opened; #end() resolves it to false if the socket never opened. */
  #settle: (opened: boolean) => void = () => {};
  /** The opening was given up after openingTimeoutMs. */
  timedOut = false;

  constructor(
    socket: WebSocketClientSocket,
    onData: (data: unknown) => void,
    onDropped: () => void,
  ) {
    this.#socket = socket;
    this.#onDropped = onDropped;
    let isOpen = false;
    this.opened = new Promise((resolve) => {
      this.#settle = resolve;
      // No answer to the opening in time: it failed, and the socket is closed.
      this.#opening = setTimeout(() => {
        if (!isOpen) {
          this.timedOut = true;
          this.#end();
          resolve(false);
        }
      }, reconnectSettings.openingTimeoutMs);
      socket.addEventListener("open", () => {
        clearTimeout(this.#opening);
        if (this.#ended) {
          resolve(true);
          return;
        }
        isOpen = true;
        this.#watchSilence();
        resolve(true);
      });
      // Node fires error, then close, for a refused opening; either settles it
      // (on Node 22.11 close may never come after the error).
      const end = (): void => {
        if (!isOpen) {
          this.#end();
          resolve(false);
          return;
        }
        this.#drop();
      };
      socket.addEventListener("error", end);
      socket.addEventListener("close", end);
    });
    socket.addEventListener("message", (event) => {
      if (this.#ended) {
        return;
      }
      this.#watchSilence();
      onData(event.data);
    });
  }

  send(data: string): void {
    try {
      this.#socket.send(data);
    } catch {}
  }

  /** Closes it without calling onDropped. */
  close(): void {
    this.#end();
  }

  #drop(): void {
    if (this.#ended) {
      return;
    }
    this.#end();
    this.#onDropped();
  }

  #watchSilence(): void {
    clearTimeout(this.#silence);
    this.#silence = setTimeout(() => this.#drop(), reconnectSettings.silenceLimitMs);
  }

  #end(): void {
    if (this.#ended) {
      return;
    }
    this.#ended = true;
    clearTimeout(this.#silence);
    clearTimeout(this.#opening);
    // Closed before it opened: a client that never fires close can't leave
    // the opening waiting (no effect once opened has settled).
    this.#settle(false);
    try {
      // CONNECTING (0) or OPEN (1).
      if (this.#socket.readyState <= 1) {
        this.#socket.close();
      }
    } catch {}
  }
}

/**
 * When the server closes the socket (monotonicNow()), from a RECONNECT_SOON's close_in_ms;
 * undefined when it doesn't say.
 */
function closesAt(dataBase64: string): number | undefined {
  try {
    const data = JSON.parse(new TextDecoder().decode(base64Decode(dataBase64))) as {
      close_in_ms?: unknown;
    } | null;
    const closeInMs = data?.close_in_ms;
    if (typeof closeInMs === "number" && closeInMs > 0) {
      return monotonicNow() + closeInMs;
    }
  } catch {}
  return undefined;
}

function parseMessage(data: unknown): SubscribeMessage | undefined {
  if (typeof data !== "string") {
    return undefined;
  }
  try {
    const message = JSON.parse(data) as Partial<SubscribeMessage> | null;
    if (typeof message?.type === "string" && typeof message.data_base64 === "string") {
      return { type: message.type, data_base64: message.data_base64 };
    }
  } catch {}
  return undefined;
}
