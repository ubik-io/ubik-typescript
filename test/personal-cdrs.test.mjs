// ubik.personalCdrs(): routes, scopes, list defaults and paging, updateAll's
// empty answer, errors (a token that isn't a person's own), and the subscribe
// websocket.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ApiKeyCredentials,
  NotFoundError,
  PermissionDeniedError,
  PersonalCdrs,
  UBIK,
  UBIKError,
} from "@ubik-io/ubik";
import { reconnectWith } from "./fake-ubik.mjs";
import { FakeAuthClient, FakeHttpClient, jsonResponse, newKeyFile, response } from "./helpers.mjs";
import { startServer } from "./websocket-server.mjs";

const ORG = "org-1";
const SCOPES = [`login:${ORG}:rw`];

function client(...handlers) {
  const httpClient = new FakeHttpClient(...handlers);
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient, host: "https://api.test" });
  return { ubik, httpClient, authClient };
}

/** The service's answers: JSON, sent with the header Content-Type: text/plain. */
function bare(status, value) {
  return response(status, JSON.stringify(value), { "Content-Type": "text/plain" });
}

const DEFAULT_LIST_QUERY = {
  filter: { operation_list: [] },
  sort: { field_name: "start_timestamp_milli", is_ascending: false },
  limit: { nb_per_page: 100, page: 1 },
};

const cdr = (id, missed_call_state = "") => ({ id, org_id: ORG, missed_call_state });
const NEW = {
  filter: { operation_list: [{ field_name: "missed_call_state", operator: "=", values: ["NEW"] }] },
};
const OPENED = { missed_call_state: { value: "OPENED" } };

test("ubik.personalCdrs() gives a PersonalCdrs", () => {
  const { ubik } = client();
  assert.ok(ubik.personalCdrs() instanceof PersonalCdrs);
});

