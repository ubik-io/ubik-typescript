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

/**
 * Sends the HTTP requests of a UBIK client. The default one uses fetch
 * (UBIK.createFetchHttpClient()); an app passes its own to send requests
 * another way.
 */
export interface HttpClient {
  /**
   * Sends one request. Resolves with any HTTP status; rejects only when no
   * answer came (network failure, timeout).
   */
  makeRequest(request: HttpClientRequest): Promise<HttpClientResponse>;
}

export interface HttpClientRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** The full URL: host, path and query. */
  url: string;
  headers: Record<string, string>;
  /** JSON, form or multipart content built by this library, or null. */
  body: string | Uint8Array | null;
  /** Give up after this long, reading the response body included. */
  timeoutMs: number;
  /**
   * Set when the app can cancel the call (an upload's signal): give up when
   * it aborts, reading the response body included. An HttpClient that
   * ignores it still works: the library then stops waiting once the answer
   * comes.
   */
  signal?: AbortSignal;
}

export interface HttpClientResponse {
  status: number;
  /** Header names in lower case. */
  headers: Record<string, string>;
  /**
   * The response body. This library reads it whole for JSON and streams it
   * for file downloads. An adapter holding bytes returns
   * `new Blob([bytes]).stream()`.
   */
  body: ReadableStream<Uint8Array>;
}

/** The default HttpClient: fetch, built into Node 22 and browsers. */
export class FetchHttpClient implements HttpClient {
  readonly #fetch: typeof fetch;

  constructor(fetchFn?: typeof fetch) {
    // Called through a wrapper: a browser's fetch throws when called with
    // another `this`.
    this.#fetch = fetchFn ?? ((input, init) => fetch(input, init));
  }

  async makeRequest(request: HttpClientRequest): Promise<HttpClientResponse> {
    const response = await this.#fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body as BodyInit | null,
      signal:
        request.signal === undefined
          ? AbortSignal.timeout(request.timeoutMs)
          : AbortSignal.any([AbortSignal.timeout(request.timeoutMs), request.signal]),
    });
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    return {
      status: response.status,
      headers,
      body: response.body ?? new Blob([]).stream(),
    };
  }
}
