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

import { base64Decode, base64UrlEncode } from "./internal/base64.js";
import { nodeProcess } from "./internal/runtime.js";

/** Lifetime of each assertion this library signs, in seconds. */
const ASSERTION_LIFETIME_SECONDS = 60;

// The rsaEncryption algorithm id (1.2.840.113549.1.1.1) as it appears in a
// PKCS #8 key.
const RSA_ENCRYPTION_OID = [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01];

interface PrivateKey {
  pkcs8: Uint8Array;
  cryptoKey?: Promise<CryptoKey>;
}

// Kept outside the object, so the key never shows in a log of it.
const privateKeys = new WeakMap<ApiKeyCredentials, PrivateKey>();

/**
 * A UBIK API key: the key file `{id, key_id, private_key}` created in the
 * UBIK web app. The client signs in with it and renews its access tokens.
 *
 * Keep the key on a server: in a browser, anyone using the page can read it.
 */
export class ApiKeyCredentials {
  /** The key file's id: the iss and sub of each assertion. */
  readonly id: string;
  /** The key file's key_id: the kid header of each assertion. */
  readonly keyId: string;

  private constructor(id: string, keyId: string, pkcs8: Uint8Array) {
    this.id = id;
    this.keyId = keyId;
    privateKeys.set(this, { pkcs8 });
  }

  /**
   * Reads a key file. Node only.
   *
   * @throws Error when the file can't be read or isn't a UBIK API key file
   */
  static fromFile(path: string): ApiKeyCredentials {
    const process = nodeProcess();
    if (process === undefined) {
      throw new Error("ApiKeyCredentials.fromFile works in Node only; use fromJSON");
    }
    const json = process.getBuiltinModule("node:fs").readFileSync(path, "utf8");
    return ApiKeyCredentials.fromJSON(json);
  }

  /**
   * Reads a key file's content: its JSON text, or the parsed object.
   *
   * @throws Error when it isn't a UBIK API key file
   */
  static fromJSON(json: string | object): ApiKeyCredentials {
    let file: unknown = json;
    if (typeof json === "string") {
      try {
        file = JSON.parse(json);
      } catch {
        throw new Error("The key file isn't a JSON object");
      }
    }
    if (typeof file !== "object" || file === null || Array.isArray(file)) {
      throw new Error("The key file isn't a JSON object");
    }
    const fields = file as Record<string, unknown>;
    const id = requireString(fields, "id");
    const keyId = requireString(fields, "key_id");
    const privateKey = requireString(fields, "private_key");
    return new ApiKeyCredentials(id, keyId, parsePrivateKey(privateKey));
  }
}

/**
 * Signs a JWT-bearer assertion for the token endpoint (RS256).
 *
 * @param audience the token endpoint's URL
 * @param nowSeconds the assertion's iat
 * @param jti a new unique id
 */
export async function signAssertion(
  credentials: ApiKeyCredentials,
  audience: string,
  nowSeconds: number,
  jti: string,
): Promise<string> {
  const privateKey = privateKeys.get(credentials);
  if (privateKey === undefined) {
    throw new Error("Not an ApiKeyCredentials from fromFile or fromJSON");
  }
  privateKey.cryptoKey ??= crypto.subtle
    .importKey(
      "pkcs8",
      privateKey.pkcs8 as BufferSource,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["sign"],
    )
    .catch((error: unknown) => {
      throw new Error("The key file's private_key isn't an RSA key", { cause: error });
    });
  const cryptoKey = await privateKey.cryptoKey;

  const header = { alg: "RS256", kid: credentials.keyId, typ: "JWT" };
  const claims = {
    iss: credentials.id,
    sub: credentials.id,
    aud: audience,
    iat: nowSeconds,
    exp: nowSeconds + ASSERTION_LIFETIME_SECONDS,
    jti,
  };
  const encoder = new TextEncoder();
  const signingInput = `${base64UrlEncode(encoder.encode(JSON.stringify(header)))}.${base64UrlEncode(
    encoder.encode(JSON.stringify(claims)),
  )}`;
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    cryptoKey,
    encoder.encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(signature))}`;
}

function requireString(file: Record<string, unknown>, name: string): string {
  const value = file[name];
  if (typeof value !== "string") {
    throw new Error(`The key file has no ${name}`);
  }
  if (value === "") {
    throw new Error(`The key file's ${name} is empty`);
  }
  return value;
}

function parsePrivateKey(pem: string): Uint8Array {
  const begin = "-----BEGIN PRIVATE KEY-----";
  const end = "-----END PRIVATE KEY-----";
  const from = pem.indexOf(begin);
  const to = pem.indexOf(end);
  if (from < 0 || to < from) {
    throw new Error("The key file's private_key isn't a PKCS #8 PEM key");
  }
  let der: Uint8Array;
  try {
    der = base64Decode(pem.slice(from + begin.length, to).replace(/\s/g, ""));
  } catch {
    throw new Error("The key file's private_key isn't a PKCS #8 PEM key");
  }
  if (!containsRsaAlgorithm(der)) {
    throw new Error("The key file's private_key isn't an RSA key");
  }
  return der;
}

// The algorithm id sits in the key's first bytes, before the key itself.
function containsRsaAlgorithm(der: Uint8Array): boolean {
  const head = der.subarray(0, 32);
  for (let i = 0; i + RSA_ENCRYPTION_OID.length <= head.length; i++) {
    if (RSA_ENCRYPTION_OID.every((byte, j) => head[i + j] === byte)) {
      return true;
    }
  }
  return false;
}
