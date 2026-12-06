// Test helpers: a scripted HttpClient and an invented API key.
import { generateKeyPairSync } from "node:crypto";

/** A response with a text body. */
export function response(status, body = "", headers = {}) {
  return { status, headers, body: new Blob([body]).stream() };
}

/** A JSON response. */
export function jsonResponse(status, value) {
  return response(status, JSON.stringify(value), { "content-type": "application/json" });
}

/**
 * An HttpClient that answers with the given handlers, one per request, and
 * keeps every request it got.
 */
export class FakeHttpClient {
  constructor(...handlers) {
    this.handlers = handlers;
    this.requests = [];
  }

  async makeRequest(request) {
    this.requests.push(request);
    const handler = this.handlers.shift();
    if (handler === undefined) {
      throw new Error(`Unexpected request: ${request.method} ${request.url}`);
    }
    return typeof handler === "function" ? handler(request) : handler;
  }
}

/** An AuthClient that hands out "token-1", "token-2"... and records its calls. */
export class FakeAuthClient {
  constructor({ withInvalidate = true } = {}) {
    this.count = 0;
    this.calls = [];
    this.invalidated = [];
    if (!withInvalidate) {
      this.invalidate = undefined;
    }
  }

  async getAccessToken(scopes) {
    this.calls.push(scopes);
    this.count++;
    return `token-${this.count}`;
  }

  invalidate(scopes) {
    this.invalidated.push(scopes);
  }
}

/** A new invented RSA key file and its public key. */
export function newKeyFile(id = "sa-1", keyId = "key-1") {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return { file: { id, key_id: keyId, private_key: privateKey }, publicKey };
}

/** The header and claims of a JWT, without checking it. */
export function decodeJwt(jwt) {
  const [header, claims] = jwt
    .split(".")
    .slice(0, 2)
    .map((part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8")));
  return { header, claims };
}

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * The key file's private key with its PKCS #8 version (the first field, at
 * byte 6) changed from 0 to 255: the structure holds, Web Crypto refuses to
 * import it.
 */
export function keyWebCryptoRefuses(file) {
  const der = Buffer.from(
    file.private_key.replace(/-----[A-Z ]+-----/g, "").replace(/\s/g, ""),
    "base64",
  );
  if (der[4] !== 0x02 || der[5] !== 0x01 || der[6] !== 0x00) {
    throw new Error("unexpected key layout");
  }
  der[6] = 0xff;
  return `-----BEGIN PRIVATE KEY-----\n${der.toString("base64")}\n-----END PRIVATE KEY-----`;
}
