// Loading a key file and signing the token endpoint's assertion.
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ApiKeyCredentials } from "ubik";
import { signAssertion } from "../dist/esm/api-key-credentials.js";
import { decodeJwt, newKeyFile } from "./helpers.mjs";

const { file, publicKey } = newKeyFile("sa-1", "key-1");

test("fromJSON reads the parsed object and the JSON text alike", () => {
  for (const json of [file, JSON.stringify(file)]) {
    const credentials = ApiKeyCredentials.fromJSON(json);
    assert.equal(credentials.id, "sa-1");
    assert.equal(credentials.keyId, "key-1");
  }
});

test("fromFile reads a key file", () => {
  const folder = mkdtempSync(join(tmpdir(), "ubik-key-"));
  const path = join(folder, "key.json");
  writeFileSync(path, JSON.stringify(file));
  assert.equal(ApiKeyCredentials.fromFile(path).id, "sa-1");
});

test("fromFile fails when the file is missing", () => {
  assert.throws(() => ApiKeyCredentials.fromFile("/no/such/ubik-key.json"), { code: "ENOENT" });
});

test("the private key never shows in the object", () => {
  const credentials = ApiKeyCredentials.fromJSON(file);
  assert.deepEqual(Object.keys(credentials).sort(), ["id", "keyId"]);
  assert.doesNotMatch(JSON.stringify(credentials), /PRIVATE/);
});

test("a key file that isn't one fails at load, naming what is wrong", async (t) => {
  const { privateKey: ecKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const cases = [
    ["not JSON", "{", "The key file isn't a JSON object"],
    ["an array", "[]", "The key file isn't a JSON object"],
    ["no id", { ...file, id: undefined }, "The key file has no id"],
    ["no key_id", { ...file, key_id: undefined }, "The key file has no key_id"],
    ["no private_key", { ...file, private_key: undefined }, "The key file has no private_key"],
    ["a number id", { ...file, id: 7 }, "The key file has no id"],
    ["an empty key_id", { ...file, key_id: "" }, "The key file's key_id is empty"],
    [
      "a PKCS #1 key",
      {
        ...file,
        private_key: "-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----",
      },
      "The key file's private_key isn't a PKCS #8 PEM key",
    ],
    [
      "bad base64",
      { ...file, private_key: "-----BEGIN PRIVATE KEY-----\n@@@\n-----END PRIVATE KEY-----" },
      "The key file's private_key isn't a PKCS #8 PEM key",
    ],
    ["an EC key", { ...file, private_key: ecKey }, "The key file's private_key isn't an RSA key"],
  ];
  for (const [name, json, message] of cases) {
    await t.test(name, () => {
      assert.throws(() => ApiKeyCredentials.fromJSON(json), { message });
    });
  }
});

test("the assertion is an RS256 JWT the public key verifies, with Java's claims", async () => {
  const credentials = ApiKeyCredentials.fromJSON(file);
  const audience = "https://api.example.test/api/v1/auth/oauth/token";
  const jwt = await signAssertion(credentials, audience, 1_700_000_000, "jti-1");

  const { header, claims } = decodeJwt(jwt);
  assert.deepEqual(header, { alg: "RS256", kid: "key-1", typ: "JWT" });
  assert.deepEqual(claims, {
    iss: "sa-1",
    sub: "sa-1",
    aud: audience,
    iat: 1_700_000_000,
    exp: 1_700_000_060,
    jti: "jti-1",
  });
  const [h, c, signature] = jwt.split(".");
  assert.ok(
    verify("sha256", Buffer.from(`${h}.${c}`), publicKey, Buffer.from(signature, "base64url")),
    "the signature verifies",
  );
  assert.doesNotMatch(jwt, /[+/=]/, "base64url without padding");
});

test("a key that only looks like RSA fails when signing, with a clear message", async () => {
  // The RSA algorithm id followed by garbage: passes the load check, fails WebCrypto.
  const der = Buffer.from([
    0x30, 0x10, 0x02, 0x01, 0x00, 0x30, 0x0b, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01,
    0x01, 0x01, 0x00,
  ]);
  const pem = `-----BEGIN PRIVATE KEY-----\n${der.toString("base64")}\n-----END PRIVATE KEY-----`;
  const credentials = ApiKeyCredentials.fromJSON({ ...file, private_key: pem });
  await assert.rejects(signAssertion(credentials, "https://a.test", 0, "j"), {
    message: "The key file's private_key isn't an RSA key",
  });
});
