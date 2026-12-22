// How an API call is sent, retried after a 401, and turned into an error.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import {
  ConnectionError,
  NotFoundError,
  PermissionDeniedError,
  StepUpRequiredError,
  UBIKError,
} from "@ubik-io/ubik";
import { Transport } from "../dist/esm/internal/transport.js";
import {
  FakeAuthClient,
  FakeHttpClient,
  jsonResponse,
  response,
  UUID_PATTERN,
} from "./helpers.mjs";

const SCOPES = ["login:org-1:rw", "webhook:org-1:r"];
const STEP_UP_BODY =
  'Authorization: Bearer error="insufficient_user_authentication", error_description="More recent authentication is required", max_age="120"';

function newTransport(httpClient, authClient = new FakeAuthClient(), ...rest) {
  const userAgent = rest.length === 0 ? "test-agent" : rest[0];
  return new Transport({
    usesApiKey: false,
    host: "https://api.example.test",
    orgId: "org-1",
    httpClient,
    authClient,
    timeoutMs: 60_000,
    userAgent,
  });
}

test("a GET sends the token, the request id and the encoded query", async () => {
  const http = new FakeHttpClient(jsonResponse(200, { id: "w-1" }));
  const auth = new FakeAuthClient();
  const answer = await newTransport(http, auth).request({
    method: "GET",
    path: "/api/v1/webhook/w-1",
    query: { org_id: "org 1&x" },
    scopes: SCOPES,
  });

  assert.deepEqual(answer, { id: "w-1" });
  assert.deepEqual(auth.calls, [SCOPES]);
  const [request] = http.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.example.test/api/v1/webhook/w-1?org_id=org%201%26x");
  assert.equal(request.body, null);
  assert.equal(request.timeoutMs, 60_000);
  assert.equal(request.headers.Authorization, "Bearer token-1");
  assert.equal(request.headers.Accept, "application/json");
  assert.equal(request.headers["User-Agent"], "test-agent");
  assert.match(request.headers["UBIK-Req-Id"], UUID_PATTERN);
  assert.equal(request.headers["Content-Type"], undefined);
});

test("a POST sends its body as JSON", async () => {
  const http = new FakeHttpClient(jsonResponse(201, { id: "w-2" }));
  await newTransport(http).request({
    method: "POST",
    path: "/api/v1/webhook",
    body: { org_id: "org-1", url: "https://example.com/hook" },
    scopes: SCOPES,
  });
  const [request] = http.requests;
  assert.equal(request.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(request.body), { org_id: "org-1", url: "https://example.com/hook" });
});

test("each call has its own request id", async () => {
  const http = new FakeHttpClient(jsonResponse(200, {}), jsonResponse(200, {}));
  const transport = newTransport(http);
  await transport.request({ method: "GET", path: "/a", scopes: SCOPES });
  await transport.request({ method: "GET", path: "/b", scopes: SCOPES });
  assert.notEqual(http.requests[0].headers["UBIK-Req-Id"], http.requests[1].headers["UBIK-Req-Id"]);
});

test("a call's own timeout wins over the client's", async () => {
  const http = new FakeHttpClient(jsonResponse(200, {}));
  await newTransport(http).request({ method: "POST", path: "/a", scopes: SCOPES, timeoutMs: 5 });
  assert.equal(http.requests[0].timeoutMs, 5);
});

test("no User-Agent is set when none is given (browsers)", async () => {
  const http = new FakeHttpClient(jsonResponse(200, {}));
  await newTransport(http, new FakeAuthClient(), undefined).request({
    method: "GET",
    path: "/a",
    scopes: SCOPES,
  });
  assert.equal("User-Agent" in http.requests[0].headers, false);
});

test("an empty 2xx body gives undefined", async () => {
  const http = new FakeHttpClient(response(204));
  const answer = await newTransport(http).request({ method: "DELETE", path: "/a", scopes: SCOPES });
  assert.equal(answer, undefined);
});

test("a 2xx body that isn't JSON is an error", async () => {
  const http = new FakeHttpClient(response(200, "<html>"));
  await assert.rejects(newTransport(http).request({ method: "GET", path: "/a", scopes: SCOPES }), {
    name: "UBIKError",
    statusCode: 200,
  });
});

