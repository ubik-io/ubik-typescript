// ubik.callConversations(): routes and bodies, the scopes asked with an API
// key and with the app's own authClient, paging by cursor, errors, and the
// subscribe websocket.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ApiKeyCredentials,
  CallConversations,
  NotFoundError,
  PermissionDeniedError,
  UBIK,
  UBIKError,
} from "@ubik-io/ubik";
import { reconnectWith } from "./fake-ubik.mjs";
import { FakeAuthClient, FakeHttpClient, jsonResponse, newKeyFile, response } from "./helpers.mjs";
import { startServer } from "./websocket-server.mjs";

const ORG = "org-1";
const LOGIN = `login:${ORG}:rw`;
const CDR = `cdr:${ORG}:r`;
const BASE = "https://api.test/api/v1/call-conversation/c1";

function client(...handlers) {
  const httpClient = new FakeHttpClient(...handlers);
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient, host: "https://api.test" });
  return { conversations: ubik.callConversations(), ubik, httpClient, authClient };
}

/** A client signed in with an API key: its first request gets the token. */
function keyClient(...handlers) {
  const httpClient = new FakeHttpClient(
    jsonResponse(200, { access_token: "key-token", token_type: "Bearer", expires_in: 900 }),
    ...handlers,
  );
  const credentials = ApiKeyCredentials.fromJSON(newKeyFile().file);
  const ubik = new UBIK({ orgId: ORG, credentials, httpClient, host: "https://api.test" });
  const tokenScope = () => new URLSearchParams(httpClient.requests[0].body).get("scope");
  return { conversations: ubik.callConversations(), httpClient, tokenScope };
}

/** The service's answers: JSON, sent with the header Content-Type: text/plain. */
function bare(status, value) {
  return response(status, JSON.stringify(value), { "Content-Type": "text/plain" });
}

const page = (ids, next_cursor) => ({
  messages: ids.map((id) => ({ id })),
  next_cursor,
  read_status_list: [],
});

test("ubik.callConversations() gives a CallConversations", () => {
  assert.ok(client().conversations instanceof CallConversations);
});

// The reads work for a person without the call history right only if it isn't
// asked (it would refuse their whole token), and for an API key only if it is.
const reads = [
  ["get", (c) => c.get("c1"), { id: "c1" }],
  ["listMessages", (c) => c.listMessages("c1"), page([], "")],
];
for (const [name, call, answer] of reads) {
  test(`${name}: the app's authClient is asked for login alone`, async () => {
    const { conversations, authClient } = client(bare(200, answer));
    await call(conversations);
    assert.deepEqual(authClient.calls, [[LOGIN]]);
  });

  test(`${name}: an API key's token is asked with login and the call history right`, async () => {
    const { conversations, httpClient, tokenScope } = keyClient(bare(200, answer));
    await call(conversations);
    assert.equal(tokenScope(), `${CDR} ${LOGIN}`);
    assert.equal(httpClient.requests[1].headers.Authorization, "Bearer key-token");
  });
}

test("get sends GET /api/v1/call-conversation/{id}?org_id=", async () => {
  const answer = {
    id: "c1",
    org_id: ORG,
    call_id: "",
    creation_timestamp_milli: 0,
    invitation_list: [],
  };
  const { conversations, httpClient } = client(bare(200, answer));
  assert.deepEqual(await conversations.get("c1"), answer);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, `${BASE}?org_id=${ORG}`);
  assert.equal(request.body, null);
});

test("listMessages gives the API's page as it is; without a cursor none is sent, with one it is sent encoded", async () => {
  const { conversations, httpClient } = client(
    bare(200, page(["m3"], "a+b/c=")),
    bare(200, page(["m2"], "")),
  );
  const first = await conversations.listMessages("c1");
  assert.deepEqual(first, page(["m3"], "a+b/c="));
  await conversations.listMessages("c1", first.next_cursor);
  const [one, two] = httpClient.requests.map((r) => new URL(r.url));
  assert.equal(one.href, `${BASE}/messages/list?org_id=${ORG}`);
  assert.equal(two.searchParams.get("cursor"), "a+b/c=");
  assert.equal(two.searchParams.get("org_id"), ORG);
});

