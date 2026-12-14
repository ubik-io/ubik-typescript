// Getting access tokens with an API key, and keeping them until they are
// about to expire.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiKeyCredentials } from "@ubik-io/ubik";
import { AccessTokenRefresher } from "../dist/esm/internal/access-token-refresher.js";
import {
  decodeJwt,
  FakeHttpClient,
  jsonResponse,
  newKeyFile,
  response,
  UUID_PATTERN,
} from "./helpers.mjs";

const HOST = "https://api.example.test";
const TOKEN_URL = `${HOST}/api/v1/auth/oauth/token`;
const credentials = ApiKeyCredentials.fromJSON(newKeyFile("sa-1", "key-1").file);

function token(value, expiresIn = 900) {
  return jsonResponse(200, { access_token: value, token_type: "Bearer", expires_in: expiresIn });
}

class Clock {
  constructor() {
    this.ms = 1_700_000_000_000;
  }
  now = () => this.ms;
}

function newRefresher(http, clock = new Clock(), userAgent = "test-agent") {
  return new AccessTokenRefresher(credentials, HOST, http, userAgent, clock.now);
}

test("the token request is a jwt-bearer form POST with a signed assertion", async () => {
  const http = new FakeHttpClient(token("t-1"));
  const clock = new Clock();
  const value = await newRefresher(http, clock).getAccessToken([
    "webhook:org-1:r",
    "login:org-1:rw",
  ]);

  assert.equal(value, "t-1");
  const [request] = http.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, TOKEN_URL);
  assert.equal(request.timeoutMs, 30_000);
  assert.equal(request.headers["Content-Type"], "application/x-www-form-urlencoded");
  assert.equal(request.headers.Accept, "application/json");
  assert.equal(request.headers["User-Agent"], "test-agent");
  assert.match(request.headers["UBIK-Req-Id"], UUID_PATTERN);
  assert.equal(request.headers.Authorization, undefined);

  const form = new URLSearchParams(request.body);
  assert.deepEqual([...form.keys()], ["grant_type", "assertion", "scope"]);
  assert.equal(form.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
  assert.equal(form.get("scope"), "login:org-1:rw webhook:org-1:r");
  const { claims } = decodeJwt(form.get("assertion"));
  assert.equal(claims.aud, TOKEN_URL);
  assert.equal(claims.iss, "sa-1");
  assert.equal(claims.iat, clock.ms / 1000);
});

test("a token is reused until 60 s before it expires", async () => {
  const http = new FakeHttpClient(token("t-1", 900), token("t-2", 900));
  const clock = new Clock();
  const refresher = newRefresher(http, clock);
  const scopes = ["cdr:org-1:r"];

  assert.equal(await refresher.getAccessToken(scopes), "t-1");
  clock.ms += 839_999;
  assert.equal(await refresher.getAccessToken(scopes), "t-1");
  clock.ms += 1;
  assert.equal(await refresher.getAccessToken(scopes), "t-2");
  assert.equal(http.requests.length, 2);
});

test("a token living under 120 s is renewed at half its life", async () => {
  const http = new FakeHttpClient(token("t-1", 100), token("t-2", 100));
  const clock = new Clock();
  const refresher = newRefresher(http, clock);

  await refresher.getAccessToken(["a"]);
  clock.ms += 49_999;
  assert.equal(await refresher.getAccessToken(["a"]), "t-1");
  clock.ms += 1;
  assert.equal(await refresher.getAccessToken(["a"]), "t-2");
});

test("one token per scope set, whatever the order of the scopes", async () => {
  const http = new FakeHttpClient(token("t-ab"), token("t-c"));
  const refresher = newRefresher(http);

  assert.equal(await refresher.getAccessToken(["a", "b"]), "t-ab");
  assert.equal(await refresher.getAccessToken(["b", "a"]), "t-ab");
  assert.equal(await refresher.getAccessToken(["c"]), "t-c");
  assert.equal(http.requests.length, 2);
});

