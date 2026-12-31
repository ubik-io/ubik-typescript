// ubik.loginAccounts(), ubik.groups(): routes, scopes, the email in get's path, list defaults and
// paging, errors. The API sends its JSON as Content-Type: text/plain.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NotFoundError, PermissionDeniedError, UBIK, UBIKError } from "@ubik-io/ubik";
import { FakeAuthClient, FakeHttpClient, response } from "./helpers.mjs";

const ORG = "org-1";
const READ = [`login:${ORG}:rw`];

/** A JSON answer, as the login account routes send it: Content-Type text/plain. */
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

test("search sends POST /api/v1/auth/user/search with { org_id, q } and returns the answer as is", async () => {
  const answer = {
    data: [{ email: "julie.gagnon@example.com", fullname: "Julie Gagnon" }],
    total: 4,
  };
  const { ubik, httpClient, authClient } = client(plainJSON(200, answer));
  assert.deepEqual(await ubik.loginAccounts().search("julie"), answer);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/auth/user/search");
  assert.deepEqual(bodyOf(request), { org_id: ORG, q: "julie" });
  assert.deepEqual(authClient.calls, [READ]);
});

test("search: an empty q, or one of only spaces, is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const q of ["", "   ", "\t\n", "\u0085 \u3000", undefined]) {
    await assert.rejects(ubik.loginAccounts().search(q), /q is required/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("search sends a q of control characters: the API only trims spaces, it doesn't remove them", async () => {
  const answer = { data: [], total: 0 };
  const { ubik, httpClient } = client(plainJSON(200, answer));
  assert.deepEqual(await ubik.loginAccounts().search(" \u0001 "), answer);
  assert.equal(bodyOf(httpClient.requests[0]).q, " \u0001 ");
});

test("list without arguments: by email ascending, 100 per page, org_id in the body", async () => {
  const { ubik, httpClient, authClient } = client(
    plainJSON(200, { data: [{ email: "a@example.com" }], total: 1 }),
  );
  const page = await ubik.loginAccounts().list();
  assert.deepEqual(page.data, [{ email: "a@example.com" }]);
  assert.equal(page.total, 1);
  assert.equal(page.hasNextPage(), false);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/auth/user/list");
  assert.deepEqual(bodyOf(request), {
    org_id: ORG,
    list_query: {
      filter: { operation_list: [] },
      sort: { field_name: "", is_ascending: true },
      limit: { nb_per_page: 100, page: 1 },
    },
  });
  assert.deepEqual(authClient.calls, [READ]);
});

test("list: for await walks every page with the same filter and sort", async () => {
  const { ubik, httpClient } = client(
    plainJSON(200, { data: [{ email: "c@example.com" }, { email: "b@example.com" }], total: 3 }),
    plainJSON(200, { data: [{ email: "a@example.com" }], total: 3 }),
  );
  const filter = {
    operation_list: [
      { field_name: "last_activity_timestamp_milli", operator: ">=", values: ["1"] },
    ],
  };
  const sort = { field_name: "fullname", is_ascending: false };
  const emails = [];
  for await (const account of ubik
    .loginAccounts()
    .list({ filter, sort, limit: { nb_per_page: 2, page: 1 } })) {
    emails.push(account.email);
  }
  assert.deepEqual(emails, ["c@example.com", "b@example.com", "a@example.com"]);
  assert.deepEqual(
    httpClient.requests.map((r) => bodyOf(r).list_query),
    [1, 2].map((page) => ({ filter, sort, limit: { nb_per_page: 2, page } })),
  );
});

test("list: a page past the end is empty and stops", async () => {
  const { ubik } = client(plainJSON(200, { data: [], total: 12 }));
  const page = await ubik.loginAccounts().list({ limit: { nb_per_page: 100, page: 2 } });
  assert.deepEqual(page.data, []);
  assert.equal(page.total, 12);
  assert.equal(page.hasNextPage(), false);
});

test("get sends GET /api/v1/auth/user/{standard base64 of the UTF-8 email, as is}?org_id=", async () => {
  const cases = [
    ["julie.gagnon@example.com", "anVsaWUuZ2Fnbm9uQGV4YW1wbGUuY29t"],
    // = padding and + stay as they are: the API decodes no percent-encoding.
    ["jo~e@example.com", "am9+ZUBleGFtcGxlLmNvbQ=="],
    ["x?@example.com", "eD9AZXhhbXBsZS5jb20="],
    // UTF-8 bytes, not UTF-16 code units.
    ["élise@example.com", "w6lsaXNlQGV4YW1wbGUuY29t"],
  ];
  const { ubik, httpClient, authClient } = client(
    ...cases.map(([email]) => plainJSON(200, { email })),
  );
  for (const [email, encoded] of cases) {
    assert.deepEqual(await ubik.loginAccounts().get(email), { email });
    assert.equal(Buffer.from(encoded, "base64").toString("utf8"), email);
  }
  assert.deepEqual(
    httpClient.requests.map((r) => [r.method, r.url]),
    cases.map(([, encoded]) => [
      "GET",
      `https://api.test/api/v1/auth/user/${encoded}?org_id=org-1`,
    ]),
  );
  assert.deepEqual(
    authClient.calls,
    cases.map(() => READ),
  );
});

test("get: an email whose base64 holds a /, or an empty email, is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const email of ["ab?c@example.com", "zoë@example.com"]) {
    await assert.rejects(ubik.loginAccounts().get(email), /its base64 holds a \//);
  }
  for (const email of ["", undefined]) {
    await assert.rejects(ubik.loginAccounts().get(email), /email is required/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("errors: 404 is a NotFoundError, 403 a PermissionDeniedError, 400 a UBIKError with the API's message", async () => {
  const { ubik } = client(
    response(404, ""),
    response(403, "You need scope 'login:org-1:rw' to perform this request", {
      "content-type": "text/plain; charset=utf-8",
    }),
    response(400, "invalid email", { "content-type": "text/plain; charset=utf-8" }),
  );
  await assert.rejects(ubik.loginAccounts().get("nobody@example.com"), NotFoundError);
  await assert.rejects(ubik.loginAccounts().list(), PermissionDeniedError);
  await assert.rejects(
    ubik.loginAccounts().get("not-an-email"),
    (error) =>
      error instanceof UBIKError && error.statusCode === 400 && error.message === "invalid email",
  );
});

test("groups().list without arguments: by name, 100 per page, org_id in the body", async () => {
  const { ubik, httpClient, authClient } = client(
    plainJSON(200, { data: [{ id: "g1" }], total: 1 }),
  );
  const page = await ubik.groups().list();
  assert.deepEqual(page.data, [{ id: "g1" }]);
  assert.equal(page.total, 1);
  assert.equal(page.hasNextPage(), false);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/auth/group/list");
  assert.deepEqual(bodyOf(request), {
    org_id: ORG,
    list_query: {
      filter: { operation_list: [] },
      sort: { field_name: "name", is_ascending: true },
      limit: { nb_per_page: 100, page: 1 },
    },
  });
  assert.deepEqual(authClient.calls, [READ]);
});

test("groups().list: for await walks every page with the same filter and sort", async () => {
  const { ubik, httpClient } = client(
    plainJSON(200, { data: [{ id: "a" }, { id: "b" }], total: 3 }),
    plainJSON(200, { data: [{ id: "c" }], total: 3 }),
  );
  const filter = {
    operation_list: [{ field_name: "billing_identity_id", operator: "=", values: [""] }],
  };
  const sort = { field_name: "creation_timestamp_milli", is_ascending: false };
  const ids = [];
  for await (const group of ubik
    .groups()
    .list({ filter, sort, limit: { nb_per_page: 2, page: 1 } })) {
    ids.push(group.id);
  }
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.deepEqual(
    httpClient.requests.map((r) => bodyOf(r).list_query),
    [1, 2].map((page) => ({ filter, sort, limit: { nb_per_page: 2, page } })),
  );
});

test("groups().get: the id is one encoded segment, never empty; a 404 is a NotFoundError", async () => {
  const { ubik, httpClient, authClient } = client(
    plainJSON(200, { id: "a/b" }),
    response(404, "Group does not exist"),
  );
  assert.deepEqual(await ubik.groups().get("a/b"), { id: "a/b" });
  assert.equal(httpClient.requests[0].url, "https://api.test/api/v1/auth/group/a%2Fb?org_id=org-1");
  assert.deepEqual(authClient.calls, [READ]);
  await assert.rejects(ubik.groups().get("gone"), NotFoundError);
  await assert.rejects(ubik.groups().get(""), /id/);
  assert.equal(httpClient.requests.length, 2);
});
