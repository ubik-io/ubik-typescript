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

import type { AuthClient } from "../auth-client.js";
import {
  ConnectionError,
  NotFoundError,
  PermissionDeniedError,
  StepUpRequiredError,
  UBIKError,
} from "../errors.js";
import type { HttpClient, HttpClientRequest, HttpClientResponse } from "../http-client.js";
import type { WebSocketClient } from "../websocket-client.js";
import { readText } from "./body.js";

/** Timeout of a file download or upload. */
export const FILE_TIMEOUT_MS = 10 * 60_000;

/** Used when a step-up challenge has no max_age, as the UBIK web app does. */
const DEFAULT_STEP_UP_MAX_AGE_SECONDS = 60;

export interface TransportOptions {
  host: string;
  orgId: string;
  httpClient: HttpClient;
  /** Opens the websockets; undefined in a browser without one. */
  webSocketClient: WebSocketClient | undefined;
  authClient: AuthClient;
  /** True when the client signs in with an API key, false with the app's own authClient. */
  usesApiKey: boolean;
  /** Timeout of each API call. */
  timeoutMs: number;
  /** Sent in Node only: browsers set their own. */
  userAgent: string | undefined;
}

export interface ApiRequest {
  method: HttpClientRequest["method"];
  /** The path under the host, e.g. "/api/v1/webhook/list". */
  path: string;
  /** Query values, encoded by the transport. */
  query?: Record<string, string>;
  /** Sent as JSON. */
  body?: unknown;
  /** Sent as they are, instead of a JSON body (a multipart upload). */
  content?: { type: string; bytes: Uint8Array };
  /** Other request headers (the upload's FileID and OrgID). */
  headers?: Record<string, string>;
  /** The scopes this call needs. */
  scopes: string[];
  /** Overrides the client's timeout, e.g. for an upload. */
  timeoutMs?: number;
  /** Cancels the call. */
  signal?: AbortSignal;
}

/** Sends the API calls of one client. */
export class Transport {
  readonly orgId: string;
  readonly #options: TransportOptions;

  constructor(options: TransportOptions) {
    this.orgId = options.orgId;
    this.#options = options;
  }

  /**
   * Sends an API call and returns its JSON answer (undefined when the body is
   * empty). When the API refuses the token (401), gets a new one and sends
   * once more, if the AuthClient can invalidate.
   */
  async request<T>(request: ApiRequest): Promise<T> {
    const requestId = crypto.randomUUID();
    const response = await this.#call(request, requestId);
    const text = await read(response, requestId, request.signal);
    if (text === "") {
      return undefined as T;
    }
    try {
      return JSON.parse(text) as T;
    } catch (error) {
      throw new UBIKError("The answer isn't JSON", response.status, requestId, {
        cause: error,
      });
    }
  }

  /**
   * Sends an API call whose answer is a file, and returns the file as it
   * comes. Refusals are the same errors as request()'s.
   */
  async requestFile(request: ApiRequest): Promise<ReadableStream<Uint8Array>> {
    const response = await this.#call(request, crypto.randomUUID());
    return response.body;
  }

  /** The host, for the websocket routes. */
  get host(): string {
    return this.#options.host;
  }

  /**
   * True when the client signs in with an API key: the call conversation
   * reads ask it for a scope a person may not have.
   */
  get usesApiKey(): boolean {
    return this.#options.usesApiKey;
  }

  /** Opens the websockets; undefined in a browser without one. */
  get webSocketClient(): WebSocketClient | undefined {
    return this.#options.webSocketClient;
  }

  /** Sent in Node only. */
  get userAgent(): string | undefined {
    return this.#options.userAgent;
  }

