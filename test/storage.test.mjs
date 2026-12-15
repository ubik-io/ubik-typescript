// ubik.storage() and ubik.audio()'s one-to-one calls: routes, scopes, list
// defaults and paging, the upload body, errors, and the subscribe websockets.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ConnectionError, FileStorage, NotFoundError, UBIK, UBIKError } from "@ubik-io/ubik";
import { reconnectWith } from "./fake-ubik.mjs";
import { FakeAuthClient, FakeHttpClient, jsonResponse, response } from "./helpers.mjs";
import { startServer } from "./websocket-server.mjs";

const ORG = "org-1";
const SCOPES = [`login:${ORG}:rw`];

function client(...handlers) {
  const httpClient = new FakeHttpClient(...handlers);
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient, host: "https://api.test" });
  return { ubik, httpClient, authClient };
}

function bodyOf(request) {
  return JSON.parse(request.body);
}

test("list without arguments: by id ascending, 100 per page, org_id in the body", async () => {
  const { ubik, httpClient, authClient } = client(
    jsonResponse(200, { data: [{ id: "a" }], total: 1 }),
  );
  const page = await ubik.storage().list();
  assert.deepEqual(page.data, [{ id: "a" }]);
  assert.equal(page.hasNextPage(), false);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/storage/file/list");
  assert.deepEqual(bodyOf(request), {
    org_id: ORG,
    list_query: {
      filter: { operation_list: [] },
      sort: { field_name: "", is_ascending: true },
      limit: { nb_per_page: 100, page: 1 },
    },
  });
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("list: for await walks every page with the same filter and sort", async () => {
  const { ubik, httpClient } = client(
    jsonResponse(200, { data: [{ id: "a" }, { id: "b" }], total: 3 }),
    jsonResponse(200, { data: [{ id: "c" }], total: 3 }),
  );
  const filter = { operation_list: [{ field_name: "id", operator: ">", values: ["a"] }] };
  const sort = { field_name: "id", is_ascending: false };
  const ids = [];
  for await (const file of ubik
    .storage()
    .list({ filter, sort, limit: { nb_per_page: 2, page: 1 } })) {
    ids.push(file.id);
  }
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.deepEqual(
    httpClient.requests.map((r) => bodyOf(r).list_query),
    [1, 2].map((page) => ({ filter, sort, limit: { nb_per_page: 2, page } })),
  );
});

test("add sends POST /api/v1/storage/file with org_id, always the client's; 201 returns the file", async () => {
  const added = { id: "f1", status: "WAITING_FOR_UPLOAD" };
  const { ubik, httpClient, authClient } = client(jsonResponse(201, added));
  assert.deepEqual(
    await ubik.storage().add({ filename: "a.wav", context: "AUDIO_FILE", org_id: "other" }),
    added,
  );
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/storage/file");
  assert.deepEqual(bodyOf(request), { filename: "a.wav", context: "AUDIO_FILE", org_id: ORG });
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("get sends GET /api/v1/storage/file/{id}?org_id=; remove DELETE, null gives undefined", async () => {
  const file = { id: "f/1", download_url: "https://storage.example/x" };
  const { ubik, httpClient, authClient } = client(
    jsonResponse(200, file),
    response(200, "null", { "content-type": "text/plain" }),
  );
  assert.deepEqual(await ubik.storage().get("f/1"), file);
  assert.equal(await ubik.storage().remove("f/1"), undefined);
  const [get, remove] = httpClient.requests;
  assert.equal(get.method, "GET");
  assert.equal(get.url, "https://api.test/api/v1/storage/file/f%2F1?org_id=org-1");
  assert.equal(remove.method, "DELETE");
  assert.equal(remove.url, "https://api.test/api/v1/storage/file/f%2F1?org_id=org-1");
  assert.equal(remove.body, null);
  assert.deepEqual(authClient.calls, [SCOPES, SCOPES]);
});

test("get, remove, upload, subscribe: an empty, . or .. id is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const id of ["", ".", ".."]) {
    await assert.rejects(ubik.storage().get(id), /id/);
    await assert.rejects(ubik.storage().remove(id), /id/);
    await assert.rejects(ubik.storage().upload(id, new Uint8Array(1)), /id/);
    await assert.rejects(ubik.storage().subscribe(id, { onUpdate() {} }), /id/);
    await assert.rejects(ubik.audio().subscribe(id, { onUpdate() {} }), /id/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("upload sends one multipart part named file, with the FileID and OrgID headers, and 10 minutes", async () => {
  const { ubik, httpClient, authClient } = client(response(200, ""));
  const content = new Uint8Array([0, 1, 2, 255, 13, 10, 45, 45]);
  assert.equal(await ubik.storage().upload("f1", content), undefined);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/storage/upload");
  assert.equal(request.headers.FileID, "f1");
  assert.equal(request.headers.OrgID, ORG);
  assert.match(request.headers.Authorization, /^Bearer token-1$/);
  assert.equal(request.timeoutMs, 10 * 60_000);
  const boundary = /^multipart\/form-data; boundary=(ubik-[0-9a-f-]{36})$/.exec(
    request.headers["Content-Type"],
  )[1];
  // Read back as a form, the way a server does.
  const form = await new Response(request.body, {
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
  }).formData();
  assert.deepEqual([...form.keys()], ["file"]);
  assert.deepEqual(new Uint8Array(await form.get("file").arrayBuffer()), content);
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("upload: content over the limit, envelope included, or not bytes, is refused before any call", async () => {
  const { ubik, httpClient } = client();
  assert.equal(FileStorage.UPLOAD_LIMIT_BYTES, 104_857_600);
  await assert.rejects(
    ubik.storage().upload("f1", new Uint8Array(FileStorage.UPLOAD_LIMIT_BYTES)),
    /the limit is 104857600/,
  );
  await assert.rejects(ubik.storage().upload("f1", "text"), /Uint8Array/);
  assert.equal(httpClient.requests.length, 0);
});

test("upload: 400, 413 and 503 are UBIKErrors with the API's message; 404 a NotFoundError", async () => {
  const { ubik } = client(
    response(400, "this file is either uploading or already uploaded"),
    response(413, "file too large: the upload limit is 104857600 bytes"),
    response(503, ""),
    response(404, ""),
  );
  const content = new Uint8Array(1);
  await assert.rejects(
    ubik.storage().upload("f1", content),
    (e) =>
      e.statusCode === 400 && e.message === "this file is either uploading or already uploaded",
  );
  await assert.rejects(ubik.storage().upload("f1", content), (e) => e.statusCode === 413);
  await assert.rejects(
    ubik.storage().upload("f1", content),
    (e) => e instanceof UBIKError && e.statusCode === 503,
  );
  await assert.rejects(ubik.storage().upload("f1", content), NotFoundError);
});

test("upload passes its signal to the HttpClient; an aborted one sends nothing", async () => {
  const { ubik, httpClient } = client(response(200, ""));
  const controller = new AbortController();
  await ubik.storage().upload("f1", new Uint8Array(1), { signal: controller.signal });
  assert.equal(httpClient.requests[0].signal, controller.signal);
  const reason = new Error("stop");
  await assert.rejects(
    ubik.storage().upload("f1", new Uint8Array(1), { signal: AbortSignal.abort(reason) }),
    (e) => e === reason,
  );
  assert.equal(httpClient.requests.length, 1);
});

test("calls without a signal send none: an HttpClient sees the request as before", async () => {
  const { ubik, httpClient } = client(jsonResponse(200, {}));
  await ubik.storage().get("f1");
  assert.equal("signal" in httpClient.requests[0], false);
});

test("audio add sends POST /api/v1/audio/file with { file_id, org_id }; 201 and 200 return the audio file", async () => {
  const converted = { id: "a1", status: "WAITING_FOR_UPLOAD" };
  const { ubik, httpClient, authClient } = client(
    jsonResponse(201, converted),
    jsonResponse(200, { ...converted, status: "DONE" }),
  );
  assert.deepEqual(await ubik.audio().add({ file_id: "f1" }), converted);
  assert.equal((await ubik.audio().add({ file_id: "f1" })).status, "DONE");
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/audio/file");
  assert.deepEqual(bodyOf(request), { file_id: "f1", org_id: ORG });
  assert.deepEqual(authClient.calls, [SCOPES, SCOPES]);
});

test("errors: 404 is a NotFoundError", async () => {
  const { ubik } = client(response(404, ""), response(404, ""), response(404, "File not found"));
  await assert.rejects(ubik.storage().get("f1"), NotFoundError);
  await assert.rejects(ubik.storage().remove("f1"), NotFoundError);
  await assert.rejects(ubik.audio().add({ file_id: "f1" }), NotFoundError);
});

/** A server whose subscribe routes open and play `script(socket)`. */
async function subscribeServer({ open = "open", ask = 400, script }) {
  const server = await startServer({
    onRequest: () => ({ status: ask, body: ask === 400 ? "Bad Request\n" : "" }),
    onUpgrade: () => open,
    onSocket: (socket) => script?.(socket),
  });
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, host: server.host });
  return { server, ubik, authClient };
}

/** Resolves once `count` updates came. */
function collector() {
  const updates = [];
  let wake;
  return {
    updates,
    onUpdate: (update) => {
      updates.push(update);
      wake?.();
    },
    async waitFor(count) {
      while (updates.length < count) {
        await new Promise((resolve) => {
          wake = resolve;
        });
      }
      return updates;
    },
  };
}

test("storage subscribe: each DATA message comes decoded to onUpdate; PING is answered; other messages are skipped", async (t) => {
  const update = (status) => ({ request_id: "r1", issuer_email: "", file: { id: "f1", status } });
  let serverSocket;
  const { server, ubik } = await subscribeServer({
    script: (socket) => {
      serverSocket = socket;
      socket.sendMessage("DATA", update("SCANNING"));
      socket.send("not json");
      socket.sendMessage("OTHER", {});
      socket.sendMessage("PING", { id: "p1" });
      socket.sendMessage("DATA", "not json either");
      socket.sendMessage("DATA", update("DONE"));
    },
  });
  t.after(() => server.close());
  const received = collector();
  const subscription = await ubik.storage().subscribe("f1", { onUpdate: received.onUpdate });
  assert.deepEqual(await received.waitFor(2), [update("SCANNING"), update("DONE")]);
  const [pong] = await serverSocket.waitForMessages(1);
  assert.deepEqual(JSON.parse(pong), {
    type: "PONG",
    data_base64: Buffer.from(JSON.stringify({ id: "p1" })).toString("base64"),
  });
  subscription.close();
  await serverSocket.waitForClose();
  const [opening] = server.requests;
  assert.equal(opening.kind, "websocket");
  assert.equal(opening.url, `/api/v1/storage/file/f1/subscribe?org_id=${ORG}`);
  assert.equal(opening.headers.authorization, "Bearer token-1");
});

test("audio subscribe gives the conversion's steps; close() closes the socket", async (t) => {
  let serverSocket;
  const { server, ubik } = await subscribeServer({
    script: (socket) => {
      serverSocket = socket;
      socket.sendMessage("DATA", { status: "NEW" });
    },
  });
  t.after(() => server.close());
  const received = collector();
  const subscription = await ubik.audio().subscribe("a1", { onUpdate: received.onUpdate });
  assert.deepEqual(
    (await received.waitFor(1)).map((u) => u.status),
    ["NEW"],
  );
  subscription.close();
  subscription.close();
  await serverSocket.waitForClose();
  assert.equal(server.requests[0].url, `/api/v1/audio/file/a1/subscribe?org_id=${ORG}`);
});

test("subscribe: onUpdate is required", async (t) => {
  const { server, ubik } = await subscribeServer({});
  t.after(() => server.close());
  await assert.rejects(ubik.storage().subscribe("f1"), /onUpdate is required/);
  await assert.rejects(ubik.audio().subscribe("a1", {}), /onUpdate is required/);
  assert.equal(server.requests.length, 0);
});

test("subscribe refused: 410 and 500 are UBIKErrors with that status, 404 a NotFoundError", async (t) => {
  for (const [status, check] of [
    [410, (e) => e instanceof UBIKError && e.statusCode === 410],
    [500, (e) => e instanceof UBIKError && e.statusCode === 500],
    [404, NotFoundError],
  ]) {
    const { server, ubik } = await subscribeServer({ open: status, ask: status });
    t.after(() => server.close());
    await assert.rejects(ubik.storage().subscribe("f1", { onUpdate() {} }), check);
    await assert.rejects(ubik.audio().subscribe("a1", { onUpdate() {} }), check);
  }
});

test("subscribe: a first opening that fails while the route would open (400 to the plain GET) is tried 3 times", async (t) => {
  reconnectWith(t);
  const { server, ubik } = await subscribeServer({ open: 502, ask: 400 });
  t.after(() => server.close());
  await assert.rejects(ubik.storage().subscribe("f1", { onUpdate() {} }), ConnectionError);
  assert.equal(server.requests.filter((r) => r.kind === "websocket").length, 3);
});

test("subscribe: its signal closes the subscription; a signal already aborted opens nothing", async (t) => {
  let serverSocket;
  const { server, ubik } = await subscribeServer({
    script: (socket) => {
      serverSocket = socket;
    },
  });
  t.after(() => server.close());
  const controller = new AbortController();
  let errors = 0;
  await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onError: () => errors++,
    signal: controller.signal,
  });
  controller.abort(new Error("stop"));
  await serverSocket.waitForClose();
  assert.equal(errors, 0);
  const reason = new Error("already");
  await assert.rejects(
    ubik.storage().subscribe("f1", { onUpdate() {}, signal: AbortSignal.abort(reason) }),
    (e) => e === reason,
  );
  assert.equal(server.requests.filter((r) => r.kind === "websocket").length, 1);
});
