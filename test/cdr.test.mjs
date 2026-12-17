// ubik.cdrs() and ubik.recordings(): routes, scopes, list defaults, 409s, downloads.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NotFoundError,
  PermissionDeniedError,
  RecordingNotReadyError,
  RecordingUnavailableError,
  UBIK,
  UBIKError,
} from "@ubik-io/ubik";
import { FakeAuthClient, FakeHttpClient, jsonResponse, response } from "./helpers.mjs";

const ORG = "org-1";
const SCOPES = [`login:${ORG}:rw`, `cdr:${ORG}:r`];

function client(...handlers) {
  const httpClient = new FakeHttpClient(...handlers);
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient, host: "https://api.test" });
  return { ubik, httpClient, authClient };
}

function bodyOf(request) {
  return JSON.parse(request.body);
}

async function readAll(stream) {
  return new TextDecoder().decode(await new Response(stream).arrayBuffer());
}

test("get sends GET /api/v1/cdr/{id}?org_id= with the CDR scopes and returns the answer as is", async () => {
  const cdr = { id: "cdr/1", direction: "SOMETHING_NEW", timeline: [] };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, cdr));
  assert.deepEqual(await ubik.cdrs().get("cdr/1"), cdr);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/cdr/cdr%2F1?org_id=org-1");
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("get: 404 is a NotFoundError; an empty id is refused before any call", async () => {
  const { ubik, httpClient } = client(response(404, "cdr not found"));
  await assert.rejects(ubik.cdrs().get("x"), NotFoundError);
  await assert.rejects(ubik.cdrs().get(""), /id is required/);
  assert.equal(httpClient.requests.length, 1);
});