test("calls for the same scopes at the same time share one token request", async () => {
  let answer;
  const http = new FakeHttpClient(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const refresher = newRefresher(http);
  const calls = [refresher.getAccessToken(["a", "b"]), refresher.getAccessToken(["b", "a"])];
  // Wait for the request itself, not a fixed time: signing the assertion
  // takes longer than a few milliseconds on a busy machine.
  for (let i = 0; answer === undefined && i < 5000; i++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  answer(token("t-1"));
  assert.deepEqual(await Promise.all(calls), ["t-1", "t-1"]);
  // Both calls are settled, so a second request would have been made by now.
  assert.equal(http.requests.length, 1);
});

test("other scope sets don't wait for a pending request", async () => {
  // Answers by scope, not by arrival: signing takes a varying time, so the
  // two token requests can arrive in either order.
  const answer = (request) =>
    new URLSearchParams(request.body).get("scope") === "a" ? new Promise(() => {}) : token("t-c");
  const http = new FakeHttpClient(answer, answer);
  const refresher = newRefresher(http);
  refresher.getAccessToken(["a"]);
  assert.equal(await refresher.getAccessToken(["c"]), "t-c");
});

test("invalidate forgets that scope set's token only", async () => {
  const http = new FakeHttpClient(token("t-a"), token("t-b"), token("t-a2"));
  const refresher = newRefresher(http);
  await refresher.getAccessToken(["a"]);
  await refresher.getAccessToken(["b"]);

  refresher.invalidate(["a"]);
  assert.equal(await refresher.getAccessToken(["a"]), "t-a2");
  assert.equal(await refresher.getAccessToken(["b"]), "t-b");
  assert.equal(http.requests.length, 3);
});

test("every token request signs a new assertion (each jti is accepted once)", async () => {
  const http = new FakeHttpClient(token("t-1"), token("t-2"));
  const refresher = newRefresher(http);
  await refresher.getAccessToken(["a"]);
  refresher.invalidate(["a"]);
  await refresher.getAccessToken(["a"]);
  const [first, second] = http.requests.map(
    (request) => decodeJwt(new URLSearchParams(request.body).get("assertion")).claims.jti,
  );
  assert.match(first, UUID_PATTERN);
  assert.notEqual(first, second);
});

test("a refusal is a UBIKError with the OAuth error, never retried", async () => {
  const http = new FakeHttpClient(
    jsonResponse(401, { error: "invalid_scope", error_description: "unknown scope x" }),
  );
  const error = await newRefresher(http)
    .getAccessToken(["x"])
    .catch((e) => e);
  assert.equal(error.name, "UBIKError");
  assert.equal(error.statusCode, 401);
  assert.equal(error.message, "Getting an access token failed: invalid_scope: unknown scope x");
  assert.equal(error.requestId, http.requests[0].headers["UBIK-Req-Id"]);
  assert.equal(http.requests.length, 1);
});

test("a refusal without an OAuth error says its status", async () => {
  const http = new FakeHttpClient(response(502, "<html>bad gateway</html>"));
  await assert.rejects(newRefresher(http).getAccessToken(["x"]), {
    statusCode: 502,
    message: "Getting an access token failed: HTTP 502",
  });
});

test("a 200 without access_token or expires_in is an error", async (t) => {
  for (const body of [
    { expires_in: 900 },
    { access_token: "t" },
    { access_token: "t", expires_in: 0 },
  ]) {
    await t.test(JSON.stringify(body), async () => {
      const http = new FakeHttpClient(jsonResponse(200, body));
      await assert.rejects(newRefresher(http).getAccessToken(["x"]), {
        message: "Getting an access token failed: the response has no access_token or expires_in",
      });
    });
  }
});

test("no answer is a ConnectionError", async () => {
  const http = new FakeHttpClient(() => Promise.reject(new TypeError("fetch failed")));
  await assert.rejects(newRefresher(http).getAccessToken(["x"]), {
    name: "ConnectionError",
    statusCode: 0,
    message: "Getting an access token failed: fetch failed",
  });
});

test("a failure isn't kept: the next call asks again", async () => {
  const http = new FakeHttpClient(response(503), token("t-1"));
  const refresher = newRefresher(http);
  await assert.rejects(refresher.getAccessToken(["a"]));
  assert.equal(await refresher.getAccessToken(["a"]), "t-1");
});

test("no User-Agent in a browser", async () => {
  const http = new FakeHttpClient(token("t-1"));
  await new AccessTokenRefresher(credentials, HOST, http, undefined).getAccessToken(["a"]);
  assert.equal("User-Agent" in http.requests[0].headers, false);
});
