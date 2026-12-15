// The webSocketClient option: Node's default keeps the token in a header, the
// browser client moves it to access_token, and a plugged client gets exactly
// the URL and headers, with the AuthClient's token asked again at each reconnection.
import assert from "node:assert/strict";
import { test } from "node:test";
import { UBIK, UBIKError } from "@ubik-io/ubik";
import { reconnectWith } from "./fake-ubik.mjs";
import { FakeAuthClient } from "./helpers.mjs";
import { startServer } from "./websocket-server.mjs";

const ORG = "org-1";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function openServer() {
  const server = await startServer({
    onRequest: () => ({ status: 400, body: "Bad Request\n" }),
    onUpgrade: () => "open",
    onSocket: () => {},
  });
  const websockets = () => server.requests.filter((r) => r.kind === "websocket");
  return { server, websockets };
}

/** A socket of a plugged client: it opens at once; the test closes it. */
class FakeSocket {
  readyState = 0;
  sent = [];
  #listeners = {};
  constructor() {
    setTimeout(() => {
      this.readyState = 1;
      this.emit("open", {});
    }, 0);
  }
  addEventListener(type, listener) {
    this.#listeners[type] = [...(this.#listeners[type] ?? []), listener];
  }
  emit(type, event) {
    for (const listener of this.#listeners[type] ?? []) {
      listener(event);
    }
  }
  send(data) {
    this.sent.push(data);
  }
  close() {
    if (this.readyState < 2) {
      this.readyState = 3;
      this.emit("close", {});
    }
  }
  /** The server closing it. */
  drop() {
    this.readyState = 3;
    this.emit("close", {});
  }
}

test("default in Node: the token only in the Authorization header, never in the URL", async (t) => {
  const { server, websockets } = await openServer();
  t.after(() => server.close());
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), host: server.host });
  (await ubik.storage().subscribe("f1", { onUpdate() {} })).close();
  const [opening] = websockets();
  assert.equal(opening.url, `/api/v1/storage/file/f1/subscribe?org_id=${ORG}`);
  assert.equal(opening.headers.authorization, "Bearer token-1");
  assert.match(opening.headers["user-agent"], /^ubik-typescript\//);
});

test("browser client: the token only in access_token, URL-encoded, no Authorization header", async (t) => {
  const { server, websockets } = await openServer();
  t.after(() => server.close());
  const authClient = { getAccessToken: async () => "a+b/c=d e" };
  const ubik = new UBIK({
    orgId: ORG,
    authClient,
    host: server.host,
    // Node's WebSocket stands in for the browser's: the client gives it no headers.
    webSocketClient: UBIK.createBrowserWebSocketClient(globalThis.WebSocket),
  });
  (await ubik.audio().subscribe("a1", { onUpdate() {} })).close();
  const [opening] = websockets();
  assert.equal(
    opening.url,
    `/api/v1/audio/file/a1/subscribe?org_id=${ORG}&access_token=a%2Bb%2Fc%3Dd%20e`,
  );
  assert.equal(new URL(opening.url, server.host).searchParams.get("access_token"), "a+b/c=d e");
  assert.equal(opening.headers.authorization, undefined);
  assert.doesNotMatch(opening.headers["user-agent"] ?? "", /ubik-typescript/);
});

test("a plugged client gets exactly the URL and the headers; each reconnection with the AuthClient's token, asked again", async (t) => {
  reconnectWith(t);
  const requests = [];
  const sockets = [];
  const webSocketClient = {
    open(request) {
      requests.push(request);
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
  };
  const ubik = new UBIK({
    orgId: ORG,
    authClient: new FakeAuthClient(),
    host: "https://api.example",
    webSocketClient,
  });
  let reconnects = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => reconnects++,
  });
  sockets[0].drop();
  while (reconnects < 1) {
    await sleep(5);
  }
  sockets[1].drop();
  while (reconnects < 2) {
    await sleep(5);
  }
  subscription.close();
  assert.equal(sockets[2].readyState, 3);
  assert.equal(requests.length, 3);
  requests.forEach((request, i) => {
    assert.deepEqual(Object.keys(request).sort(), ["headers", "url"]);
    assert.equal(request.url, `wss://api.example/api/v1/storage/file/f1/subscribe?org_id=${ORG}`);
    assert.equal(request.headers.Authorization, `Bearer token-${i + 1}`);
    assert.deepEqual(Object.keys(request.headers).sort(), ["Authorization", "User-Agent"]);
  });
});

test("in a browser without a webSocketClient: refused, naming UBIK.createBrowserWebSocketClient()", async () => {
  const requests = [];
  const httpClient = {
    makeRequest: async (request) => {
      requests.push(request);
      throw new Error("no request expected");
    },
  };
  const process = globalThis.process;
  let ubik;
  // A browser: no Node process while the client is built.
  globalThis.process = undefined;
  try {
    ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  } finally {
    globalThis.process = process;
  }
  await assert.rejects(
    ubik.storage().subscribe("f1", { onUpdate() {} }),
    (error) =>
      error instanceof UBIKError &&
      /webSocketClient: UBIK\.createBrowserWebSocketClient\(\)/.test(error.message),
  );
  assert.equal(requests.length, 0);
});
