// ubik.phones(): routes, scopes, list defaults and paging, errors.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NotFoundError, PermissionDeniedError, UBIK, UBIKError } from "@ubik-io/ubik";
import { FakeAuthClient, FakeHttpClient, jsonResponse, response } from "./helpers.mjs";

const ORG = "org-1";
const READ = [`login:${ORG}:rw`];
const WRITE = [`login:${ORG}:rw`, `phone:${ORG}:rw`];

function client(...handlers) {
  const httpClient = new FakeHttpClient(...handlers);
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient, host: "https://api.test" });
  return { ubik, httpClient, authClient };
}

function bodyOf(request) {
  return JSON.parse(request.body);
}

test("search sends GET /api/v1/phone/profile/search?org_id=&q= and returns the answer as is", async () => {
  const answer = { data: [{ id: "p1", description: "Front desk" }], total: 4 };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, answer));
  assert.deepEqual(await ubik.phones().search("Front desk"), answer);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(
    request.url,
    "https://api.test/api/v1/phone/profile/search?org_id=org-1&q=Front%20desk",
  );
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [READ]);
});

test("search: an empty q, or one of only spaces and control characters, is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const q of ["", "   ", "\u0001\t", "\u0085 ", undefined]) {
    await assert.rejects(ubik.phones().search(q), /q is required/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("search sends the caller's text as typed, even a q only the API's rule keeps", async () => {
  const answer = { data: [], total: 0 };
  const { ubik, httpClient } = client(jsonResponse(200, answer), jsonResponse(200, answer));
  // U+FEFF is neither a control nor a space for the API; JS trim() would drop it.
  await ubik.phones().search(String.fromCodePoint(0xfeff));
  await ubik.phones().search(" a ");
  assert.deepEqual(
    httpClient.requests.map((request) => new URL(request.url).search),
    ["?org_id=org-1&q=%EF%BB%BF", "?org_id=org-1&q=%20a%20"],
  );
});

test("list without arguments: by description ascending, 100 per page, org_id in the body", async () => {
  const { ubik, httpClient, authClient } = client(
    jsonResponse(200, { data: [{ id: "a" }], total: 1 }),
  );
  const page = await ubik.phones().list();
  assert.deepEqual(page.data, [{ id: "a" }]);
  assert.equal(page.total, 1);
  assert.equal(page.hasNextPage(), false);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/phone/profile/list");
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
  const filter = { operation_list: [{ field_name: "user_id", operator: "=", values: ["u1"] }] };
  const sort = { field_name: "creation_timestamp_milli", is_ascending: false };
  const ids = [];
  for await (const phone of ubik.phones().list({
    filter,
    sort,
    limit: { nb_per_page: 2, page: 1 },
  })) {
    ids.push(phone.id);
  }
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.deepEqual(
    httpClient.requests.map((r) => bodyOf(r).list_query),
    [1, 2].map((page) => ({ filter, sort, limit: { nb_per_page: 2, page } })),
  );
});

test("get sends GET /api/v1/phone/profile/{phone_id}?org_id= with the read scope", async () => {
  const phone = { id: "p/1", description: "Front desk" };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, phone));
  assert.deepEqual(await ubik.phones().get("p/1"), phone);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/phone/profile/p%2F1?org_id=org-1");
  assert.deepEqual(authClient.calls, [READ]);
});

test("get, update, remove: an empty, . or .. id is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const id of ["", ".", ".."]) {
    await assert.rejects(ubik.phones().get(id), /id/);
    await assert.rejects(ubik.phones().update(id, {}), /id/);
    await assert.rejects(ubik.phones().remove(id), /id/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("add sends POST /api/v1/phone/profile with { org_id, description } and the write scopes; 201 gives the answer as is", async () => {
  const answer = { phone: { id: "p1", description: "Conference room" } };
  const { ubik, httpClient, authClient } = client(jsonResponse(201, answer));
  assert.deepEqual(await ubik.phones().add({ description: "Conference room" }), answer);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/phone/profile");
  assert.deepEqual(bodyOf(request), { description: "Conference room", org_id: ORG });
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("add, update: org_id is always the client's, even if the caller passes one", async () => {
  const { ubik, httpClient } = client(jsonResponse(201, { phone: {} }), jsonResponse(200, {}));
  await ubik.phones().add({ description: "x", org_id: "other-org" });
  await ubik.phones().update("p1", { org_id: "other-org" });
  assert.deepEqual(
    httpClient.requests.map((r) => bodyOf(r).org_id),
    [ORG, ORG],
  );
});

test("update sends PATCH /api/v1/phone/profile/{phone_id} with the settings and org_id at the top, and the write scopes", async () => {
  const updated = { id: "p1", description: "Front desk" };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, updated));
  const request = { description: { value: "Front desk" }, address: { value: null }, user_id: null };
  assert.deepEqual(await ubik.phones().update("p1", request), updated);
  const [sent] = httpClient.requests;
  assert.equal(sent.method, "PATCH");
  assert.equal(sent.url, "https://api.test/api/v1/phone/profile/p1");
  assert.deepEqual(bodyOf(sent), { ...request, org_id: ORG });
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("update: 409 (call recording without a user or add-on) and 503 (emergency call centre unreachable) are UBIKErrors with the API's message", async () => {
  const { ubik } = client(
    response(409, "a phone without a user cannot record calls"),
    response(503, "Emergency address validation is unavailable"),
  );
  await assert.rejects(
    ubik.phones().update("p1", {
      call_recording_settings: {
        value: { incoming_calls_enabled: true, outgoing_calls_enabled: false },
      },
    }),
    (error) =>
      error instanceof UBIKError &&
      error.statusCode === 409 &&
      error.message === "a phone without a user cannot record calls",
  );
  await assert.rejects(
    ubik.phones().update("p1", { address: { value: null } }),
    (error) =>
      error instanceof UBIKError &&
      error.statusCode === 503 &&
      error.message === "Emergency address validation is unavailable",
  );
});

test("remove sends DELETE /api/v1/phone/profile/{phone_id}?org_id= with the write scopes; null gives undefined", async () => {
  const { ubik, httpClient, authClient } = client(
    response(200, "null", { "content-type": "text/plain" }),
  );
  assert.equal(await ubik.phones().remove("p1"), undefined);
  const [request] = httpClient.requests;
  assert.equal(request.method, "DELETE");
  assert.equal(request.url, "https://api.test/api/v1/phone/profile/p1?org_id=org-1");
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("errors: 404 is a NotFoundError, 403 a PermissionDeniedError", async () => {
  const { ubik } = client(
    response(404, ""),
    response(404, ""),
    response(403, "Your access_token does not give you access to this resource"),
  );
  await assert.rejects(ubik.phones().get("p1"), NotFoundError);
  await assert.rejects(ubik.phones().update("p1", {}), NotFoundError);
  await assert.rejects(ubik.phones().add({ description: "x" }), PermissionDeniedError);
});