test("list without arguments: newest first, 100 per page, org_id in the body, no resource_type", async () => {
  const { ubik, httpClient, authClient } = client(
    jsonResponse(200, { data: [{ id: "a" }], total: 1 }),
  );
  const page = await ubik.cdrs().list();
  assert.deepEqual(page.data, [{ id: "a" }]);
  assert.equal(page.total, 1);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/cdr/list");
  assert.deepEqual(bodyOf(request), {
    org_id: ORG,
    list_query: {
      filter: { operation_list: [] },
      sort: { field_name: "start_timestamp_milli", is_ascending: false },
      limit: { nb_per_page: 100, page: 1 },
    },
  });
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("list sends resource_type, the filter, the given sort and limit", async () => {
  const { ubik, httpClient } = client(jsonResponse(200, { data: [], total: 0 }));
  const filter = {
    operation_list: [{ field_name: "start_timestamp_milli", operator: ">=", values: ["1"] }],
  };
  const sort = { field_name: "start_timestamp_milli", is_ascending: true };
  await ubik.cdrs().list({
    resource_type: "EXTENSION",
    list_query: { filter, sort, limit: { nb_per_page: 10, page: 3 } },
  });
  assert.deepEqual(bodyOf(httpClient.requests[0]), {
    org_id: ORG,
    resource_type: "EXTENSION",
    list_query: { filter, sort, limit: { nb_per_page: 10, page: 3 } },
  });
});

test("list keeps newest first when only a filter is given", async () => {
  const { ubik, httpClient } = client(jsonResponse(200, { data: [], total: 0 }));
  await ubik.cdrs().list({ list_query: { filter: { operation_list: [] } } });
  assert.deepEqual(bodyOf(httpClient.requests[0]).list_query.sort, {
    field_name: "start_timestamp_milli",
    is_ascending: false,
  });
});

test("for await walks every page with the same body, page after page", async () => {
  const { ubik, httpClient } = client(
    jsonResponse(200, { data: [{ id: "a" }, { id: "b" }], total: 3 }),
    jsonResponse(200, { data: [{ id: "c" }], total: 3 }),
  );
  const ids = [];
  for await (const cdr of ubik
    .cdrs()
    .list({ resource_type: "PHONE", list_query: { limit: { nb_per_page: 2, page: 1 } } })) {
    ids.push(cdr.id);
  }
  assert.deepEqual(ids, ["a", "b", "c"]);
  const [first, second] = httpClient.requests.map(bodyOf);
  assert.equal(first.list_query.limit.page, 1);
  assert.equal(second.list_query.limit.page, 2);
  assert.equal(second.resource_type, "PHONE");
  assert.deepEqual(second.list_query.sort, first.list_query.sort);
});

test("list: a null data is an empty page", async () => {
  const { ubik } = client(jsonResponse(200, { data: null, total: 0 }));
  const page = await ubik.cdrs().list();
  assert.deepEqual(page.data, []);
  assert.equal(page.hasNextPage(), false);
});

for (const kind of ["mixdown", "channel"]) {
  const getLink = kind === "mixdown" ? "getMixdownFileLink" : "getChannelFileLink";
  const download = kind === "mixdown" ? "downloadMixdownFile" : "downloadChannelFile";

  test(`${getLink} sends GET /api/v1/cdr/{id}/recording/dl/${kind}/{file_id}?org_id=`, async () => {
    const link = { download_url: "https://storage.test/f?sig=1" };
    const { ubik, httpClient, authClient } = client(jsonResponse(200, link));
    assert.deepEqual(await ubik.recordings()[getLink]("c 1", "f/1"), link);
    const [request] = httpClient.requests;
    assert.equal(request.method, "GET");
    assert.equal(
      request.url,
      `https://api.test/api/v1/cdr/c%201/recording/dl/${kind}/f%2F1?org_id=org-1`,
    );
    assert.deepEqual(authClient.calls, [SCOPES]);
  });

  test(`${download} gets a new link, then the file without the token`, async () => {
    const { ubik, httpClient } = client(
      jsonResponse(200, { download_url: "https://storage.test/f?sig=1" }),
      response(200, "audio bytes"),
    );
    const stream = await ubik.recordings()[download]("c1", "f1");
    assert.equal(await readAll(stream), "audio bytes");
    const [, file] = httpClient.requests;
    assert.equal(file.url, "https://storage.test/f?sig=1");
    assert.equal(file.headers.Authorization, undefined);
    assert.equal(file.headers["UBIK-Req-Id"], undefined);
  });
}

for (const state of ["IN_PROGRESS", "RECORDING_COMPLETE"]) {
  test(`409 "recording is ${state}" is a RecordingNotReadyError`, async () => {
    const { ubik, httpClient } = client(response(409, `recording is ${state}\n`));
    const error = await ubik
      .recordings()
      .getMixdownFileLink("c1", "f1")
      .catch((e) => e);
    assert.ok(error instanceof RecordingNotReadyError);
    assert.ok(error instanceof UBIKError);
    assert.equal(error.statusCode, 409);
    assert.equal(error.state, state);
    assert.equal(error.requestId, httpClient.requests[0].headers["UBIK-Req-Id"]);
  });
}

for (const state of ["FAILED_TOO_MANY_RETRIES", "EXPIRED"]) {
  test(`409 "recording is ${state}" is a RecordingUnavailableError`, async () => {
    const { ubik } = client(response(409, `recording is ${state}`));
    const error = await ubik
      .recordings()
      .getChannelFileLink("c1", "f1")
      .catch((e) => e);
    assert.ok(error instanceof RecordingUnavailableError);
    assert.equal(error.statusCode, 409);
    assert.equal(error.state, state);
  });
}

test("any other 409 stays a plain UBIKError", async () => {
  for (const body of ["recording is SOMETHING_NEW", "conflict"]) {
    const { ubik } = client(response(409, body));
    const error = await ubik
      .recordings()
      .getMixdownFileLink("c1", "f1")
      .catch((e) => e);
    assert.equal(error.constructor, UBIKError);
    assert.equal(error.statusCode, 409);
  }
});

test("a download whose link answer has no download_url fails before any file request", async () => {
  const { ubik, httpClient } = client(jsonResponse(200, { download_url: "" }));
  await assert.rejects(ubik.recordings().downloadMixdownFile("c1", "f1"), /no download_url/);
  assert.equal(httpClient.requests.length, 1);
});

test("a 409 on a download is the same error, and no file is requested", async () => {
  const { ubik, httpClient } = client(response(409, "recording is IN_PROGRESS"));
  await assert.rejects(ubik.recordings().downloadChannelFile("c1", "f1"), RecordingNotReadyError);
  assert.equal(httpClient.requests.length, 1);
});

test("empty ids are refused before any call", async () => {
  const { ubik, httpClient } = client();
  await assert.rejects(ubik.recordings().getMixdownFileLink("", "f1"), /cdrId is required/);
  await assert.rejects(ubik.recordings().getChannelFileLink("c1", ""), /fileId is required/);
  assert.equal(httpClient.requests.length, 0);
});

test('"." and ".." ids are refused before any call: they would change the path', async () => {
  const { ubik, httpClient } = client();
  for (const id of [".", ".."]) {
    await assert.rejects(ubik.cdrs().get(id), /id can't be/);
    await assert.rejects(ubik.recordings().getMixdownFileLink(id, "f1"), /cdrId can't be/);
    await assert.rejects(ubik.recordings().getChannelFileLink("c1", id), /fileId can't be/);
  }
  assert.equal(httpClient.requests.length, 0);
  // A dot inside an id is sent, encoded as a normal character.
  const ok = client(jsonResponse(200, { id: "a.b" }));
  await ok.ubik.cdrs().get("a.b");
  assert.equal(ok.httpClient.requests[0].url, "https://api.test/api/v1/cdr/a.b?org_id=org-1");
});

test("getQuality sends GET /api/v1/cdr/{id}/quality?org_id= with the CDR scopes; EXPIRED and NONE come back as states", async () => {
  for (const state of ["AVAILABLE", "EXPIRED", "NONE", "SOMETHING_NEW"]) {
    const quality = { state, expires_at_milli: 0, legs: [] };
    const { ubik, httpClient, authClient } = client(jsonResponse(200, quality));
    assert.deepEqual(await ubik.cdrs().getQuality("cdr/1"), quality);
    const [request] = httpClient.requests;
    assert.equal(request.method, "GET");
    assert.equal(request.url, "https://api.test/api/v1/cdr/cdr%2F1/quality?org_id=org-1");
    assert.equal(request.body, null);
    assert.deepEqual(authClient.calls, [SCOPES]);
  }
});

test("getQualityPage without a request sends only org_id: the API's defaults apply", async () => {
  const page = { leg_id: "leg/1", page: 0, page_count: 1, buckets: [] };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, page));
  assert.deepEqual(await ubik.cdrs().getQualityPage("cdr/1", "leg/1"), page);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/cdr/cdr%2F1/quality/leg%2F1?org_id=org-1");
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("getQualityPage sends page and bucket_milli when given, 0 included", async () => {
  const cases = [
    [{ page: 2, bucket_milli: 1000 }, "org_id=org-1&page=2&bucket_milli=1000"],
    [{ page: 0 }, "org_id=org-1&page=0"],
    [{ bucket_milli: 100 }, "org_id=org-1&bucket_milli=100"],
    [{ page: undefined, bucket_milli: undefined }, "org_id=org-1"],
  ];
  for (const [request, query] of cases) {
    const { ubik, httpClient } = client(jsonResponse(200, {}));
    await ubik.cdrs().getQualityPage("c1", "l1", request);
    assert.equal(httpClient.requests[0].url, `https://api.test/api/v1/cdr/c1/quality/l1?${query}`);
  }
});

test("recordings().get sends GET /api/v1/cdr/{id}/recording/{recording_session_id}?org_id=", async () => {
  const recording = { recording_session_id: "r/1", state: "PROCESSED", channel_list: [] };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, recording));
  assert.deepEqual(await ubik.recordings().get("c 1", "r/1"), recording);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/cdr/c%201/recording/r%2F1?org_id=org-1");
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("the quality and recording routes: 404 is a NotFoundError, 403 a PermissionDeniedError, 400 and 502 a UBIKError", async () => {
  const routes = [
    (ubik) => ubik.cdrs().getQuality("c1"),
    (ubik) => ubik.cdrs().getQualityPage("c1", "l1", { page: 9 }),
    (ubik) => ubik.recordings().get("c1", "r1"),
  ];
  for (const call of routes) {
    for (const [status, body, type] of [
      [404, "cdr not found", NotFoundError],
      [403, "", PermissionDeniedError],
      [400, "invalid bucket_milli", UBIKError],
      [502, "", UBIKError],
    ]) {
      const { ubik } = client(response(status, body));
      const error = await call(ubik).catch((e) => e);
      assert.ok(error instanceof type, `${status}: ${error}`);
      assert.equal(error.statusCode, status);
    }
  }
});

test("the quality and recording routes refuse empty, '.' and '..' ids before any call", async () => {
  const { ubik, httpClient } = client();
  for (const bad of ["", ".", ".."]) {
    await assert.rejects(ubik.cdrs().getQuality(bad), /id (is required|can't be)/);
    await assert.rejects(ubik.cdrs().getQualityPage(bad, "l1"), /^Error: id /);
    await assert.rejects(ubik.cdrs().getQualityPage("c1", bad), /legId (is required|can't be)/);
    await assert.rejects(ubik.recordings().get(bad, "r1"), /cdrId (is required|can't be)/);
    await assert.rejects(
      ubik.recordings().get("c1", bad),
      /recordingSessionId (is required|can't be)/,
    );
  }
  assert.equal(httpClient.requests.length, 0);
});

// The totals: the period filters every request needs, and a resource filter.
const PERIOD = [
  { field_name: "start_timestamp_milli", operator: ">=", values: ["1790827200000"] },
  { field_name: "start_timestamp_milli", operator: "<", values: ["1790913600000"] },
];
const resourceFilter = (id) => ({ field_name: "resource_id", operator: "=", values: [id] });

test("getTotals for the organization: POST /api/v1/cdr/totals, org_id and list_query only, login and cdr:r", async () => {
  const totals = { wait_band_list_milli: [0], callback_delay_band_list_milli: [0], total_list: [] };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, totals));
  const list_query = { filter: { operation_list: PERIOD } };
  assert.deepEqual(await ubik.cdrs().getTotals({ list_query }), totals);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/cdr/totals");
  assert.deepEqual(bodyOf(request), { org_id: ORG, list_query });
  assert.deepEqual(authClient.calls, [[`login:${ORG}:rw`, `cdr:${ORG}:r`]]);
});

test("getTotals for one resource: resource_type and its resource_id filter are sent as given", async () => {
  for (const resource_type of ["PHONE_NUMBER", "EXTENSION", "USER"]) {
    const { ubik, httpClient, authClient } = client(
      jsonResponse(200, {
        wait_band_list_milli: [],
        callback_delay_band_list_milli: [],
        total_list: [],
      }),
    );
    const list_query = { filter: { operation_list: [...PERIOD, resourceFilter("r-1")] } };
    await ubik.cdrs().getTotals({ resource_type, list_query });
    assert.deepEqual(bodyOf(httpClient.requests[0]), { org_id: ORG, resource_type, list_query });
    assert.deepEqual(authClient.calls, [[`login:${ORG}:rw`, `cdr:${ORG}:r`]]);
  }
});

test("getOutboundTotals: POST /api/v1/cdr/outbound/totals with the login and cdr:r scopes, no flatten header", async () => {
  const answer = {
    billable_band_list_milli: [0],
    total_list: [],
    user_total_list: [],
    phone_total_list: [],
  };
  const shapes = [
    { list_query: { filter: { operation_list: PERIOD } } },
    {
      resource_type: "USER",
      list_query: { filter: { operation_list: [...PERIOD, resourceFilter("u-1")] } },
    },
    {
      resource_type: "PHONE",
      list_query: { filter: { operation_list: [...PERIOD, resourceFilter("p-1")] } },
    },
  ];
  for (const shape of shapes) {
    const { ubik, httpClient, authClient } = client(jsonResponse(200, answer));
    assert.deepEqual(await ubik.cdrs().getOutboundTotals(shape), answer);
    const [request] = httpClient.requests;
    assert.equal(request.method, "POST");
    assert.equal(request.url, "https://api.test/api/v1/cdr/outbound/totals");
    assert.deepEqual(bodyOf(request), { org_id: ORG, ...shape });
    assert.deepEqual(authClient.calls, [SCOPES]);
    assert.deepEqual(
      Object.keys(request.headers).filter((name) => name.toLowerCase() === "x-flatten-response"),
      [],
    );
  }
});

test("the totals answers are read as JSON when the API sends them as text/plain", async () => {
  const totals = {
    wait_band_list_milli: [0, 5000],
    callback_delay_band_list_milli: [0],
    total_list: [],
  };
  const outbound = {
    billable_band_list_milli: [0],
    total_list: [],
    user_total_list: [],
    phone_total_list: [],
  };
  const plain = (value) =>
    response(200, JSON.stringify(value), { "content-type": "text/plain; charset=utf-8" });
  const { ubik } = client(plain(totals), plain(outbound));
  const list_query = { filter: { operation_list: PERIOD } };
  assert.deepEqual(await ubik.cdrs().getTotals({ list_query }), totals);
  assert.deepEqual(await ubik.cdrs().getOutboundTotals({ list_query }), outbound);
});

test("the totals: a 400 is a UBIKError with the API's message, a 403 a PermissionDeniedError", async () => {
  const list_query = { filter: { operation_list: PERIOD.slice(0, 1) } };
  for (const call of [
    (ubik) => ubik.cdrs().getTotals({ list_query }),
    (ubik) => ubik.cdrs().getOutboundTotals({ list_query }),
  ]) {
    const { ubik } = client(response(400, "the start_timestamp_milli < filter is missing"));
    const error = await call(ubik).catch((e) => e);
    assert.ok(error instanceof UBIKError);
    assert.equal(error.statusCode, 400);
    assert.equal(error.message, "the start_timestamp_milli < filter is missing");
    const denied = client(response(403, ""));
    await assert.rejects(call(denied.ubik), PermissionDeniedError);
  }
});
