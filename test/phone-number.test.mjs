// ubik.phoneNumbers(): routes, scopes, list defaults and paging, errors.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NotFoundError, PermissionDeniedError, UBIK, UBIKError } from "@ubik-io/ubik";
import { FakeAuthClient, FakeHttpClient, jsonResponse, response } from "./helpers.mjs";

const ORG = "org-1";
const READ = [`login:${ORG}:rw`];
const WRITE = [`login:${ORG}:rw`, `phone-number:${ORG}:rw`];

function client(...handlers) {
  const httpClient = new FakeHttpClient(...handlers);
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient, host: "https://api.test" });
  return { ubik, httpClient, authClient };
}

function bodyOf(request) {
  return JSON.parse(request.body);
}

const ADDRESS = {
  line1: "1 Rue Principale",
  line2: "",
  city: "Montréal",
  zone_code: "QC",
  postal_code: "H2X 1Y4",
  country_code: "CA",
};

test("search sends GET /api/v1/phone-number/search?org_id=&q= and returns the answer as is", async () => {
  const answer = { data: [{ id: "n1", phone_number_e164: "+15145550100" }], total: 4 };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, answer));
  assert.deepEqual(await ubik.phoneNumbers().search("+1 514"), answer);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(
    request.url,
    "https://api.test/api/v1/phone-number/search?org_id=org-1&q=%2B1%20514",
  );
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [READ]);
});

test("search: an empty q, or one of only spaces and control characters, is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const q of ["", "   ", "\u0001\t", "\u0090 ", undefined]) {
    await assert.rejects(ubik.phoneNumbers().search(q), /q is required/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("list without arguments: by phone_number_e164, 100 per page, org_id in the body", async () => {
  const { ubik, httpClient, authClient } = client(
    jsonResponse(200, { data: [{ id: "a" }], total: 1 }),
  );
  const page = await ubik.phoneNumbers().list();
  assert.deepEqual(page.data, [{ id: "a" }]);
  assert.equal(page.total, 1);
  assert.equal(page.hasNextPage(), false);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/phone-number/list");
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
  const filter = { operation_list: [{ field_name: "status", operator: "=", values: ["ACTIVE"] }] };
  const sort = { field_name: "creation_timestamp_milli", is_ascending: false };
  const ids = [];
  for await (const number of ubik.phoneNumbers().list({
    filter,
    sort,
    limit: { nb_per_page: 2, page: 1 },
  })) {
    ids.push(number.id);
  }
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.deepEqual(
    httpClient.requests.map((r) => bodyOf(r).list_query),
    [1, 2].map((page) => ({ filter, sort, limit: { nb_per_page: 2, page } })),
  );
});

test("get sends GET /api/v1/phone-number/{id}?org_id= with the read scope", async () => {
  const number = { id: "n/1", phone_number_e164: "+15145550100" };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, number));
  assert.deepEqual(await ubik.phoneNumbers().get("n/1"), number);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/phone-number/n%2F1?org_id=org-1");
  assert.deepEqual(authClient.calls, [READ]);
});

test("get, update, remove: an empty, . or .. id is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const id of ["", ".", ".."]) {
    await assert.rejects(ubik.phoneNumbers().get(id), /id/);
    await assert.rejects(ubik.phoneNumbers().update(id, {}), /id/);
    await assert.rejects(ubik.phoneNumbers().remove(id), /id/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("update sends PATCH /api/v1/phone-number/{id} with { org_id, update } and the write scopes", async () => {
  const updated = { id: "n1", general_settings: { language: "fr" } };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, updated));
  const update = { general_settings: { language: { value: "fr" } }, holidays: null };
  assert.deepEqual(await ubik.phoneNumbers().update("n1", update), updated);
  const [request] = httpClient.requests;
  assert.equal(request.method, "PATCH");
  assert.equal(request.url, "https://api.test/api/v1/phone-number/n1");
  assert.deepEqual(bodyOf(request), { org_id: ORG, update });
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("update: 503 (emergency service provider unreachable) is a UBIKError with the API's message", async () => {
  const { ubik } = client(response(503, "emergency service unavailable"));
  await assert.rejects(
    ubik.phoneNumbers().update("n1", { emergency_address: ADDRESS }),
    (error) =>
      error instanceof UBIKError &&
      error.statusCode === 503 &&
      error.message === "emergency service unavailable",
  );
});

test("remove sends DELETE /api/v1/phone-number/{id}?org_id= with the write scopes; null gives undefined", async () => {
  const { ubik, httpClient, authClient } = client(
    response(200, "null", { "content-type": "text/plain" }),
  );
  assert.equal(await ubik.phoneNumbers().remove("n1"), undefined);
  const [request] = httpClient.requests;
  assert.equal(request.method, "DELETE");
  assert.equal(request.url, "https://api.test/api/v1/phone-number/n1?org_id=org-1");
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("remove: 409 (the organization's last phone number) is a UBIKError with the API's message", async () => {
  const { ubik } = client(response(409, "cannot remove the last phone number"));
  await assert.rejects(
    ubik.phoneNumbers().remove("n1"),
    (error) =>
      error instanceof UBIKError &&
      error.statusCode === 409 &&
      error.message === "cannot remove the last phone number",
  );
});

test("checkEmergencyAddress sends POST /api/v1/phone-number/emergency-address/validate with org_id and the read scope", async () => {
  const answer = { valid: false, message: "Unknown street", suggestion: null };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, answer));
  const request = { address: ADDRESS, phone_number_e164: "+15145550100" };
  assert.deepEqual(await ubik.phoneNumbers().checkEmergencyAddress(request), answer);
  const [sent] = httpClient.requests;
  assert.equal(sent.method, "POST");
  assert.equal(sent.url, "https://api.test/api/v1/phone-number/emergency-address/validate");
  assert.deepEqual(bodyOf(sent), { ...request, org_id: ORG });
  assert.deepEqual(authClient.calls, [READ]);
});

test("checkEmergencyAddress: org_id is always the client's, even if the caller passes one", async () => {
  const { ubik, httpClient } = client(jsonResponse(200, { valid: true }));
  await ubik.phoneNumbers().checkEmergencyAddress({ address: ADDRESS, org_id: "other-org" });
  assert.equal(bodyOf(httpClient.requests[0]).org_id, ORG);
});

test("errors: 404 is a NotFoundError, 403 a PermissionDeniedError", async () => {
  const { ubik } = client(
    response(404, ""),
    response(404, ""),
    response(403, "cannot write phone numbers"),
  );
  await assert.rejects(ubik.phoneNumbers().get("n1"), NotFoundError);
  await assert.rejects(ubik.phoneNumbers().update("n1", {}), NotFoundError);
  await assert.rejects(ubik.phoneNumbers().remove("n1"), PermissionDeniedError);
});