test("statuses become their errors, with the body as message and the request id", async (t) => {
  const cases = [
    [403, "missing scope", PermissionDeniedError, "missing scope"],
    [404, "not found\n", NotFoundError, "not found"],
    [409, "recording not ready", UBIKError, "recording not ready"],
    [500, "", UBIKError, "HTTP 500"],
    [402, "org suspended", UBIKError, "org suspended"],
  ];
  for (const [status, body, type, message] of cases) {
    await t.test(`HTTP ${status}`, async () => {
      const http = new FakeHttpClient(response(status, body));
      const error = await newTransport(http)
        .request({ method: "GET", path: "/a", scopes: SCOPES })
        .catch((e) => e);
      assert.ok(error instanceof type, `${error} is a ${type.name}`);
      assert.ok(error instanceof UBIKError);
      assert.equal(error.name, type.name);
      assert.equal(error.statusCode, status);
      assert.equal(error.message, message);
      assert.equal(error.requestId, http.requests[0].headers["UBIK-Req-Id"]);
      assert.equal(http.requests.length, 1, "not retried");
    });
  }
});

test("a 401 invalidates the token and sends once more with a new one", async () => {
  const http = new FakeHttpClient(response(401, "token expired"), jsonResponse(200, { ok: true }));
  const auth = new FakeAuthClient();
  const answer = await newTransport(http, auth).request({
    method: "POST",
    path: "/a",
    body: { n: 1 },
    scopes: SCOPES,
  });

  assert.deepEqual(answer, { ok: true });
  assert.deepEqual(auth.invalidated, [SCOPES]);
  assert.equal(http.requests[0].headers.Authorization, "Bearer token-1");
  assert.equal(http.requests[1].headers.Authorization, "Bearer token-2");
  assert.equal(http.requests[1].body, http.requests[0].body);
  assert.equal(
    http.requests[1].headers["UBIK-Req-Id"],
    http.requests[0].headers["UBIK-Req-Id"],
    "both tries carry the call's request id",
  );
});

test("a second 401 is the call's error: one retry only", async () => {
  const http = new FakeHttpClient(response(401, "bad token"), response(401, "bad token"));
  const auth = new FakeAuthClient();
  await assert.rejects(
    newTransport(http, auth).request({ method: "GET", path: "/a", scopes: SCOPES }),
    {
      name: "UBIKError",
      statusCode: 401,
      message: "bad token",
    },
  );
  assert.equal(http.requests.length, 2);
  assert.equal(auth.invalidated.length, 1);
});

test("without invalidate, a 401 isn't retried", async () => {
  const http = new FakeHttpClient(response(401, "bad token"));
  const auth = new FakeAuthClient({ withInvalidate: false });
  await assert.rejects(
    newTransport(http, auth).request({ method: "GET", path: "/a", scopes: SCOPES }),
    {
      statusCode: 401,
    },
  );
  assert.equal(http.requests.length, 1);
});

test("a step-up 401 is a StepUpRequiredError, never retried", async () => {
  const http = new FakeHttpClient(response(401, STEP_UP_BODY));
  const auth = new FakeAuthClient();
  const error = await newTransport(http, auth)
    .request({ method: "GET", path: "/a", scopes: SCOPES })
    .catch((e) => e);
  assert.ok(error instanceof StepUpRequiredError);
  assert.equal(error.statusCode, 401);
  assert.equal(error.maxAgeSeconds, 120);
  assert.equal(error.message, STEP_UP_BODY);
  assert.equal(http.requests.length, 1);
  assert.deepEqual(auth.invalidated, []);
});

test("a step-up 401 with no max_age waits 60 s, as the web app does", async () => {
  const body =
    'Authorization: Bearer error="insufficient_user_authentication", error_description="A different authentication level is required", grant_type="<a|b>"';
  const http = new FakeHttpClient(response(401, body));
  const error = await newTransport(http)
    .request({ method: "GET", path: "/a", scopes: SCOPES })
    .catch((e) => e);
  assert.ok(error instanceof StepUpRequiredError);
  assert.equal(error.maxAgeSeconds, 60);
});

