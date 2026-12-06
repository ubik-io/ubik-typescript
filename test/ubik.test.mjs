// The client's options, and the path of a call from the API key to the API.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ApiKeyCredentials, UBIK, VERSION } from "ubik";
import { transportOf } from "../dist/esm/ubik.js";
import { FakeAuthClient, FakeHttpClient, jsonResponse, newKeyFile } from "./helpers.mjs";

const { file } = newKeyFile("sa-1", "key-1");
const credentials = ApiKeyCredentials.fromJSON(file);

function withEnv(value, fn) {
  const saved = process.env.UBIK_API_KEY_FILE;
  if (value === undefined) {
    delete process.env.UBIK_API_KEY_FILE;
  } else {
    process.env.UBIK_API_KEY_FILE = value;
  }
  try {
    return fn();
  } finally {
    if (saved === undefined) {
      delete process.env.UBIK_API_KEY_FILE;
    } else {
      process.env.UBIK_API_KEY_FILE = saved;
    }
  }
}

test("orgId is required", () => {
  for (const options of [{}, { orgId: "" }, { orgId: 7 }]) {
    assert.throws(() => new UBIK({ ...options, credentials }), { message: "orgId is required" });
  }
  assert.throws(() => new UBIK(), { message: "orgId is required" });
});

test("credentials and authClient can't both be set", () => {
  assert.throws(() => new UBIK({ orgId: "org-1", credentials, authClient: new FakeAuthClient() }), {
    message: "Set credentials or authClient, not both",
  });
});

test("host: https://ubik.io by default, trailing slashes removed, http(s) only", () => {
  assert.equal(new UBIK({ orgId: "org-1", credentials }).host, "https://ubik.io");
  assert.equal(UBIK.DEFAULT_HOST, "https://ubik.io");
  assert.equal(
    new UBIK({ orgId: "org-1", credentials, host: "https://staging.example.test//" }).host,
    "https://staging.example.test",
  );
  assert.equal(
    new UBIK({ orgId: "org-1", credentials, host: "http://localhost:8080" }).host,
    "http://localhost:8080",
  );
  assert.throws(() => new UBIK({ orgId: "org-1", credentials, host: "ubik.io" }), {
    message: "host must start with https://",
  });
});

test("timeoutMs must be a positive number", () => {
  for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => new UBIK({ orgId: "org-1", credentials, timeoutMs }), {
      message: "timeoutMs must be a positive number",
    });
  }
});

test("with no credentials, Node reads the key file named by UBIK_API_KEY_FILE", async () => {
  const folder = mkdtempSync(join(tmpdir(), "ubik-key-"));
  const path = join(folder, "key.json");
  writeFileSync(path, JSON.stringify(file));
  const http = new FakeHttpClient(
    jsonResponse(200, { access_token: "t-1", expires_in: 900 }),
    jsonResponse(200, {}),
  );
  const ubik = withEnv(path, () => new UBIK({ orgId: "org-1", httpClient: http }));
  await transportOf(ubik).request({ method: "GET", path: "/x", scopes: ["a"] });
  const assertion = new URLSearchParams(http.requests[0].body).get("assertion");
  const claims = JSON.parse(Buffer.from(assertion.split(".")[1], "base64url").toString());
  assert.equal(claims.iss, "sa-1");
});

test("with no credentials and no UBIK_API_KEY_FILE, the constructor says what to set", () => {
  for (const value of [undefined, ""]) {
    withEnv(value, () => {
      assert.throws(() => new UBIK({ orgId: "org-1" }), {
        message: "Set credentials or authClient, or the UBIK_API_KEY_FILE environment variable",
      });
    });
  }
});

test("a wrong UBIK_API_KEY_FILE fails in the constructor", () => {
  withEnv("/no/such/ubik-key.json", () => {
    assert.throws(() => new UBIK({ orgId: "org-1" }), { code: "ENOENT" });
  });
});

test("authClient: the environment isn't read", () => {
  withEnv("/no/such/ubik-key.json", () => {
    assert.equal(new UBIK({ orgId: "org-1", authClient: new FakeAuthClient() }).orgId, "org-1");
  });
});

test("a call gets its token from the client's host through the client's httpClient, then calls the API", async () => {
  const http = new FakeHttpClient(
    jsonResponse(200, { access_token: "t-1", expires_in: 900 }),
    jsonResponse(200, { id: "w-1" }),
  );
  const ubik = new UBIK({
    orgId: "org-1",
    credentials,
    httpClient: http,
    host: "https://api.example.test/",
  });
  const transport = transportOf(ubik);
  assert.equal(transport.orgId, "org-1");

  const answer = await transport.request({
    method: "GET",
    path: "/api/v1/webhook/w-1",
    query: { org_id: "org-1" },
    scopes: ["login:org-1:rw", "webhook:org-1:r"],
  });

  assert.deepEqual(answer, { id: "w-1" });
  const [tokenRequest, apiRequest] = http.requests;
  assert.equal(tokenRequest.url, "https://api.example.test/api/v1/auth/oauth/token");
  assert.equal(
    new URLSearchParams(tokenRequest.body).get("scope"),
    "login:org-1:rw webhook:org-1:r",
  );
  assert.equal(apiRequest.url, "https://api.example.test/api/v1/webhook/w-1?org_id=org-1");
  assert.equal(apiRequest.headers.Authorization, "Bearer t-1");
  assert.equal(apiRequest.timeoutMs, 60_000);
  const userAgent = `ubik-typescript/${VERSION} (Node ${process.versions.node})`;
  assert.equal(tokenRequest.headers["User-Agent"], userAgent);
  assert.equal(apiRequest.headers["User-Agent"], userAgent);
});

