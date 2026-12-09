// ubik.extensions(): routes, scopes, list defaults and paging, errors.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NotFoundError, PermissionDeniedError, UBIK, UBIKError } from "@ubik-io/ubik";
import { FakeAuthClient, FakeHttpClient, jsonResponse, response } from "./helpers.mjs";

const ORG = "org-1";
const READ = [`login:${ORG}:rw`];
const WRITE = [`login:${ORG}:rw`, `extension:${ORG}:rw`];

function client(...handlers) {
  const httpClient = new FakeHttpClient(...handlers);
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient, host: "https://api.test" });
  return { ubik, httpClient, authClient };
}

function bodyOf(request) {
  return JSON.parse(request.body);
}

test("search sends GET /api/v1/extension/search?org_id=&q= and returns the answer as is", async () => {
  const answer = { data: [{ id: "e1", number: 200 }], total: 7 };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, answer));
  assert.deepEqual(await ubik.extensions().search("Réception & co"), answer);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(
    request.url,
    "https://api.test/api/v1/extension/search?org_id=org-1&q=R%C3%A9ception%20%26%20co",
  );
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [READ]);
});

test("search: an empty q, or one of only spaces and control characters, is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const q of ["", "   ", "\u0001\t", "\u0090 ", undefined]) {
    await assert.rejects(ubik.extensions().search(q), /q is required/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("list without arguments: by number from the smallest, 100 per page, org_id in the body", async () => {
  const { ubik, httpClient, authClient } = client(
    jsonResponse(200, { data: [{ id: "a" }], total: 1 }),
  );
  const page = await ubik.extensions().list();
  assert.deepEqual(page.data, [{ id: "a" }]);
  assert.equal(page.total, 1);
  assert.equal(page.hasNextPage(), false);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/extension/list");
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
    jsonResponse(200, { data: [{ id: "a" }, { id: "b" }], total: 3 }),
    jsonResponse(200, { data: [{ id: "c" }], total: 3 }),
  );
  const filter = { operation_list: [{ field_name: "number", operator: ">=", values: ["200"] }] };
  const sort = { field_name: "description", is_ascending: false };
  const ids = [];
  for await (const extension of ubik.extensions().list({
    filter,
    sort,
    limit: { nb_per_page: 2, page: 1 },
  })) {
    ids.push(extension.id);
  }
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.deepEqual(
    httpClient.requests.map((r) => bodyOf(r).list_query),
    [1, 2].map((page) => ({ filter, sort, limit: { nb_per_page: 2, page } })),
  );
});

test("get sends GET /api/v1/extension/{id}?org_id= with the read scope", async () => {
  const extension = { id: "e/1", number: 200 };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, extension));
  assert.deepEqual(await ubik.extensions().get("e/1"), extension);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/extension/e%2F1?org_id=org-1");
  assert.deepEqual(authClient.calls, [READ]);
});

test("get, update, remove: an empty, . or .. id is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const id of ["", ".", ".."]) {
    await assert.rejects(ubik.extensions().get(id), /id/);
    await assert.rejects(ubik.extensions().update(id, {}), /id/);
    await assert.rejects(ubik.extensions().remove(id), /id/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("add sends POST /api/v1/extension with org_id and the write scopes; 201 returns the extension", async () => {
  const added = { id: "e1", number: 202 };
  const { ubik, httpClient, authClient } = client(jsonResponse(201, added));
  const request = {
    number: 202,
    description: "Support",
    voicemail_password: "4826",
    timezone: "America/Montreal",
  };
  assert.deepEqual(await ubik.extensions().add(request), added);
  const [sent] = httpClient.requests;
  assert.equal(sent.method, "POST");
  assert.equal(sent.url, "https://api.test/api/v1/extension");
  assert.deepEqual(bodyOf(sent), { ...request, org_id: ORG });
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("add: org_id is always the client's, even if the caller passes one", async () => {
  const { ubik, httpClient } = client(jsonResponse(201, {}));
  await ubik.extensions().add({
    description: "x",
    voicemail_password: "1234",
    timezone: "UTC",
    org_id: "other-org",
  });
  assert.equal(bodyOf(httpClient.requests[0]).org_id, ORG);
});

test("add: 409 (number taken) is a UBIKError with the API's message", async () => {
  const { ubik } = client(response(409, "extension number already exists"));
  await assert.rejects(
    ubik
      .extensions()
      .add({ number: 200, description: "x", voicemail_password: "1234", timezone: "UTC" }),
    (error) =>
      error instanceof UBIKError &&
      error.statusCode === 409 &&
      error.message === "extension number already exists",
  );
});

test("update sends PATCH /api/v1/extension/{id} with { org_id, update } and the write scopes", async () => {
  const updated = { id: "e1", description: "Support" };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, updated));
  const update = { description: { value: "Support" } };
  assert.deepEqual(await ubik.extensions().update("e1", update), updated);
  const [request] = httpClient.requests;
  assert.equal(request.method, "PATCH");
  assert.equal(request.url, "https://api.test/api/v1/extension/e1");
  assert.deepEqual(bodyOf(request), { org_id: ORG, update });
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("remove sends DELETE /api/v1/extension/{id}?org_id= with extension rw only; null gives undefined", async () => {
  const { ubik, httpClient, authClient } = client(
    response(200, "null", { "content-type": "text/plain" }),
  );
  assert.equal(await ubik.extensions().remove("e1"), undefined);
  const [request] = httpClient.requests;
  assert.equal(request.method, "DELETE");
  assert.equal(request.url, "https://api.test/api/v1/extension/e1?org_id=org-1");
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [[`extension:${ORG}:rw`]]);
});

test("errors: 404 is a NotFoundError, 403 a PermissionDeniedError", async () => {
  const { ubik } = client(
    response(404, ""),
    response(404, ""),
    response(403, "cannot write extensions"),
  );
  await assert.rejects(ubik.extensions().get("e1"), NotFoundError);
  await assert.rejects(ubik.extensions().update("e1", {}), NotFoundError);
  await assert.rejects(ubik.extensions().remove("e1"), PermissionDeniedError);
});
