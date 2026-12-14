// ubik.virtualReceptionists(): routes, scopes, list defaults and paging, errors.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NotFoundError, PermissionDeniedError, UBIK, UBIKError } from "@ubik-io/ubik";
import { FakeAuthClient, FakeHttpClient, jsonResponse, response } from "./helpers.mjs";

const ORG = "org-1";
const READ = [`login:${ORG}:rw`];
const WRITE = [`login:${ORG}:rw`, `ivr:${ORG}:rw`];

function client(...handlers) {
  const httpClient = new FakeHttpClient(...handlers);
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient, host: "https://api.test" });
  return { ubik, httpClient, authClient };
}

function bodyOf(request) {
  return JSON.parse(request.body);
}

test("search sends GET /api/v1/ivr/search?org_id=&q= and returns the answer as is", async () => {
  const answer = { data: [{ id: "i1", description: "Main menu" }], total: 7 };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, answer));
  assert.deepEqual(await ubik.virtualReceptionists().search("Menu & co"), answer);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/ivr/search?org_id=org-1&q=Menu%20%26%20co");
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [READ]);
});

test("search: an empty q, or one of only spaces and control characters, is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const q of ["", "   ", "\u0001\t", "\u0090 ", undefined]) {
    await assert.rejects(ubik.virtualReceptionists().search(q), /q is required/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("list without arguments: by creation time from the oldest, 100 per page, org_id in the body", async () => {
  const { ubik, httpClient, authClient } = client(
    jsonResponse(200, { data: [{ id: "a" }], total: 1 }),
  );
  const page = await ubik.virtualReceptionists().list();
  assert.deepEqual(page.data, [{ id: "a" }]);
  assert.equal(page.total, 1);
  assert.equal(page.hasNextPage(), false);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/ivr/list");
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
  const filter = {
    operation_list: [{ field_name: "description", operator: "=", values: ["Main menu"] }],
  };
  const sort = { field_name: "description", is_ascending: false };
  const ids = [];
  for await (const ivr of ubik.virtualReceptionists().list({
    filter,
    sort,
    limit: { nb_per_page: 2, page: 1 },
  })) {
    ids.push(ivr.id);
  }
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.deepEqual(
    httpClient.requests.map((r) => bodyOf(r).list_query),
    [1, 2].map((page) => ({ filter, sort, limit: { nb_per_page: 2, page } })),
  );
});

test("get sends GET /api/v1/ivr/{id}?org_id= with the read scope", async () => {
  const ivr = { id: "i/1", description: "Main menu" };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, ivr));
  assert.deepEqual(await ubik.virtualReceptionists().get("i/1"), ivr);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/ivr/i%2F1?org_id=org-1");
  assert.deepEqual(authClient.calls, [READ]);
});

test("get, update, remove: an empty, . or .. id is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const id of ["", ".", ".."]) {
    await assert.rejects(ubik.virtualReceptionists().get(id), /id/);
    await assert.rejects(ubik.virtualReceptionists().update(id, {}), /id/);
    await assert.rejects(ubik.virtualReceptionists().remove(id), /id/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("add sends POST /api/v1/ivr with org_id and the write scopes; 201 returns the virtual receptionist", async () => {
  const added = { id: "i1", description: "Support menu" };
  const { ubik, httpClient, authClient } = client(jsonResponse(201, added));
  const request = { description: "Support menu", audio_file_id: "f1", language: "fr" };
  assert.deepEqual(await ubik.virtualReceptionists().add(request), added);
  const [sent] = httpClient.requests;
  assert.equal(sent.method, "POST");
  assert.equal(sent.url, "https://api.test/api/v1/ivr");
  assert.deepEqual(bodyOf(sent), { ...request, org_id: ORG });
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("add: org_id is always the client's, even if the caller passes one", async () => {
  const { ubik, httpClient } = client(jsonResponse(201, {}));
  await ubik.virtualReceptionists().add({
    description: "x",
    audio_file_id: "f1",
    language: "en",
    org_id: "other-org",
  });
  assert.equal(bodyOf(httpClient.requests[0]).org_id, ORG);
});

test("add: 400 (greeting not a converted audio file) is a UBIKError with the API's message", async () => {
  const { ubik } = client(response(400, "audio_file_id is not a converted audio file"));
  await assert.rejects(
    ubik.virtualReceptionists().add({ description: "x", audio_file_id: "f1", language: "en" }),
    (error) =>
      error instanceof UBIKError &&
      error.statusCode === 400 &&
      error.message === "audio_file_id is not a converted audio file",
  );
});

test("update sends PATCH /api/v1/ivr/{id} with { org_id, update } and the write scopes", async () => {
  const updated = { id: "i1", description: "Main menu" };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, updated));
  const update = {
    incoming_calls: { four: { type: "VOICEMAIL", destination: "e1" } },
    after_audio_file_settings: { wait_nb_seconds: { value: 5 } },
  };
  assert.deepEqual(await ubik.virtualReceptionists().update("i1", update), updated);
  const [request] = httpClient.requests;
  assert.equal(request.method, "PATCH");
  assert.equal(request.url, "https://api.test/api/v1/ivr/i1");
  assert.deepEqual(bodyOf(request), { org_id: ORG, update });
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("remove sends DELETE /api/v1/ivr/{id}?org_id= with login and ivr rw; null gives undefined", async () => {
  const { ubik, httpClient, authClient } = client(
    response(200, "null", { "content-type": "text/plain" }),
  );
  assert.equal(await ubik.virtualReceptionists().remove("i1"), undefined);
  const [request] = httpClient.requests;
  assert.equal(request.method, "DELETE");
  assert.equal(request.url, "https://api.test/api/v1/ivr/i1?org_id=org-1");
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("errors: 404 is a NotFoundError, 403 a PermissionDeniedError", async () => {
  const { ubik } = client(
    response(404, ""),
    response(404, ""),
    response(404, ""),
    response(403, "Your access_token does not give you access to write IVRs"),
  );
  await assert.rejects(ubik.virtualReceptionists().get("i1"), NotFoundError);
  await assert.rejects(ubik.virtualReceptionists().update("i1", {}), NotFoundError);
  await assert.rejects(ubik.virtualReceptionists().remove("i1"), NotFoundError);
  await assert.rejects(
    ubik.virtualReceptionists().add({ description: "x", audio_file_id: "f1", language: "en" }),
    PermissionDeniedError,
  );
});