test("a step-up after the retry is a StepUpRequiredError too", async () => {
  const http = new FakeHttpClient(response(401, "expired"), response(401, STEP_UP_BODY));
  const error = await newTransport(http)
    .request({ method: "GET", path: "/a", scopes: SCOPES })
    .catch((e) => e);
  assert.ok(error instanceof StepUpRequiredError);
  assert.equal(http.requests.length, 2);
});

test("no answer is a ConnectionError with status 0 and the cause", async () => {
  const cause = new TypeError("fetch failed");
  const http = new FakeHttpClient(() => Promise.reject(cause));
  const error = await newTransport(http)
    .request({ method: "GET", path: "/a", scopes: SCOPES })
    .catch((e) => e);
  assert.ok(error instanceof ConnectionError);
  assert.ok(error instanceof UBIKError);
  assert.equal(error.statusCode, 0);
  assert.equal(error.cause, cause);
  assert.equal(error.requestId, http.requests[0].headers["UBIK-Req-Id"]);
});

test("a body that breaks off is a ConnectionError", async () => {
  const body = new ReadableStream({
    pull(controller) {
      controller.error(new Error("The operation was aborted due to timeout"));
    },
  });
  const http = new FakeHttpClient({ status: 200, headers: {}, body });
  await assert.rejects(newTransport(http).request({ method: "GET", path: "/a", scopes: SCOPES }), {
    name: "ConnectionError",
    statusCode: 0,
  });
});

test("an AuthClient's error becomes a UBIKError keeping it as cause, and nothing is sent", async () => {
  const http = new FakeHttpClient();
  const failure = new Error("signed out");
  const auth = { getAccessToken: () => Promise.reject(failure) };
  const error = await newTransport(http, auth)
    .request({ method: "GET", path: "/a", scopes: SCOPES })
    .catch((e) => e);
  assert.ok(error instanceof UBIKError);
  assert.equal(error.name, "UBIKError");
  assert.equal(error.statusCode, 0);
  assert.equal(error.message, "Getting an access token failed: signed out");
  assert.equal(error.cause, failure);
  assert.equal(error.requestId, "", "nothing was sent, so no request id");
  assert.equal(http.requests.length, 0);
});

test("an AuthClient giving no token is an error, and nothing is sent", async (t) => {
  for (const token of [undefined, "", 42]) {
    await t.test(JSON.stringify(token) ?? "undefined", async () => {
      const http = new FakeHttpClient();
      const auth = { getAccessToken: async () => token };
      await assert.rejects(
        newTransport(http, auth).request({ method: "GET", path: "/a", scopes: SCOPES }),
        {
          name: "UBIKError",
          statusCode: 0,
          message: "Getting an access token failed: the AuthClient gave no token",
          requestId: "",
        },
      );
      assert.equal(http.requests.length, 0);
    });
  }
});

test("an error that only looks like a UBIKError is wrapped, so instanceof always works", async (t) => {
  const { ConnectionError: CjsConnectionError } = createRequire(import.meta.url)("@ubik-io/ubik");
  class OtherSdkError extends Error {
    statusCode = 403;
    requestId = "req_other";
  }
  for (const failure of [
    new CjsConnectionError("offline", "r-1"),
    new OtherSdkError("vault refused"),
  ]) {
    await t.test(failure.constructor.name, async () => {
      const auth = { getAccessToken: () => Promise.reject(failure) };
      const error = await newTransport(new FakeHttpClient(), auth)
        .request({ method: "GET", path: "/a", scopes: SCOPES })
        .catch((e) => e);
      assert.ok(error instanceof UBIKError);
      assert.equal(error.statusCode, 0);
      assert.equal(error.cause, failure);
    });
  }
});

test("no token on the retry keeps the request id of the call already sent", async () => {
  const http = new FakeHttpClient(response(401, "expired"));
  const tokens = ["token-1", undefined];
  const auth = { getAccessToken: async () => tokens.shift(), invalidate() {} };
  const error = await newTransport(http, auth)
    .request({ method: "GET", path: "/a", scopes: SCOPES })
    .catch((e) => e);
  assert.equal(error.message, "Getting an access token failed: the AuthClient gave no token");
  assert.equal(error.requestId, http.requests[0].headers["UBIK-Req-Id"]);
});

