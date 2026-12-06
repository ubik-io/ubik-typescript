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
import { readText } from "./body.js";

/** Timeout of a file download or upload. */
export const FILE_TIMEOUT_MS = 10 * 60_000;

/** Used when a step-up challenge has no max_age, as the UBIK web app does. */
const DEFAULT_STEP_UP_MAX_AGE_SECONDS = 60;

export interface TransportOptions {
  host: string;
  orgId: string;
  httpClient: HttpClient;
  authClient: AuthClient;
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
  /** The scopes this call needs. */
  scopes: string[];
  /** Overrides the client's timeout, e.g. for an upload. */
  timeoutMs?: number;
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
    const { authClient } = this.#options;

    let response = await this.#send(request, requestId);
    let text = await read(response, requestId);
    if (response.status === 401 && !isStepUp(text) && authClient.invalidate !== undefined) {
      authClient.invalidate(request.scopes);
      response = await this.#send(request, requestId);
      text = await read(response, requestId);
    }

    if (response.status >= 200 && response.status < 300) {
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
    throw toError(response.status, text, requestId);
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

  async #send(request: ApiRequest, requestId: string): Promise<HttpClientResponse> {
    const { host, httpClient, authClient, timeoutMs, userAgent } = this.#options;
    let token: unknown;
    try {
      token = await authClient.getAccessToken(request.scopes);
    } catch (error) {
      if (isUBIKError(error)) {
        throw error;
      }
      // Nothing was sent, so there is no request id to give support.
      throw new UBIKError(`Getting an access token failed: ${describe(error)}`, 0, "", {
        cause: error,
      });
    }
    if (typeof token !== "string" || token === "") {
      throw new UBIKError("Getting an access token failed: the AuthClient gave no token", 0, "");
    }
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      "UBIK-Req-Id": requestId,
    };
    if (userAgent !== undefined) {
      headers["User-Agent"] = userAgent;
    }
    let body: string | null = null;
    if (request.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(request.body);
    }
    try {
      return await httpClient.makeRequest({
        method: request.method,
        url: host + request.path + queryString(request.query),
        headers,
        body,
        timeoutMs: request.timeoutMs ?? timeoutMs,
      });
    } catch (error) {
      throw new ConnectionError(`The request failed: ${describe(error)}`, requestId, {
        cause: error,
      });
    }
  }
}

async function read(response: HttpClientResponse, requestId: string): Promise<string> {
  try {
    return await readText(response.body);
  } catch (error) {
    throw new ConnectionError(`Reading the answer failed: ${describe(error)}`, requestId, {
      cause: error,
    });
  }
}

function queryString(query: Record<string, string> | undefined): string {
  if (query === undefined) {
    return "";
  }
  const parts = Object.entries(query).map(
    ([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`,
  );
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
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

/**
 * A UBIKError, also one from the package's other build (ES module or
 * CommonJS), which instanceof doesn't recognise.
 */
function isUBIKError(error: unknown): error is UBIKError {
  if (error instanceof UBIKError) {
    return true;
  }
  const fields = error as { statusCode?: unknown; requestId?: unknown } | null;
  return (
    error instanceof Error &&
    typeof fields?.statusCode === "number" &&
    typeof fields.requestId === "string"
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
