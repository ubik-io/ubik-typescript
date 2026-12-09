// ubik.org(): route, scopes, errors.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NotFoundError, PermissionDeniedError, UBIK } from "@ubik-io/ubik";
import { FakeAuthClient, FakeHttpClient, jsonResponse, response } from "./helpers.mjs";

function client(orgId, ...handlers) {
  const httpClient = new FakeHttpClient(...handlers);
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId, authClient, httpClient, host: "https://api.test" });
  return { ubik, httpClient, authClient };
}

test("get sends GET /api/v1/org/{org_id} with the client's org and the login scope; the answer comes back as is", async () => {
  const answer = { id: "org-1", name: "Example Inc.", activation: "ACTIVE" };
  const { ubik, httpClient, authClient } = client("org-1", jsonResponse(200, answer));
  assert.deepEqual(await ubik.org().get(), answer);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/org/org-1");
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [["login:org-1:rw"]]);
});

test("get: the org id is one path segment, encoded", async () => {
  const { ubik, httpClient } = client("a/b?c", jsonResponse(200, {}));
  await ubik.org().get();
  assert.equal(httpClient.requests[0].url, "https://api.test/api/v1/org/a%2Fb%3Fc");
});

test("get: an org id of . or .. is refused before any call", async () => {
  for (const orgId of [".", ".."]) {
    const { ubik, httpClient } = client(orgId);
    await assert.rejects(ubik.org().get(), /orgId can't be/);
    assert.equal(httpClient.requests.length, 0);
  }
});

test("errors: 404 is a NotFoundError, 403 a PermissionDeniedError", async () => {
  const { ubik } = client(
    "org-1",
    response(404, "Org does not exist"),
    response(403, "Your access_token does not give you access to this resource"),
  );
  await assert.rejects(ubik.org().get(), NotFoundError);
  await assert.rejects(ubik.org().get(), PermissionDeniedError);
});
