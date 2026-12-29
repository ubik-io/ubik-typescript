// ubik.phoneSystemUsers(): routes, scopes, list defaults and paging, errors.
// The API sends its JSON as Content-Type: text/plain.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NotFoundError, PermissionDeniedError, UBIK, UBIKError } from "@ubik-io/ubik";
import { FakeAuthClient, FakeHttpClient, response } from "./helpers.mjs";

const ORG = "org-1";
const READ = [`login:${ORG}:rw`];

/** A JSON answer, as the user routes send it: Content-Type text/plain. */
function plainJSON(status, value) {
  return response(status, JSON.stringify(value), { "content-type": "text/plain; charset=utf-8" });
}

function client(...handlers) {
  const httpClient = new FakeHttpClient(...handlers);
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient, host: "https://api.test" });
  return { ubik, httpClient, authClient };
}

function bodyOf(request) {
  return JSON.parse(request.body);
}

test("search sends GET /api/v1/user/search?org_id=&q= and returns the answer as is", async () => {
  const answer = { data: [{ id: "u1", fullname: "Julie Gagnon" }], total: 4 };
  const { ubik, httpClient, authClient } = client(plainJSON(200, answer));
  assert.deepEqual(await ubik.phoneSystemUsers().search("Julie Gagnon"), answer);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/user/search?org_id=org-1&q=Julie%20Gagnon");
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [READ]);
});

test("search: an empty q, or one of only spaces and control characters, is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const q of ["", "   ", "\u0001\t", "\u0085 ", undefined]) {
    await assert.rejects(ubik.phoneSystemUsers().search(q), /q is required/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("list without arguments: by name, 100 per page, org_id in the body", async () => {
  const { ubik, httpClient, authClient } = client(
    plainJSON(200, { data: [{ id: "a" }], total: 1 }),
  );
  const page = await ubik.phoneSystemUsers().list();
  assert.deepEqual(page.data, [{ id: "a" }]);
  assert.equal(page.total, 1);
  assert.equal(page.hasNextPage(), false);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/user/list");
  assert.deepEqual(bodyOf(request), {
    org_id: ORG,
    list_query: {
      filter: { operation_list: [] },
      sort: { field_name: "fullname", is_ascending: true },
      limit: { nb_per_page: 100, page: 1 },
    },
  });
  assert.deepEqual(authClient.calls, [READ]);
});

test("list: for await walks every page with the same filter and sort", async () => {
  const { ubik, httpClient } = client(
    plainJSON(200, { data: [{ id: "a" }, { id: "b" }], total: 3 }),
    plainJSON(200, { data: [{ id: "c" }], total: 3 }),
  );
  const filter = {
    operation_list: [{ field_name: "billing_identity_id", operator: "=", values: ["b1", ""] }],
  };
  const sort = { field_name: "creation_timestamp_milli", is_ascending: false };
  const ids = [];
  for await (const user of ubik
    .phoneSystemUsers()
    .list({ filter, sort, limit: { nb_per_page: 2, page: 1 } })) {
    ids.push(user.id);
  }
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.deepEqual(
    httpClient.requests.map((r) => bodyOf(r).list_query),
    [1, 2].map((page) => ({ filter, sort, limit: { nb_per_page: 2, page } })),
  );
});

test("get sends GET /api/v1/user/{user_id}?org_id=, the id as one encoded segment", async () => {
  const user = { id: "u/1", fullname: "Julie Gagnon", auth_user: null, billing_identity: null };
  const { ubik, httpClient, authClient } = client(plainJSON(200, user));
  assert.deepEqual(await ubik.phoneSystemUsers().get("u/1"), user);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/user/u%2F1?org_id=org-1");
  assert.deepEqual(authClient.calls, [READ]);
});

test("get: an empty, . or .. id is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const id of ["", ".", "..", undefined]) {
    await assert.rejects(ubik.phoneSystemUsers().get(id), /id/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("errors: 404 is a NotFoundError, 403 a PermissionDeniedError, 400 a UBIKError with the API's message", async () => {
  const text = { "content-type": "text/plain; charset=utf-8" };
  const { ubik } = client(
    response(404, ""),
    response(403, "Your access_token does not give you access to this resource", text),
    response(400, "field q cannot be empty", text),
  );
  await assert.rejects(ubik.phoneSystemUsers().get("gone"), NotFoundError);
  await assert.rejects(ubik.phoneSystemUsers().list(), PermissionDeniedError);
  await assert.rejects(
    ubik.phoneSystemUsers().search("a"),
    (error) =>
      error instanceof UBIKError &&
      error.statusCode === 400 &&
      error.message === "field q cannot be empty",
  );
});

test("phoneSystemUsers() and users() are two modules: the phone system's people, and the login accounts", async () => {
  const { ubik, httpClient } = client(
    plainJSON(200, { data: [], total: 0 }),
    plainJSON(200, { data: [], total: 0 }),
  );
  await ubik.phoneSystemUsers().list();
  await ubik.users().list();
  assert.deepEqual(
    httpClient.requests.map((r) => new URL(r.url).pathname),
    ["/api/v1/user/list", "/api/v1/auth/user/list"],
  );
});
