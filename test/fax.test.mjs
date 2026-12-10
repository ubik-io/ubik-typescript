// ubik.faxes(): routes, scopes (login only where the answer names senders),
// the direction, list defaults and paging, the PDF link and its download,
// errors.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NotFoundError, UBIK, UBIKError } from "@ubik-io/ubik";
import { FakeAuthClient, FakeHttpClient, jsonResponse, response } from "./helpers.mjs";

const ORG = "org-1";
const READ = [`login:${ORG}:rw`, `fax:${ORG}:r`];
const LINK = [`fax:${ORG}:r`];

function client(...handlers) {
  const httpClient = new FakeHttpClient(...handlers);
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient, host: "https://api.test" });
  return { ubik, httpClient, authClient };
}

async function readAll(stream) {
  return new TextDecoder().decode(await new Response(stream).arrayBuffer());
}

test("list sends POST /api/v1/fax/list with { org_id, direction, list_query }: newest first, 100 per page", async () => {
  const fax = { id: "f1", direction: "SENT", status: "SOMETHING_NEW" };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, { data: [fax], total: 1 }));
  const page = await ubik.faxes().list("SENT");
  assert.deepEqual(page.data, [fax]);
  assert.equal(page.total, 1);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/fax/list");
  assert.deepEqual(JSON.parse(request.body), {
    org_id: ORG,
    direction: "SENT",
    list_query: {
      filter: { operation_list: [] },
      sort: { field_name: "creation_timestamp_milli", is_ascending: false },
      limit: { nb_per_page: 100, page: 1 },
    },
  });
  assert.deepEqual(authClient.calls, [READ]);
});

test("list keeps the caller's filter, sort and limit as given", async () => {
  const { ubik, httpClient } = client(jsonResponse(200, { data: [], total: 0 }));
  const query = {
    filter: {
      operation_list: [{ field_name: "status", operator: "=", values: ["FAILED"] }],
    },
    sort: { field_name: "creation_timestamp_milli", is_ascending: true },
    limit: { nb_per_page: 20, page: 3 },
  };
  await ubik.faxes().list("RECEIVED", query);
  assert.deepEqual(JSON.parse(httpClient.requests[0].body), {
    org_id: ORG,
    direction: "RECEIVED",
    list_query: query,
  });
});

test("list: a direction other than SENT or RECEIVED rejects before any call, also with for await", async () => {
  const { ubik, httpClient } = client();
  for (const direction of [undefined, "", "sent", "BOTH"]) {
    await assert.rejects(ubik.faxes().list(direction), /direction must be SENT or RECEIVED/);
    await assert.rejects(async () => {
      for await (const fax of ubik.faxes().list(direction)) {
        assert.fail(`no fax expected, got ${fax.id}`);
      }
    }, /direction must be SENT or RECEIVED/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("list keeps the default order, newest first, when the query has only a filter or a limit", async () => {
  for (const query of [
    { filter: { operation_list: [{ field_name: "status", operator: "=", values: ["DONE"] }] } },
    { limit: { nb_per_page: 10, page: 2 } },
  ]) {
    const { ubik, httpClient } = client(jsonResponse(200, { data: [], total: 0 }));
    await ubik.faxes().list("SENT", query);
    assert.deepEqual(JSON.parse(httpClient.requests[0].body).list_query.sort, {
      field_name: "creation_timestamp_milli",
      is_ascending: false,
    });
  }
});

test("for await walks every page, then stops", async () => {
  const { ubik, httpClient } = client(
    jsonResponse(200, { data: [{ id: "a" }, { id: "b" }], total: 3 }),
    jsonResponse(200, { data: [{ id: "c" }], total: 3 }),
  );
  const ids = [];
  for await (const fax of ubik.faxes().list("SENT", { limit: { nb_per_page: 2, page: 1 } })) {
    ids.push(fax.id);
  }
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.deepEqual(
    httpClient.requests.map((r) => JSON.parse(r.body).list_query.limit.page),
    [1, 2],
  );
});

test("get sends GET /api/v1/fax/{id}?org_id= and returns the answer as is", async () => {
  const fax = { id: "f/1", sent_by_user: null, failure_reason: "LINE_NOISE" };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, fax));
  assert.deepEqual(await ubik.faxes().get("f/1"), fax);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/fax/f%2F1?org_id=org-1");
  assert.deepEqual(authClient.calls, [READ]);
});

test("get: a 404 is a NotFoundError", async () => {
  const { ubik } = client(response(404, "fax not found"));
  const error = await ubik
    .faxes()
    .get("f1")
    .catch((e) => e);
  assert.ok(error instanceof NotFoundError);
  assert.equal(error.statusCode, 404);
});

test("getPdfLink sends GET /api/v1/fax/{id}/dl?org_id= with the fax scope only", async () => {
  const link = { download_url: "https://storage.test/f.pdf?sig=1" };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, link));
  assert.deepEqual(await ubik.faxes().getPdfLink("f 1"), link);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/fax/f%201/dl?org_id=org-1");
  assert.deepEqual(authClient.calls, [LINK]);
});

test("getPdfLink: a 409 (the sent fax's PDF was deleted) is a UBIKError with the API's message", async () => {
  const { ubik } = client(response(409, "the fax's PDF was deleted"));
  const error = await ubik
    .faxes()
    .getPdfLink("f1")
    .catch((e) => e);
  assert.ok(error instanceof UBIKError);
  assert.equal(error.statusCode, 409);
  assert.match(error.message, /the fax's PDF was deleted/);
});

test("getPdfLink: an answer without a download_url is an error, not an empty link", async () => {
  for (const answer of [{}, { download_url: "" }, { download_url: 1 }]) {
    const { ubik } = client(jsonResponse(200, answer));
    await assert.rejects(ubik.faxes().getPdfLink("f1"), /The answer has no download_url/);
  }
});

test("downloadPdf gets a new link, then the file without the token", async () => {
  const { ubik, httpClient } = client(
    jsonResponse(200, { download_url: "https://storage.test/f.pdf?sig=1" }),
    response(200, "%PDF-1.4 bytes"),
  );
  assert.equal(await readAll(await ubik.faxes().downloadPdf("f1")), "%PDF-1.4 bytes");
  const [, file] = httpClient.requests;
  assert.equal(file.url, "https://storage.test/f.pdf?sig=1");
  assert.equal(file.headers.Authorization, undefined);
  assert.equal(file.headers["UBIK-Req-Id"], undefined);
});

test("downloadPdf asks for a new link on every call", async () => {
  const { ubik, httpClient } = client(
    jsonResponse(200, { download_url: "https://storage.test/1.pdf" }),
    response(200, "one"),
    jsonResponse(200, { download_url: "https://storage.test/2.pdf" }),
    response(200, "two"),
  );
  assert.equal(await readAll(await ubik.faxes().downloadPdf("f1")), "one");
  assert.equal(await readAll(await ubik.faxes().downloadPdf("f1")), "two");
  assert.deepEqual(
    httpClient.requests.map((r) => r.url),
    [
      "https://api.test/api/v1/fax/f1/dl?org_id=org-1",
      "https://storage.test/1.pdf",
      "https://api.test/api/v1/fax/f1/dl?org_id=org-1",
      "https://storage.test/2.pdf",
    ],
  );
});

test("the module has no way to send a fax", () => {
  const { ubik } = client();
  const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(ubik.faxes())).sort();
  assert.deepEqual(methods, ["constructor", "downloadPdf", "get", "getPdfLink", "list"]);
});
