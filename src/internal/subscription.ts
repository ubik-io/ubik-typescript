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

import { ConnectionError, UBIKError } from "../errors.js";
import type { Subscription } from "../subscription.js";
import { base64Decode } from "./base64.js";
import { nodeProcess } from "./runtime.js";
import { queryString, type Transport } from "./transport.js";

/**
 * The subscribe routes send PING every 20 seconds: a socket silent three
 * times as long is gone (a connection dropped without a close).
 */
const SILENCE_LIMIT_MS = 60_000;

/** Openings tried when the route would open the socket but the opening failed. */
const OPEN_ATTEMPTS = 3;

/**
 * The pauses of the subscribe websockets, in milliseconds. Internal, not
 * exported by the package; the tests shorten them.
 * - openRetryDelayMs: before trying a failed opening again.
 * - reopenDelayMs: before opening again a socket that closed or went silent
 *   (ubik.audio().upload()).
 */
export const timings = { openRetryDelayMs: 250, reopenDelayMs: 1_000 };

/** The websocket of Node (undici): it takes headers, a browser's doesn't. */
interface NodeWebSocket {
  readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
}
type NodeWebSocketConstructor = new (
  url: string,
  init: { headers: Record<string, string> },
) => NodeWebSocket;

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

/** What opening a subscribe route gave. */
export type Opening<T> =
  | { kind: "open"; subscription: SocketSubscription<T> }
  | { kind: "refused"; error: UBIKError };

/**
 * Opens a subscribe route's websocket, the token in the Authorization header
 * only. A refused opening is asked again as a plain GET, through the
 * transport: a websocket hides the status of a refusal, and the route checks
 * the token, the organization, the id and the status (410, 500) before it
 * looks for a websocket opening. That GET is then refused for not being one
 * (400) when the route would open the socket: the opening is tried again.
 */
export async function openSubscription<T>(
  transport: Transport,
  route: SubscribeRoute,
  signal: AbortSignal | undefined,
): Promise<Opening<T>> {
  const WebSocket = nodeWebSocket();
  const url = transport.host.replace(/^http/, "ws") + route.path + queryString(route.query);
  for (let attempt = 1; attempt <= OPEN_ATTEMPTS; attempt++) {
    if (attempt > 1) {
      await pause(timings.openRetryDelayMs, signal);
    }
    signal?.throwIfAborted();
    const token = await transport.accessToken(route.scopes);
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (transport.userAgent !== undefined) {
      headers["User-Agent"] = transport.userAgent;
    }
    const socket = new WebSocket(url, { headers });
    const subscription = new SocketSubscription<T>(socket, signal);
    if (await subscription.opened) {
      // Aborted while it opened: the socket is closed, never handed over.
      if (signal?.aborted === true) {
        subscription.close();
        throw signal.reason;
      }
      return { kind: "open", subscription };
    }
    signal?.throwIfAborted();
    const refusal = await askWhy(transport, route, signal);
    if (refusal !== undefined) {
      return { kind: "refused", error: refusal };
    }
  }
  throw new ConnectionError(
    `Opening the websocket ${route.path} failed ${OPEN_ATTEMPTS} times`,
    "",
  );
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

function nodeWebSocket(): NodeWebSocketConstructor {
  const WebSocket = (globalThis as unknown as { WebSocket?: NodeWebSocketConstructor }).WebSocket;
  if (nodeProcess() === undefined || WebSocket === undefined) {
    throw new UBIKError(
      "Following a status needs Node 22.3 or later: a browser's websocket can't send the token in a header, and this library never puts it in a URL",
      0,
      "",
    );
  }
  return WebSocket;
}

/** An open subscribe websocket: its DATA messages, decoded. */
export class SocketSubscription<T> implements Subscription<T> {
  /** True once open, false when the opening failed. */
  readonly opened: Promise<boolean>;
  readonly #socket: NodeWebSocket;
  readonly #signal: AbortSignal | undefined;
  readonly #queue: T[] = [];
  #ended: { error: unknown } | undefined;

  #wake: (() => void) | undefined;
  #silence: ReturnType<typeof setTimeout> | undefined;
  readonly #onAbort = (): void => this.#end(this.#signal?.reason);

  constructor(socket: NodeWebSocket, signal: AbortSignal | undefined) {
    this.#socket = socket;
    this.#signal = signal;
    let isOpen = false;
    this.opened = new Promise((resolve) => {
      socket.addEventListener("open", () => {
        isOpen = true;
        this.#watchSilence();
        resolve(true);
      });
      // Node fires error, then close, for a refused opening; either settles it.
      socket.addEventListener("error", () => {
        if (!isOpen) {
          resolve(false);
        }
        this.#end(new ConnectionError("The websocket failed", ""));
      });
      socket.addEventListener("close", () => {
        if (!isOpen) {
          resolve(false);
        }
        this.#end(new ConnectionError("The websocket closed", ""));
      });
    });
    socket.addEventListener("message", (event) => this.#receive(event.data));
    if (signal?.aborted === true) {
      this.#end(signal.reason);
    } else if (signal !== undefined) {
      signal.addEventListener("abort", this.#onAbort, { once: true });
    }
  }

  /** Closes the websocket: the iteration ends. */
  close(): void {
    this.#end(undefined);
  }

  async *[Symbol.asyncIterator](): AsyncIterator<T> {
    try {
      for (;;) {
        const next = this.#queue.shift();
        if (next !== undefined) {
          yield next;
          continue;
        }
        if (this.#ended !== undefined) {
          if (this.#ended.error !== undefined) {
            throw this.#ended.error;
          }
          return;
        }
        await new Promise<void>((resolve) => {
          this.#wake = resolve;
        });
      }
    } finally {
      this.close();
    }
  }

  #receive(data: unknown): void {
    if (this.#ended !== undefined) {
      return;
    }
    this.#watchSilence();
    const message = parseMessage(data);
    if (message === undefined) {
      return;
    }
    if (message.type === "PING") {
      this.#socket.send(JSON.stringify({ type: "PONG", data_base64: message.data_base64 }));
      return;
    }
    if (message.type !== "DATA") {
      return;
    }
    try {
      const text = new TextDecoder().decode(base64Decode(message.data_base64));
      this.#queue.push(JSON.parse(text) as T);
    } catch {
      return;
    }
    this.#notify();
  }

  #watchSilence(): void {
    clearTimeout(this.#silence);
    this.#silence = setTimeout(
      () => this.#end(new ConnectionError("The websocket went silent", "")),
      SILENCE_LIMIT_MS,
    );
  }

  /** Ends the iteration, with the error to throw once the queue is read. */
  #end(error: unknown): void {
    if (this.#ended !== undefined) {
      return;
    }
    this.#ended = { error };
    clearTimeout(this.#silence);
    this.#signal?.removeEventListener("abort", this.#onAbort);
    // A cancel drops what was not read yet.
    if (this.#signal?.aborted === true) {
      this.#queue.length = 0;
    }
    try {
      // CONNECTING (0) or OPEN (1).
      if (this.#socket.readyState <= 1) {
        this.#socket.close();
      }
    } catch {}
    this.#notify();
  }

  #notify(): void {
    const wake = this.#wake;
    this.#wake = undefined;
    wake?.();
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