  /**
   * An access token for these scopes, for a websocket opening: it goes in
   * the Authorization header only, never in a URL.
   */
  async accessToken(scopes: string[]): Promise<string> {
    return getToken(this.#options.authClient, scopes, "");
  }

  /**
   * Drops the cached token for these scopes, when the AuthClient can: the
   * next accessToken() gets a new one (a websocket opening refused with 401).
   */
  invalidateToken(scopes: string[]): void {
    this.#options.authClient.invalidate?.(scopes);
  }

  /**
   * Opens the file at a signed storage link. The link holds its own
   * signature: the access token is never sent to it.
   */
  async download(url: string): Promise<ReadableStream<Uint8Array>> {
    const headers: Record<string, string> = {};
    if (this.#options.userAgent !== undefined) {
      headers["User-Agent"] = this.#options.userAgent;
    }
    let response: HttpClientResponse;
    try {
      response = await this.#options.httpClient.makeRequest({
        method: "GET",
        url,
        headers,
        body: null,
        timeoutMs: FILE_TIMEOUT_MS,
      });
    } catch (error) {
      throw new ConnectionError(`Downloading the file failed: ${describe(error)}`, "", {
        cause: error,
      });
    }
    if (response.status !== 200) {
      // Frees the connection: the error page isn't read.
      await response.body.cancel().catch(() => {});
      throw new UBIKError(
        `Downloading the file failed: HTTP ${response.status}`,
        response.status,
        "",
      );
    }
    return response.body;
  }

  /**
   * Sends an API call and returns its 2xx answer, body not read; any other
   * status is an error. Sends once more with a new token after a 401.
   */
  async #call(request: ApiRequest, requestId: string): Promise<HttpClientResponse> {
    const { authClient } = this.#options;
    let response = await this.#send(request, requestId, false);
    if (isSuccess(response)) {
      return response;
    }
    let text = await read(response, requestId, request.signal);
    if (response.status === 401 && !isStepUp(text) && authClient.invalidate !== undefined) {
      authClient.invalidate(request.scopes);
      response = await this.#send(request, requestId, true);
      if (isSuccess(response)) {
        return response;
      }
      text = await read(response, requestId, request.signal);
    }
    throw toError(response.status, text, requestId);
  }

  /** retry: the call was already sent once with this request id. */
  async #send(request: ApiRequest, requestId: string, retry: boolean): Promise<HttpClientResponse> {
    const { host, httpClient, authClient, timeoutMs, userAgent } = this.#options;
    // The request id support can search for: none until the API got the call.
    const sentId = retry ? requestId : "";
    const token = await getToken(authClient, request.scopes, sentId);
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      "UBIK-Req-Id": requestId,
    };
    if (userAgent !== undefined) {
      headers["User-Agent"] = userAgent;
    }
    Object.assign(headers, request.headers);
    let body: string | Uint8Array | null = null;
    if (request.content !== undefined) {
      headers["Content-Type"] = request.content.type;
      body = request.content.bytes;
    } else if (request.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(request.body);
    }
    request.signal?.throwIfAborted();
    const sent: HttpClientRequest = {
      method: request.method,
      url: host + request.path + queryString(request.query),
      headers,
      body,
      timeoutMs: request.timeoutMs ?? timeoutMs,
    };
    if (request.signal !== undefined) {
      sent.signal = request.signal;
    }
    try {
      return await httpClient.makeRequest(sent);
    } catch (error) {
      // A cancelled call rejects with the signal's reason, as fetch does.
      if (request.signal?.aborted === true) {
        throw request.signal.reason;
      }
      throw new ConnectionError(`The request failed: ${describe(error)}`, requestId, {
        cause: error,
      });
    }
  }
}

/** The errors getToken threw: the token's, not the API call's. */
const tokenErrors = new WeakSet<UBIKError>();

/**
 * True when the error is about getting the access token (the AuthClient or
 * the token endpoint), not the API call's own answer.
 */
export function isTokenError(error: unknown): boolean {
  return error instanceof UBIKError && tokenErrors.has(error);
}

/** The AuthClient's token, or the UBIKError saying why there is none. */
async function getToken(authClient: AuthClient, scopes: string[], sentId: string): Promise<string> {
  let token: unknown;
  try {
    token = await authClient.getAccessToken(scopes);
  } catch (error) {
    throw tokenError(
      error instanceof UBIKError
        ? error
        : new UBIKError(`Getting an access token failed: ${describe(error)}`, 0, sentId, {
            cause: error,
          }),
    );
  }
  if (typeof token !== "string" || token === "") {
    throw tokenError(
      new UBIKError("Getting an access token failed: the AuthClient gave no token", 0, sentId),
    );
  }
  return token;
}

function tokenError(error: UBIKError): UBIKError {
  tokenErrors.add(error);
  return error;
}

async function read(
  response: HttpClientResponse,
  requestId: string,
  signal?: AbortSignal,
): Promise<string> {
  try {
    return await readText(response.body);
  } catch (error) {
    if (signal?.aborted === true) {
      throw signal.reason;
    }
    throw new ConnectionError(`Reading the answer failed: ${describe(error)}`, requestId, {
      cause: error,
    });
  }
}

export function queryString(query: Record<string, string> | undefined): string {
  if (query === undefined) {
    return "";
  }
  const parts = Object.entries(query).map(
    ([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`,
  );
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

function isSuccess(response: HttpClientResponse): boolean {
  return response.status >= 200 && response.status < 300;
}

function isStepUp(body: string): boolean {
  return body.includes("insufficient_user_authentication");
}

/** The error for a status outside 2xx. The message is the API's plain-text answer. */
function toError(status: number, body: string, requestId: string): UBIKError {
  const trimmed = body.trim();
  const message = trimmed === "" ? `HTTP ${status}` : trimmed;
  if (status === 401 && isStepUp(body)) {
    const match = /max_age="?(\d+)"?/.exec(body);
    const maxAge = match?.[1] === undefined ? 0 : Number.parseInt(match[1], 10);
    return new StepUpRequiredError(
      message,
      requestId,
      maxAge > 0 ? maxAge : DEFAULT_STEP_UP_MAX_AGE_SECONDS,
    );
  }
  switch (status) {
    case 403:
      return new PermissionDeniedError(message, requestId);
    case 404:
      return new NotFoundError(message, requestId);
    default:
      return new UBIKError(message, status, requestId);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
