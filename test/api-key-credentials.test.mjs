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

/** A PKCS #8 PEM key holding these DER bytes. */
function pem(der) {
  return `-----BEGIN PRIVATE KEY-----\n${Buffer.from(der).toString("base64")}\n-----END PRIVATE KEY-----`;
}

/** A DER element. */
function der(tag, ...contents) {
  const content = Buffer.concat(contents.map((c) => Buffer.from(c)));
  if (content.length > 127) {
    throw new Error("short lengths only in these tests");
  }
  return Buffer.concat([Buffer.from([tag, content.length]), content]);
}

const RSA_ALGORITHM = der(
  0x30,
  der(0x06, [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01]),
  der(0x05),
);

test("a damaged key fails at load, not at the first call", async (t) => {
  const real = Buffer.from(
    file.private_key.replace(/-----[A-Z ]+-----/g, "").replace(/\s/g, ""),
    "base64",
  );
  const cases = [
    ["cut short", real.subarray(0, real.length - 40)],
    ["a byte too many", Buffer.concat([real, Buffer.from([0])])],
    ["only the algorithm id", der(0x30, der(0x02, [0]), RSA_ALGORITHM, der(0x05))],
    ["an empty RSA key", der(0x30, der(0x02, [0]), RSA_ALGORITHM, der(0x04, der(0x30)))],
    ["a long length that overflows", Buffer.from([0x30, 0x84, 0xff, 0xff, 0xff, 0xff])],
  ];
  for (const [name, bytes] of cases) {
    await t.test(name, () => {
      assert.throws(() => ApiKeyCredentials.fromJSON({ ...file, private_key: pem(bytes) }), {
        message: "The key file's private_key isn't a valid RSA key",
      });
    });
  }
});

test("each structure check refuses its own damage", async (t) => {
  const zero = der(0x02, [0]);
  const eight = Array(8).fill(zero);
  /** A key whose RSA key ends with these raw bytes as its ninth field. */
  const withLastField = (last, keyTag = 0x04) =>
    der(0x30, zero, RSA_ALGORITHM, der(keyTag, der(0x30, ...eight, last)));
  assert.doesNotThrow(
    () => ApiKeyCredentials.fromJSON({ ...file, private_key: pem(withLastField(zero)) }),
    "the well-formed key loads",
  );
  const cases = [
    ["a field longer than what is left", withLastField([0x02, 0x05, 0x00])],
    ["a length in five bytes", withLastField([0x02, 0x85, 0, 0, 0, 0, 1, 0])],
    ["an indefinite length", withLastField([0x02, 0x80])],
    ["the RSA key not in an OCTET STRING", withLastField(zero, 0x30)],
  ];
  for (const [name, bytes] of cases) {
    await t.test(name, () => {
      assert.throws(() => ApiKeyCredentials.fromJSON({ ...file, private_key: pem(bytes) }), {
        message: "The key file's private_key isn't a valid RSA key",
      });
    });
  }
});

test("a key Web Crypto can't import fails when signing, with a clear message", async () => {
  // A real key with its PKCS #8 version (the first field, at byte 6) changed
  // from 0 to 255: the structure holds, Web Crypto refuses it.
  const real = Buffer.from(
    file.private_key.replace(/-----[A-Z ]+-----/g, "").replace(/\s/g, ""),
    "base64",
  );
  assert.deepEqual([...real.subarray(4, 7)], [0x02, 0x01, 0x00]);
  const changed = Buffer.from(real);
  changed[6] = 0xff;
  const credentials = ApiKeyCredentials.fromJSON({ ...file, private_key: pem(changed) });
  await assert.rejects(signAssertion(credentials, "https://a.test", 0, "j"), {
    message: "The key file's private_key isn't a valid RSA key",
  });
});

test("a well-formed key that Web Crypto refuses fails when signing, with a clear message", async () => {
  const zero = der(0x02, [0]);
  const rsaKey = der(0x30, zero, zero, zero, zero, zero, zero, zero, zero, zero);
  const bytes = der(0x30, zero, RSA_ALGORITHM, der(0x04, rsaKey));
  const credentials = ApiKeyCredentials.fromJSON({ ...file, private_key: pem(bytes) });
  await assert.rejects(signAssertion(credentials, "https://a.test", 0, "j"), {
    message: "The key file's private_key isn't a valid RSA key",
  });
});
