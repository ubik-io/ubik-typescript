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

import { UBIKError } from "./errors.js";

/**
 * Opens the websockets of a UBIK client (ubik.storage().subscribe(),
 * ubik.audio().subscribe(), ubik.audio().upload()). The default one, in
 * Node, is UBIK.createNodeWebSocketClient(); in a browser, pass
 * UBIK.createBrowserWebSocketClient(); an app passes its own to open them
 * another way.
 */
export interface WebSocketClient {
  /**
   * Opens one websocket. Called again for each reconnection, with the
   * AuthClient's valid access token (renewed after a 401).
   */
  open(request: WebSocketClientRequest): WebSocketClientSocket;
}

export interface WebSocketClientRequest {
  /** The full URL: host, path and query. It never holds the token. */
  url: string;
  /** Authorization ("Bearer <token>"), and User-Agent in Node. */
  headers: Record<string, string>;
}

/**
 * The part of a websocket this library uses: the browser's WebSocket and
 * Node's both are one.
 */
export interface WebSocketClientSocket {
  /** 0 connecting, 1 open, 2 closing, 3 closed. */
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  /** "message" events carry the text in `data`. */
  addEventListener(
    type: "open" | "message" | "close" | "error",
    listener: (event: { data?: unknown }) => void,
  ): void;
}

/** A browser's WebSocket constructor: it takes a URL only. */
export type WebSocketConstructor = new (url: string) => WebSocketClientSocket;

/** Node's WebSocket constructor (undici): it also takes headers. */
export type NodeWebSocketConstructor = new (
  url: string,
  init: { headers: Record<string, string> },
) => WebSocketClientSocket;

function globalWebSocket<T>(): T | undefined {
  return (globalThis as unknown as { WebSocket?: T }).WebSocket;
}

/**
 * The default WebSocketClient in Node: Node's built-in WebSocket (Node 22.3
 * or later), with the token in the Authorization header. The token never
 * goes in a URL.
 */
export class NodeWebSocketClient implements WebSocketClient {
  readonly #webSocket: NodeWebSocketConstructor | undefined;

  constructor(webSocket?: NodeWebSocketConstructor) {
    this.#webSocket = webSocket;
  }

  open(request: WebSocketClientRequest): WebSocketClientSocket {
    const WebSocket = this.#webSocket ?? globalWebSocket<NodeWebSocketConstructor>();
    if (WebSocket === undefined) {
      throw new UBIKError(
        "Following a status needs Node 22.3 or later: its built-in WebSocket sends the token in a header",
        0,
        "",
      );
    }
    return new WebSocket(request.url, { headers: request.headers });
  }
}

/**
 * A WebSocketClient for a web page, never the default. A browser can't put
 * headers on a websocket, so it moves the token from the Authorization
 * header to the access_token URL parameter, the subscribe routes' second
 * way to take it, and sends no other header. The routes also check the
 * page's Origin: only pages on UBIK's own site pass.
 */
export class BrowserWebSocketClient implements WebSocketClient {
  readonly #webSocket: WebSocketConstructor | undefined;

  constructor(webSocket?: WebSocketConstructor) {
    this.#webSocket = webSocket;
  }

  open(request: WebSocketClientRequest): WebSocketClientSocket {
    const WebSocket = this.#webSocket ?? globalWebSocket<WebSocketConstructor>();
    if (WebSocket === undefined) {
      throw new UBIKError("This browser has no WebSocket", 0, "");
    }
    let url = request.url;
    const token = /^Bearer (.+)$/.exec(request.headers.Authorization ?? "")?.[1];
    if (token !== undefined) {
      url += `${url.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`;
    }
    return new WebSocket(url);
  }
}