test("a 401 makes the client get a new token from the API key", async () => {
  const http = new FakeHttpClient(
    jsonResponse(200, { access_token: "t-1", expires_in: 900 }),
    jsonResponse(401, "revoked"),
    jsonResponse(200, { access_token: "t-2", expires_in: 900 }),
    jsonResponse(200, { ok: true }),
  );
  const ubik = new UBIK({ orgId: "org-1", credentials, httpClient: http });
  assert.deepEqual(await transportOf(ubik).request({ method: "GET", path: "/x", scopes: ["a"] }), {
    ok: true,
  });
  assert.equal(http.requests[3].headers.Authorization, "Bearer t-2");
});

test("the client's timeoutMs applies to its calls", async () => {
  const http = new FakeHttpClient(jsonResponse(200, {}));
  const ubik = new UBIK({
    orgId: "org-1",
    authClient: new FakeAuthClient(),
    httpClient: http,
    timeoutMs: 1_234,
  });
  await transportOf(ubik).request({ method: "GET", path: "/x", scopes: ["a"] });
  assert.equal(http.requests[0].timeoutMs, 1_234);
});

test("an app's authClient gets the call's scopes and gives the token", async () => {
  const http = new FakeHttpClient(jsonResponse(200, {}));
  const auth = new FakeAuthClient();
  const ubik = new UBIK({ orgId: "org-1", authClient: auth, httpClient: http });
  await transportOf(ubik).request({ method: "GET", path: "/x", scopes: ["cdr:org-1:r"] });
  assert.deepEqual(auth.calls, [["cdr:org-1:r"]]);
  assert.equal(http.requests[0].headers.Authorization, "Bearer token-1");
});

test("transportOf refuses anything but a client", () => {
  assert.throws(() => transportOf({}), { message: "Not a UBIK client" });
});

/** Runs fn with globalThis.process replaced, as in a browser or a bundler. */
function withProcess(value, fn) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "process");
  Object.defineProperty(globalThis, "process", { value, configurable: true, writable: true });
  try {
    return fn();
  } finally {
    Object.defineProperty(globalThis, "process", saved);
  }
}

test("in a browser, or with a bundler's process stand-in, no User-Agent and no key file", async (t) => {
  for (const [name, value] of [
    ["no process", undefined],
    ["a process with no versions", { env: {} }],
    ["a process with no Node version", { env: {}, versions: {} }],
  ]) {
    await t.test(name, async () => {
      const http = new FakeHttpClient(jsonResponse(200, {}));
      const ubik = withProcess(value, () => {
        assert.throws(() => new UBIK({ orgId: "org-1" }), {
          message: "Set credentials or authClient",
        });
        assert.throws(() => ApiKeyCredentials.fromFile("/x.json"), {
          message: "ApiKeyCredentials.fromFile works in Node only; use fromJSON",
        });
        return new UBIK({ orgId: "org-1", authClient: new FakeAuthClient(), httpClient: http });
      });
      await transportOf(ubik).request({ method: "GET", path: "/x", scopes: ["a"] });
      assert.equal("User-Agent" in http.requests[0].headers, false);
    });
  }
});

test("a key Web Crypto refuses makes the call fail with a UBIKError, before anything is sent", async () => {
  const zero = [0x02, 0x01, 0x00];
  const algorithm = [
    0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
  ];
  const rsaKey = [0x30, 27, ...Array(9).fill(zero).flat()];
  const key = [0x30, 3 + 15 + 2 + 29, ...zero, ...algorithm, 0x04, 29, ...rsaKey];
  const privateKey = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(key).toString("base64")}\n-----END PRIVATE KEY-----`;
  const http = new FakeHttpClient();
  const ubik = new UBIK({
    orgId: "org-1",
    credentials: ApiKeyCredentials.fromJSON({ ...file, private_key: privateKey }),
    httpClient: http,
  });
  const error = await transportOf(ubik)
    .request({ method: "GET", path: "/x", scopes: ["a"] })
    .catch((e) => e);
  assert.equal(error.name, "UBIKError");
  assert.equal(error.statusCode, 0);
  assert.equal(
    error.message,
    "Getting an access token failed: The key file's private_key isn't a valid RSA key",
  );
  assert.equal(http.requests.length, 0);
});
