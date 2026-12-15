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
import { queryString, type Transport } from "./transport.js";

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
 */
export const reconnectSettings: BackoffSettings & {
  healthyAfterMs: number;
  silenceLimitMs: number;
  firstOpeningAttempts: number;
} = {
  initialDelayMs: 1_000,
  backoffFactor: 1.5,
  maxDelayMs: 60_000,
  random: () => Math.random(),
  now: () => Date.now(),
  healthyAfterMs: 10_000,
  silenceLimitMs: 60_000,
  firstOpeningAttempts: 3,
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
type OpeningResult = "open" | "retry" | "closed" | UBIKError;

/**
 * A refusal worth trying again: the route would open the socket (askWhy gave
 * undefined), no answer came (0), or the service is busy or stopping.
 */
function retryable(refusal: UBIKError): boolean {
  return [0, 429, 502, 503, 504].includes(refusal.statusCode);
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
      for (let attempt = 1; attempt <= attempts; attempt++) {
        await pause(this.#backoff.nextDelayMs(), this.#signal);
        this.#backoff.attempted();
        const result = await this.#openOnce();
        if (result === "open") {
          return;
        }
        if (result === "closed") {
          throw signal?.reason;
        }
        if (result !== "retry") {
          throw result;
        }
      }
      throw new ConnectionError(
        `Opening the websocket ${this.#route.path} failed ${attempts} times`,
        "",
      );
    } catch (error) {
      this.close();
      throw signal?.aborted === true ? signal.reason : error;
    }
  }

  /** Closes the socket, a pending reconnection and every timer; idempotent. */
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
  }

  /**
   * One opening, with a fresh token. A failed one is asked why with a plain
   * GET: a websocket hides the status of a refusal, and the route checks the
   * token, the organization, the id and the status before it looks for a
   * websocket opening. A 401 drops the token: the next opening gets a new one.
   */
  async #openOnce(): Promise<OpeningResult> {
    const transport = this.#transport;
    const token = await transport.accessToken(this.#route.scopes);
    if (this.#closed) {
      return "closed";
    }
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (transport.userAgent !== undefined) {
      headers["User-Agent"] = transport.userAgent;
    }
    const socket = new SubscribeSocket(
      this.#client.open({ url: this.#url, headers }),
      (data) => this.#receive(socket, data),
      () => this.#dropped(socket),
    );
    this.#socket = socket;
    const opened = await socket.opened;
    if (this.#closed) {
      // close() already closed it: never handed over.
      return "closed";
    }
    if (opened) {
      clearTimeout(this.#healthy);
      this.#healthy = setTimeout(() => this.#backoff.reset(), reconnectSettings.healthyAfterMs);
      return "open";
    }
    this.#socket = undefined;
    const refusal = await askWhy(transport, this.#route, this.#signal);
    if (this.#closed) {
      return "closed";
    }
    if (refusal === undefined || retryable(refusal)) {
      return "retry";
    }
    if (refusal.statusCode === 401 && !(refusal instanceof StepUpRequiredError)) {
      transport.invalidateToken(this.#route.scopes);
      return "retry";
    }
    return refusal;
  }

  #receive(socket: SubscribeSocket, data: unknown): void {
    if (this.#socket !== socket) {
      return;
    }
    const message = parseMessage(data);
    if (message === undefined) {
      return;
    }
    if (message.type === "PING") {
      socket.send(JSON.stringify({ type: "PONG", data_base64: message.data_base64 }));
      return;
    }
    if (message.type !== "DATA") {
      return;
    }
    let update: T;
    try {
      update = JSON.parse(new TextDecoder().decode(base64Decode(message.data_base64))) as T;
    } catch {
      return;
    }
    this.#options.onUpdate(update);
  }

  /** The open socket closed, failed or went silent: reconnect. */
  #dropped(socket: SubscribeSocket): void {
    if (this.#socket !== socket || this.#closed) {
      return;
    }
    this.#socket = undefined;
    clearTimeout(this.#healthy);
    void this.#reconnect();
  }

  /** Reopens on the backoff curve, forever, until open, closed or refused for good. */
  async #reconnect(): Promise<void> {
    for (;;) {
      let result: OpeningResult;
      try {
        await pause(this.#backoff.nextDelayMs(), this.#signal);
        this.#backoff.attempted();
        result = await this.#openOnce();
      } catch (error) {
        if (this.#closed) {
          return;
        }
        // No token or no answer: try again; anything else stops.
        if (error instanceof UBIKError && retryable(error)) {
          continue;
        }
        this.#stop(
          error instanceof UBIKError
            ? error
            : new UBIKError(`Reconnecting ${this.#route.path} failed`, 0, "", { cause: error }),
        );
        return;
      }
      if (result === "closed") {
        return;
      }
      if (result === "open") {
        this.#options.onReconnect?.();
        return;
      }
      if (result !== "retry") {
        this.#stop(result);
        return;
      }
    }
  }

  #stop(error: UBIKError): void {
    this.close();
    this.#options.onError?.(error);
  }
}

/**
 * The refusal the route gives a plain GET, or undefined when it would open
 * the socket (400: not a websocket opening; 503: the service is stopping).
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
    if (error instanceof UBIKError && error.statusCode !== 400 && error.statusCode !== 503) {
      return error;
    }
    if (error instanceof UBIKError) {
      return undefined;
    }
    throw error;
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

  constructor(
    socket: WebSocketClientSocket,
    onData: (data: unknown) => void,
    onDropped: () => void,
  ) {
    this.#socket = socket;
    this.#onDropped = onDropped;
    let isOpen = false;
    this.opened = new Promise((resolve) => {
      socket.addEventListener("open", () => {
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
    try {
      // CONNECTING (0) or OPEN (1).
      if (this.#socket.readyState <= 1) {
        this.#socket.close();
      }
    } catch {}
  }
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