test("a token failure on the retry keeps the request id of the call already sent", async () => {
  const http = new FakeHttpClient(response(401, "expired"));
  let calls = 0;
  const auth = {
    getAccessToken: async () => {
      calls++;
      if (calls === 2) {
        throw new Error("signed out");
      }
      return "token-1";
    },
    invalidate() {},
  };
  const error = await newTransport(http, auth)
    .request({ method: "GET", path: "/a", scopes: SCOPES })
    .catch((e) => e);
  assert.equal(error.message, "Getting an access token failed: signed out");
  assert.equal(error.requestId, http.requests[0].headers["UBIK-Req-Id"]);
});

test("an AuthClient's UBIKError comes back as it is", async () => {
  const failure = new ConnectionError("Getting an access token failed: offline", "r-1");
  const auth = { getAccessToken: () => Promise.reject(failure) };
  await assert.rejects(
    newTransport(new FakeHttpClient(), auth).request({ method: "GET", path: "/a", scopes: SCOPES }),
    (error) => error === failure,
  );
});

test("a download sends no token and no request id, with the 10-minute timeout", async () => {
  const http = new FakeHttpClient(response(200, "RIFF...."));
  const auth = new FakeAuthClient();
  const stream = await newTransport(http, auth).download("https://storage.example.test/f?sig=1");
  assert.equal(await new Response(stream).text(), "RIFF....");
  const [request] = http.requests;
  assert.equal(request.url, "https://storage.example.test/f?sig=1");
  assert.deepEqual(request.headers, { "User-Agent": "test-agent" });
  assert.equal(request.timeoutMs, 600_000);
  assert.equal(auth.count, 0);
});

test("a failed download is a UBIKError with its status", async () => {
  const http = new FakeHttpClient(response(403, "<Error>expired</Error>"));
  await assert.rejects(newTransport(http).download("https://storage.example.test/f"), {
    name: "UBIKError",
    statusCode: 403,
    message: "Downloading the file failed: HTTP 403",
  });
});

test("a failed download frees its connection", async () => {
  let cancelled = false;
  const body = new ReadableStream({
    cancel() {
      cancelled = true;
    },
  });
  const http = new FakeHttpClient({ status: 500, headers: {}, body });
  await assert.rejects(newTransport(http).download("https://storage.example.test/f"));
  assert.equal(cancelled, true);
});

test("a download with no answer is a ConnectionError", async () => {
  const http = new FakeHttpClient(() => Promise.reject(new Error("offline")));
  await assert.rejects(newTransport(http).download("https://storage.example.test/f"), {
    name: "ConnectionError",
    statusCode: 0,
  });
});

/** A body that says when it is being read, then fails with the given error. */
function brokenBody(onRead, error) {
  return new ReadableStream(
    {
      pull(controller) {
        onRead();
        controller.error(error);
      },
    },
    { highWaterMark: 0 }, // nothing runs before the first read
  );
}

test("aborted while the answer is read, success or refusal: the signal's reason, not a ConnectionError", async () => {
  for (const status of [200, 500]) {
    const controller = new AbortController();
    const reason = new Error("stopped by the app");
    const body = brokenBody(() => controller.abort(reason), new Error("terminated"));
    const http = new FakeHttpClient({ status, headers: {}, body });
    await assert.rejects(
      newTransport(http).request({
        method: "GET",
        path: "/x",
        scopes: SCOPES,
        signal: controller.signal,
      }),
      (error) => error === reason,
      `status ${status}`,
    );
  }
});

test("an answer that breaks after the 401 retry is a ConnectionError with the call's request id", async () => {
  const http = new FakeHttpClient(response(401, "Invalid access token"), {
    status: 500,
    headers: {},
    body: brokenBody(() => {}, new Error("terminated")),
  });
  await assert.rejects(
    newTransport(http).request({ method: "GET", path: "/x", scopes: SCOPES }),
    (error) =>
      error instanceof ConnectionError &&
      error.requestId === http.requests[0].headers["UBIK-Req-Id"] &&
      error.requestId !== "",
  );
});
