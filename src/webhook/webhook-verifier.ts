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

import { base64Decode } from "../internal/base64.js";
import type { WebhookEvent } from "./events.js";
import { WebhookVerificationError } from "./webhook-verification-error.js";

const SECRET_PREFIX = "whsec_";
const SIGNATURE_PREFIX = "v1,";

/**
 * Request headers: anything with get(name), such as a fetch Headers, or a
 * plain object such as Node's req.headers.
 */
export type WebhookHeaders =
  | { get(name: string): string | null | undefined }
  | Record<string, string | string[] | undefined>;

/**
 * Checks that a webhook request comes from UBIK, as Standard Webhooks
 * defines it, then reads its event. Safe to share.
 *
 * ```ts
 * const verifier = WebhookVerifier.fromSecret(process.env.UBIK_WEBHOOK_SECRET);
 * const event = await verifier.verify(rawBody, request.headers);
 * const cdrAdd = cdrAddEvent(event);
 * ```
 */
export class WebhookVerifier {
  /** The farthest webhook-timestamp may be from this machine's clock, in seconds. */
  static readonly TOLERANCE_SECONDS = 5 * 60;

  readonly #key: Promise<CryptoKey>;

  private constructor(key: Uint8Array) {
    this.#key = crypto.subtle.importKey(
      "raw",
      key as Uint8Array<ArrayBuffer>,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    // A failure shows on verify(); not an unhandled rejection meanwhile.
    this.#key.catch(() => {});
  }

  /**
   * A verifier for your webhook's signing secret, as the webhook's page shows
   * it: whsec_ then base64.
   *
   * @throws Error when the secret isn't whsec_ then base64
   */
  static fromSecret(secret: string | undefined): WebhookVerifier {
    if (typeof secret !== "string" || secret === "") {
      throw new Error("The webhook secret is required");
    }
    const encoded = secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret;
    let key: Uint8Array;
    try {
      key = base64Decode(encoded);
    } catch {
      throw new Error("The webhook secret isn't whsec_ then base64");
    }
    if (key.length === 0) {
      throw new Error("The webhook secret is empty");
    }
    return new WebhookVerifier(key);
  }

  /**
   * Checks the request, then reads its event. Pass the body exactly as
   * received: a body parsed then written again doesn't match its signature.
   *
   * @param body the raw request body, as text or bytes
   * @param headers the request's headers: a plain object's names in any
   *   case; an object with get() (fetch Headers) finds them itself
   * @throws WebhookVerificationError when a header is missing, the time is
   *   more than TOLERANCE_SECONDS from this clock, no signature matches, or
   *   the body isn't an event
   */
  async verify(body: string | Uint8Array, headers: WebhookHeaders): Promise<WebhookEvent> {
    const id = header(headers, "webhook-id");
    const timestamp = header(headers, "webhook-timestamp");
    const signatures = header(headers, "webhook-signature");
    if (id === undefined || id === "") {
      throw new WebhookVerificationError("webhook-id is missing");
    }
    if (timestamp === undefined || !/^[0-9]{1,18}$/.test(timestamp)) {
      throw new WebhookVerificationError("webhook-timestamp isn't Unix seconds");
    }
    if (signatures === undefined || signatures === "") {
      throw new WebhookVerificationError("webhook-signature is missing");
    }
    if (typeof body !== "string" && !isBytes(body)) {
      throw new WebhookVerificationError(
        "The body is missing: pass the raw body, as text or bytes",
      );
    }
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSeconds - Number(timestamp)) > WebhookVerifier.TOLERANCE_SECONDS) {
      throw new WebhookVerificationError(
        `webhook-timestamp is more than ${WebhookVerifier.TOLERANCE_SECONDS / 60} minutes from this clock`,
      );
    }

    // A copy: what is signed is what is parsed, even if the caller's buffer
    // changes during the awaits below.
    let bodyBytes: Uint8Array;
    try {
      bodyBytes =
        typeof body === "string"
          ? new TextEncoder().encode(body)
          : new Uint8Array(body.buffer, body.byteOffset, body.byteLength).slice();
    } catch (error) {
      throw new WebhookVerificationError("The body can't be read", { cause: error });
    }
    const prefix = new TextEncoder().encode(`${id}.${timestamp}.`);
    const content = new Uint8Array(prefix.length + bodyBytes.length);
    content.set(prefix);
    content.set(bodyBytes, prefix.length);
    const expected = new Uint8Array(await crypto.subtle.sign("HMAC", await this.#key, content));

    let matches = false;
    // Space-separated; a repeated header comes joined with ", " (fetch Headers).
    for (const token of signatures.split(" ")) {
      const signature = token.endsWith(",") ? token.slice(0, -1) : token;
      if (!signature.startsWith(SIGNATURE_PREFIX)) {
        continue;
      }
      let given: Uint8Array;
      try {
        given = base64Decode(signature.slice(SIGNATURE_PREFIX.length));
      } catch {
        continue;
      }
      matches = equalInConstantTime(expected, given) || matches;
    }
    if (!matches) {
      throw new WebhookVerificationError("No signature matches");
    }

    let event: unknown;
    try {
      event = JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(bodyBytes));
    } catch (error) {
      throw new WebhookVerificationError("The body isn't a JSON event", { cause: error });
    }
    if (
      typeof event !== "object" ||
      event === null ||
      Array.isArray(event) ||
      typeof (event as { id?: unknown }).id !== "string" ||
      typeof (event as { type?: unknown }).type !== "string"
    ) {
      throw new WebhookVerificationError("The body isn't a JSON event");
    }
    return event as WebhookEvent;
  }
}

/**
 * A header's value: get(name) when the object has it (fetch Headers ignores
 * case), else a plain object's key in any case; undefined when absent or
 * repeated.
 */
function header(headers: WebhookHeaders, name: string): string | undefined {
  if (typeof headers !== "object" || headers === null) {
    return undefined;
  }
  if (typeof headers.get === "function") {
    const value = (headers as { get(name: string): unknown }).get(name);
    return typeof value === "string" ? value : undefined;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) {
      if (Array.isArray(value)) {
        return value.length === 1 ? value[0] : undefined;
      }
      return value;
    }
  }
  return undefined;
}

/** A Uint8Array or Buffer, also one made in another realm (vm, Jest). */
function isBytes(value: unknown): value is Uint8Array {
  return (
    ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]"
  );
}

/** Compares every byte whatever the content, so the time taken tells nothing about the expected value. */
function equalInConstantTime(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let difference = 0;
  for (let i = 0; i < a.length; i++) {
    difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return difference === 0;
}