test("listMessages with for await walks every page by next_cursor, an empty page included, and stops at the empty cursor", async () => {
  const { conversations, httpClient } = client(
    bare(200, page(["m4", "m3"], "k1")),
    bare(200, page([], "k2")),
    bare(200, page(["m2"], "")),
  );
  const ids = [];
  for await (const message of conversations.listMessages("c1")) {
    ids.push(message.id);
  }
  assert.deepEqual(ids, ["m4", "m3", "m2"]);
  assert.deepEqual(
    httpClient.requests.map((r) => new URL(r.url).searchParams.get("cursor")),
    [null, "k1", "k2"],
  );
});

test("listMessages from a cursor with for await starts at that page, not at the first", async () => {
  const { conversations, httpClient } = client(
    bare(200, page(["m2"], "k2")),
    bare(200, page(["m1"], "")),
  );
  const ids = [];
  for await (const message of conversations.listMessages("c1", "k1")) {
    ids.push(message.id);
  }
  assert.deepEqual(ids, ["m2", "m1"]);
  assert.deepEqual(
    httpClient.requests.map((r) => new URL(r.url).searchParams.get("cursor")),
    ["k1", "k2"],
  );
});

test("listMessages with for await requests no further page than the loop reaches, and rejects with a later page's error", async () => {
  const stopped = client(bare(200, page(["m2"], "k1")));
  for await (const _ of stopped.conversations.listMessages("c1")) {
    break;
  }
  assert.equal(stopped.httpClient.requests.length, 1);

  const failing = client(bare(200, page(["m2"], "k1")), response(400, "invalid cursor"));
  await assert.rejects(
    async () => {
      for await (const _ of failing.conversations.listMessages("c1")) {
        // Reads on to the refused page.
      }
    },
    (e) => e instanceof UBIKError && e.statusCode === 400 && e.message === "invalid cursor",
  );
});

const message = { message_type: "MARKDOWN", payload: { markdown: "Done" } };
const writes = [
  ["addMessage", "message", (c) => c.addMessage("c1", message), message, 201, { id: "m1" }],
  ["markRead", "read", (c) => c.markRead("c1", 0), { sequence_id: 0 }, 200, undefined],
  [
    "react",
    "reaction",
    (c) => c.react("c1", "m1", "👍"),
    { message_id: "m1", emoji: "👍" },
    200,
    undefined,
  ],
  [
    "addInvitation",
    "invitation",
    (c) => c.addInvitation("c1", "u1"),
    { user_id: "u1" },
    201,
    { id: "c1" },
  ],
];
for (const [name, path, call, body, status, answer] of writes) {
  test(`${name} sends POST /{id}/${path}?org_id= with login alone, and gives ${answer === undefined ? "nothing" : "the answer"}`, async () => {
    const { conversations, httpClient, authClient } = client(
      answer === undefined ? response(status, "") : bare(status, answer),
    );
    assert.deepEqual(await call(conversations), answer);
    const [request] = httpClient.requests;
    assert.equal(request.method, "POST");
    assert.equal(request.url, `${BASE}/${path}?org_id=${ORG}`);
    assert.deepEqual(JSON.parse(request.body), body);
    assert.deepEqual(authClient.calls, [[LOGIN]]);
  });

  test(`${name}: an API key's 403 is a PermissionDeniedError; the call history right isn't asked`, async () => {
    const text = "A service account cannot write in a call conversation";
    const { conversations, tokenScope } = keyClient(response(403, text));
    await assert.rejects(
      call(conversations),
      (e) => e instanceof PermissionDeniedError && e.message === text,
    );
    assert.equal(tokenScope(), LOGIN);
  });
}

test("a conversation you can't open (404, empty body) is a NotFoundError", async () => {
  const { conversations } = client(response(404, ""), response(404, ""), response(404, ""));
  await assert.rejects(conversations.get("c1"), NotFoundError);
  await assert.rejects(conversations.listMessages("c1"), NotFoundError);
  await assert.rejects(conversations.addMessage("c1", message), NotFoundError);
});

