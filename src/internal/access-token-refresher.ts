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

import { type ApiKeyCredentials, signAssertion } from "../api-key-credentials.js";
import type { AuthClient } from "../auth-client.js";
import { ConnectionError, UBIKError } from "../errors.js";
import type { HttpClient, HttpClientResponse } from "../http-client.js";
import { readText } from "./body.js";

export const TOKEN_PATH = "/api/v1/auth/oauth/token";
const JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";
/** A token is renewed this long before it expires. */
const RENEW_BEFORE_EXPIRY_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

interface AccessToken {
  value: string;
  renewAt: number;
}

/**
 * Gets access tokens with an API key, and keeps one per scope set until it
 * is about to expire.
 */
export class AccessTokenRefresher implements AuthClient {
  readonly #credentials: ApiKeyCredentials;
  readonly #tokenUrl: string;
  readonly #httpClient: HttpClient;
  readonly #headers: Record<string, string>;
  readonly #now: () => number;
  readonly #tokens = new Map<string, AccessToken>();
  readonly #pending = new Map<string, Promise<string>>();

  constructor(
    credentials: ApiKeyCredentials,
    host: string,
    httpClient: HttpClient,
    userAgent: string | undefined,
    now: () => number = Date.now,
  ) {
    this.#credentials = credentials;
    this.#tokenUrl = host + TOKEN_PATH;
    this.#httpClient = httpClient;
    this.#headers = {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    };
    if (userAgent !== undefined) {
      this.#headers["User-Agent"] = userAgent;
    }
    this.#now = now;
  }

  getAccessToken(scopes: string[]): Promise<string> {
    const key = scopeKey(scopes);
    const token = this.#tokens.get(key);
    if (token !== undefined && this.#now() < token.renewAt) {
      return Promise.resolve(token.value);
    }
    // Calls for the same scopes at the same time share one token request.
    let pending = this.#pending.get(key);
    if (pending === undefined) {
      pending = this.#requestToken(key).finally(() => this.#pending.delete(key));
      this.#pending.set(key, pending);
    }
    return pending;
  }

  invalidate(scopes: string[]): void {
    this.#tokens.delete(scopeKey(scopes));
  }

  async #requestToken(scope: string): Promise<string> {
    const now = this.#now();
    const requestId = crypto.randomUUID();
    // Each jti is accepted once, so every request signs a new assertion.
    const assertion = await signAssertion(
      this.#credentials,
      this.#tokenUrl,
      Math.floor(now / 1000),
      crypto.randomUUID(),
    );
    const body = new URLSearchParams({ grant_type: JWT_BEARER, assertion, scope }).toString();

    let response: HttpClientResponse;
    let text: string;
    try {
      response = await this.#httpClient.makeRequest({
        method: "POST",
        url: this.#tokenUrl,
        headers: { ...this.#headers, "UBIK-Req-Id": requestId },
        body,
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
      text = await readText(response.body);
    } catch (error) {
      throw new ConnectionError(`Getting an access token failed: ${describe(error)}`, requestId, {
        cause: error,
      });
    }

    const json = parseObject(text);
    if (response.status !== 200) {
      throw new UBIKError(
        `Getting an access token failed: ${describeError(json, response.status)}`,
        response.status,
        requestId,
      );
    }
    const accessToken = json.access_token;
    const expiresIn = json.expires_in;
    if (
      typeof accessToken !== "string" ||
      accessToken === "" ||
      typeof expiresIn !== "number" ||
      !(expiresIn > 0)
    ) {
      throw new UBIKError(
        "Getting an access token failed: the response has no access_token or expires_in",
        response.status,
        requestId,
      );
    }
    const lifetimeMs = expiresIn * 1000;
    const renewBeforeMs =
      lifetimeMs < 2 * RENEW_BEFORE_EXPIRY_MS ? lifetimeMs / 2 : RENEW_BEFORE_EXPIRY_MS;
    this.#tokens.set(scope, { value: accessToken, renewAt: now + lifetimeMs - renewBeforeMs });
    return accessToken;
  }
}

/** The scopes as one string, the same whatever their order. */
function scopeKey(scopes: string[]): string {
  return [...scopes].sort().join(" ");
}

function parseObject(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function describeError(json: Record<string, unknown>, statusCode: number): string {
  const error = json.error;
  const description = json.error_description;
  if (typeof error !== "string" || error === "") {
    return `HTTP ${statusCode}`;
  }
  return typeof description === "string" && description !== "" ? `${error}: ${description}` : error;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