test("list without argument: POST /api/v1/cdr/me/list, all your calls (USER), newest first, login rw; JSON sent as text/plain is read", async () => {
  const { ubik, httpClient, authClient } = client(bare(200, { data: [cdr("c1")], total: 1 }));
  const page = await ubik.personalCdrs().list();
  assert.deepEqual(page.data, [cdr("c1")]);
  assert.equal(page.total, 1);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/cdr/me/list");
  assert.deepEqual(JSON.parse(request.body), {
    org_id: ORG,
    resource_type: "USER",
    list_query: DEFAULT_LIST_QUERY,
  });
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("list: the missed calls left to open are the total of a missed_call_state = NEW filter; none is 0", async () => {
  const { ubik, httpClient } = client(
    bare(200, { data: [cdr("c1", "NEW")], total: 7 }),
    bare(200, { data: [], total: 0 }),
  );
  const cdrs = ubik.personalCdrs();
  const request = {
    resource_type: "USER",
    list_query: { ...NEW, limit: { nb_per_page: 1, page: 1 } },
  };
  assert.equal((await cdrs.list(request)).total, 7);
  const none = await cdrs.list(request);
  assert.equal(none.total, 0);
  assert.deepEqual(none.data, []);
  assert.equal(await none.getNextPage(), null);
  // Newest first even when list_query has no sort.
  assert.deepEqual(JSON.parse(httpClient.requests[0].body).list_query, {
    ...DEFAULT_LIST_QUERY,
    ...request.list_query,
  });
});

test("list: the calls of a conversation go without resource_type; the given sort is kept; for await walks every page", async () => {
  const { ubik, httpClient } = client(
    bare(200, { data: [cdr("c1"), cdr("c2")], total: 3 }),
    bare(200, { data: [cdr("c3")], total: 3 }),
  );
  const list_query = {
    filter: {
      operation_list: [{ field_name: "call_conversation_id", operator: "=", values: ["conv-1"] }],
    },
    sort: { field_name: "start_timestamp_milli", is_ascending: true },
    limit: { nb_per_page: 2, page: 1 },
  };
  const ids = [];
  for await (const item of ubik.personalCdrs().list({ list_query })) {
    ids.push(item.id);
  }
  assert.deepEqual(ids, ["c1", "c2", "c3"]);
  const [one, two] = httpClient.requests.map((r) => JSON.parse(r.body));
  assert.deepEqual(one, { org_id: ORG, list_query });
  assert.deepEqual(two, {
    org_id: ORG,
    list_query: { ...list_query, limit: { nb_per_page: 2, page: 2 } },
  });
});

test("get sends GET /api/v1/cdr/me/{id}?org_id=, the id URL-encoded, with login rw", async () => {
  const { ubik, httpClient, authClient } = client(bare(200, cdr("c1", "NEW")));
  assert.deepEqual(await ubik.personalCdrs().get("c/1"), cdr("c1", "NEW"));
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, `https://api.test/api/v1/cdr/me/c%2F1?org_id=${ORG}`);
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("getRecording sends GET /api/v1/cdr/me/{id}/recording/{recording_session_id}?org_id= with login rw", async () => {
  const answer = {
    recording_session_id: "r1",
    state: "PROCESSED",
    download_url: "https://dl.test/1",
  };
  const { ubik, httpClient, authClient } = client(bare(200, answer));
  assert.deepEqual(await ubik.personalCdrs().getRecording("c/1", "r/1"), answer);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, `https://api.test/api/v1/cdr/me/c%2F1/recording/r%2F1?org_id=${ORG}`);
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("update sends PATCH /api/v1/cdr/me/{id} with { org_id, update } and login rw; the CDR comes back", async () => {
  const { ubik, httpClient, authClient } = client(bare(200, cdr("c1", "OPENED")));
  assert.deepEqual(await ubik.personalCdrs().update("c/1", OPENED), cdr("c1", "OPENED"));
  const [request] = httpClient.requests;
  assert.equal(request.method, "PATCH");
  assert.equal(request.url, "https://api.test/api/v1/cdr/me/c%2F1");
  assert.deepEqual(JSON.parse(request.body), { org_id: ORG, update: OPENED });
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("updateAll sends PATCH /api/v1/cdr/me with the time and the update; its empty 200 gives nothing", async () => {
  const { ubik, httpClient, authClient } = client(response(200, ""));
  const request = { to_created_timestamp_milli: 1794268800000, update: OPENED };
  assert.equal(await ubik.personalCdrs().updateAll(request), undefined);
  const [sent] = httpClient.requests;
  assert.equal(sent.method, "PATCH");
  assert.equal(sent.url, "https://api.test/api/v1/cdr/me");
  assert.deepEqual(JSON.parse(sent.body), { org_id: ORG, ...request });
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("get, getRecording, update: an empty, . or .. id is refused before any call", async () => {
  const { ubik, httpClient } = client();
  const cdrs = ubik.personalCdrs();
  for (const id of ["", ".", ".."]) {
    await assert.rejects(cdrs.get(id), /id/);
    // An empty id would reach PATCH /api/v1/cdr/me, the route of every call.
    await assert.rejects(cdrs.update(id, OPENED), /id/);
    await assert.rejects(cdrs.getRecording(id, "r1"), /cdrId/);
    await assert.rejects(cdrs.getRecording("c1", id), /recordingSessionId/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("errors: 404 is a NotFoundError, 403 a PermissionDeniedError, 400 a UBIKError, each with the API's text", async () => {
  const period = "the period is longer than 93 days";
  const { ubik } = client(
    response(404, "cdr not found"),
    response(404, "no user found for this account in this org"),
    response(403, "You cannot open missed calls while impersonating"),
    response(400, period),
  );
  const cdrs = ubik.personalCdrs();
  await assert.rejects(cdrs.get("c1"), NotFoundError);
  await assert.rejects(cdrs.list(), NotFoundError);
  await assert.rejects(
    cdrs.updateAll({ to_created_timestamp_milli: 1, update: OPENED }),
    PermissionDeniedError,
  );
  await assert.rejects(
    cdrs.list({ resource_type: "USER" }),
    (e) => e instanceof UBIKError && e.statusCode === 400 && e.message === period,
  );
});

test("an API-key client gets the 403 as a PermissionDeniedError; its token was asked with login rw", async () => {
  const credentials = ApiKeyCredentials.fromJSON(newKeyFile().file);
  const forbidden = "A service account cannot use personal CDRs";
  const httpClient = new FakeHttpClient(
    jsonResponse(200, { access_token: "key-token", token_type: "Bearer", expires_in: 900 }),
    response(403, forbidden),
    response(403, forbidden),
  );
  const ubik = new UBIK({ orgId: ORG, credentials, httpClient, host: "https://api.test" });
  const check = (e) =>
    e instanceof PermissionDeniedError && e.statusCode === 403 && e.message === forbidden;
  await assert.rejects(ubik.personalCdrs().get("c1"), check);
  await assert.rejects(ubik.personalCdrs().list(), check);
  const [tokenRequest, first] = httpClient.requests;
  assert.equal(new URLSearchParams(tokenRequest.body).get("scope"), SCOPES.join(" "));
  assert.equal(first.headers.Authorization, "Bearer key-token");
});

// The subscribe websocket.

async function subscribeServer({
  open = () => "open",
  ask = () => [400, "Bad Request\n"],
  script,
}) {
  const server = await startServer({
    onRequest: (request) => {
      const [status, body] = ask(request);
      return { status, body };
    },
    onUpgrade: (request) => open(request),
    onSocket: (socket) => script?.(socket),
  });
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, host: server.host });
  return { server, ubik, authClient };
}

const notice = (action, id) => ({ resource_type: "CDR", action, org_id: ORG, id });

test("subscribe: opens /api/v1/cdr/me/subscribe?org_id= with login rw, the token in the header; each DATA notice comes to onUpdate, one with an empty id too; PING is answered", async (t) => {
  let serverSocket;
  const { server, ubik, authClient } = await subscribeServer({
    script: (socket) => {
      serverSocket = socket;
      socket.sendMessage("DATA", notice("ADD", "c1"));
      socket.sendMessage("PING", { id: "p1" });
      socket.sendMessage("DATA", notice("UPDATE", ""));
    },
  });
  t.after(() => server.close());
  const received = [];
  let wake;
  const subscription = await ubik.personalCdrs().subscribe({
    onUpdate: (item) => {
      received.push(item);
      wake?.();
    },
  });
  while (received.length < 2) {
    await new Promise((resolve) => {
      wake = resolve;
    });
  }
  assert.deepEqual(received, [notice("ADD", "c1"), notice("UPDATE", "")]);
  const [pong] = await serverSocket.waitForMessages(1);
  assert.deepEqual(JSON.parse(pong), {
    type: "PONG",
    data_base64: Buffer.from(JSON.stringify({ id: "p1" })).toString("base64"),
  });
  subscription.close();
  await serverSocket.waitForClose();
  const [opening] = server.requests;
  assert.equal(opening.kind, "websocket");
  assert.equal(opening.url, `/api/v1/cdr/me/subscribe?org_id=${ORG}`);
  assert.equal(opening.headers.authorization, "Bearer token-1");
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("subscribe: a 403 (an API key) is a PermissionDeniedError, never retried", async (t) => {
  reconnectWith(t);
  const { server, ubik } = await subscribeServer({
    open: () => 403,
    ask: () => [403, "A service account cannot use personal CDRs"],
  });
  t.after(() => server.close());
  await assert.rejects(
    ubik.personalCdrs().subscribe({ onUpdate() {} }),
    (e) =>
      e instanceof PermissionDeniedError &&
      e.message === "A service account cannot use personal CDRs",
  );
  assert.equal(server.requests.filter((r) => r.kind === "websocket").length, 1);
});

test("subscribe: a dropped connection calls onReconnect once it is open again; one refused for good calls onError", async (t) => {
  reconnectWith(t);
  const opens = ["open", "open", 403];
  const sockets = [];
  const { server, ubik } = await subscribeServer({
    open: () => opens.shift(),
    ask: () => [403, "A service account cannot use personal CDRs"],
    script: (socket) => sockets.push(socket),
  });
  t.after(() => server.close());
  let reconnected;
  const reconnection = new Promise((resolve) => {
    reconnected = resolve;
  });
  let failed;
  const failure = new Promise((resolve) => {
    failed = resolve;
  });
  await ubik.personalCdrs().subscribe({
    onUpdate() {},
    onReconnect: reconnected,
    onError: failed,
  });
  sockets[0].close();
  await reconnection;
  sockets[1].close();
  assert.ok((await failure) instanceof PermissionDeniedError);
});

test("subscribe: the signal closes the websocket when it aborts", async (t) => {
  const sockets = [];
  const { server, ubik } = await subscribeServer({ script: (socket) => sockets.push(socket) });
  t.after(() => server.close());
  const controller = new AbortController();
  await ubik.personalCdrs().subscribe({ onUpdate() {}, signal: controller.signal });
  controller.abort();
  await sockets[0].waitForClose();
  assert.equal(server.requests.filter((r) => r.kind === "websocket").length, 1);
});
