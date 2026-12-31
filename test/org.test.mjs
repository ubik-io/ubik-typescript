// ubik.org(), ubik.billingIdentities(): routes, scopes, errors.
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

test("billingIdentities().list without arguments: by name, 100 per page, no org_id in the body", async () => {
  const { ubik, httpClient, authClient } = client(
    "org-1",
    jsonResponse(200, { data: [{ id: "a" }], total: 1 }),
  );
  const page = await ubik.billingIdentities().list();
  assert.deepEqual(page.data, [{ id: "a" }]);
  assert.equal(page.total, 1);
  assert.equal(page.hasNextPage(), false);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/org/org-1/billing-identity/list");
  assert.deepEqual(JSON.parse(request.body), {
    list_query: {
      filter: { operation_list: [] },
      sort: { field_name: "name", is_ascending: true },
      limit: { nb_per_page: 100, page: 1 },
    },
  });
  assert.deepEqual(authClient.calls, [["login:org-1:rw"]]);
});

test("billingIdentities().list: for await walks every page with the same filter and sort", async () => {
  const { ubik, httpClient } = client(
    "org-1",
    jsonResponse(200, { data: [{ id: "a" }, { id: "b" }], total: 3 }),
    jsonResponse(200, { data: [{ id: "c" }], total: 3 }),
  );
  const filter = { operation_list: [{ field_name: "name", operator: "!=", values: ["Garage"] }] };
  const sort = { field_name: "creation_timestamp_milli", is_ascending: false };
  const ids = [];
  for await (const identity of ubik
    .billingIdentities()
    .list({ filter, sort, limit: { nb_per_page: 2, page: 1 } })) {
    ids.push(identity.id);
  }
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.deepEqual(
    httpClient.requests.map((r) => JSON.parse(r.body).list_query),
    [1, 2].map((page) => ({ filter, sort, limit: { nb_per_page: 2, page } })),
  );
});

test("billingIdentities().get: the id is one encoded segment, never empty; a 404 is a NotFoundError", async () => {
  const { ubik, httpClient } = client("org-1", jsonResponse(200, { id: "a/b" }), response(404, ""));
  assert.deepEqual(await ubik.billingIdentities().get("a/b"), { id: "a/b" });
  assert.equal(
    httpClient.requests[0].url,
    "https://api.test/api/v1/org/org-1/billing-identity/a%2Fb",
  );
  await assert.rejects(ubik.billingIdentities().get("gone"), NotFoundError);
  await assert.rejects(ubik.billingIdentities().get(""), /id/);
  assert.equal(httpClient.requests.length, 2);
});