test("an empty, . or .. id is refused before any call", async () => {
  const { conversations, httpClient } = client();
  for (const id of ["", ".", ".."]) {
    await assert.rejects(conversations.get(id), /id/);
    await assert.rejects(conversations.listMessages(id), /id/);
    await assert.rejects(conversations.addMessage(id, message), /id/);
    await assert.rejects(conversations.markRead(id, 1), /id/);
    await assert.rejects(conversations.react(id, "m1", "👍"), /id/);
    await assert.rejects(conversations.addInvitation(id, "u1"), /id/);
    await assert.rejects(conversations.subscribe(id, { onUpdate() {} }), /id/);
  }
  assert.equal(httpClient.requests.length, 0);
});

// The subscribe websocket.

const NOTICE = { resource_type: "call-conversation", action: "ADD", org_id: ORG, id: "c1" };

test("subscribe: opens /{id}/subscribe?org_id= with login alone, the token in the header; each DATA notice comes to onUpdate; PING is answered", async (t) => {
  let serverSocket;
  const server = await startServer({
    onRequest: () => ({ status: 400, body: "Bad Request\n" }),
    onUpgrade: () => "open",
    onSocket: (socket) => {
      serverSocket = socket;
      socket.sendMessage("PING", { id: "p1" });
      socket.sendMessage("DATA", NOTICE);
    },
  });
  t.after(() => server.close());
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, host: server.host });
  let subscription;
  const received = await new Promise((resolve, reject) => {
    ubik
      .callConversations()
      .subscribe("c1", { onUpdate: resolve })
      .then((opened) => {
        subscription = opened;
      }, reject);
  });
  assert.deepEqual(received, NOTICE);
  const [pong] = await serverSocket.waitForMessages(1);
  assert.equal(JSON.parse(pong).type, "PONG");
  subscription.close();
  await serverSocket.waitForClose();
  const [opening] = server.requests;
  assert.equal(opening.url, `/api/v1/call-conversation/c1/subscribe?org_id=${ORG}`);
  assert.equal(opening.headers.authorization, "Bearer token-1");
  assert.deepEqual(authClient.calls, [[LOGIN]]);
});

test("subscribe: an API key's token is asked with login and the call history right", async (t) => {
  const server = await startServer({
    onRequest: () => ({ status: 400, body: "Bad Request\n" }),
    onUpgrade: () => "open",
    onSocket: () => {},
  });
  t.after(() => server.close());
  const httpClient = new FakeHttpClient(
    jsonResponse(200, { access_token: "key-token", token_type: "Bearer", expires_in: 900 }),
  );
  const credentials = ApiKeyCredentials.fromJSON(newKeyFile().file);
  const ubik = new UBIK({ orgId: ORG, credentials, httpClient, host: server.host });
  (await ubik.callConversations().subscribe("c1", { onUpdate() {} })).close();
  assert.equal(new URLSearchParams(httpClient.requests[0].body).get("scope"), `${CDR} ${LOGIN}`);
  assert.equal(server.requests[0].headers.authorization, "Bearer key-token");
});

test("subscribe: the options reach the subscription: a reconnection refused with 404 goes to onError", async (t) => {
  reconnectWith(t);
  let openings = 0;
  const server = await startServer({
    onRequest: () => ({ status: 404, body: "" }),
    onUpgrade: () => (openings++ === 0 ? "open" : 404),
    onSocket: (socket) => socket.close(),
  });
  t.after(() => server.close());
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), host: server.host });
  const error = await new Promise((resolve, reject) => {
    ubik
      .callConversations()
      .subscribe("c1", { onUpdate() {}, onError: resolve })
      .catch(reject);
  });
  assert.ok(error instanceof NotFoundError);
  assert.equal(openings, 2);
});

test("subscribe: a 404 is a NotFoundError, never retried", async (t) => {
  reconnectWith(t);
  const server = await startServer({
    onRequest: () => ({ status: 404, body: "" }),
    onUpgrade: () => 404,
    onSocket: () => {},
  });
  t.after(() => server.close());
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), host: server.host });
  await assert.rejects(ubik.callConversations().subscribe("c1", { onUpdate() {} }), NotFoundError);
  assert.equal(server.requests.filter((r) => r.kind === "websocket").length, 1);
});
