// The subscriptions reconnect on their own: Firestore's backoff curve, reset
// once a socket stayed up, forever until close(), a new token after a 401,
// a stop with onError on a refusal trying again can't fix, and nothing left
// open after close().
import assert from "node:assert/strict";
import { test } from "node:test";
import { NotFoundError, UBIK, UBIKError } from "@ubik-io/ubik";
// Internal, not exported by the package.
import { ExponentialBackoff } from "../dist/esm/internal/backoff.js";
import { reconnectWith } from "./fake-ubik.mjs";
import { FakeAuthClient } from "./helpers.mjs";
import { startServer } from "./websocket-server.mjs";

const ORG = "org-1";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** How many live handles of each kind the process holds. */
function handles() {
  const counts = {};
  for (const kind of process.getActiveResourcesInfo()) {
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
}

/**
 * A server whose subscribe route answers each opening with open(request, n)
 * ("open" or a status), each plain GET with ask(n), and plays script(socket, n)
 * on the n-th open socket (from 0).
 */
async function server({ open = () => "open", ask = () => 400, script = () => {} } = {}) {
  let openings = 0;
  let asks = 0;
  let opened = 0;
  const sockets = [];
  const s = await startServer({
    onRequest: () => {
      const status = ask(asks++);
      return { status, body: status === 400 ? "Bad Request" : "" };
    },
    onUpgrade: (request) => open(request, openings++),
    onSocket: (socket) => {
      sockets.push(socket);
      script(socket, opened++);
    },
  });
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, host: s.host });
  const websockets = () => s.requests.filter((r) => r.kind === "websocket");
  return { server: s, ubik, authClient, sockets, websockets };
}

/** Waits until check() is true, or fails after ms. */
async function until(check, ms = 3_000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) {
      throw new Error("timed out waiting");
    }
    await sleep(5);
  }
}

test("backoff: no wait after a reset, then 1 s, ×1.5 each time, capped at 60 s", () => {
  const now = 0;
  const backoff = new ExponentialBackoff({
    initialDelayMs: 1_000,
    backoffFactor: 1.5,
    maxDelayMs: 60_000,
    random: () => 0.5, // no jitter
    now: () => now,
  });
  const delays = [];
  for (let i = 0; i < 14; i++) {
    delays.push(backoff.nextDelayMs());
    backoff.attempted();
  }
  assert.deepEqual(
    delays,
    [0, 1000, 1500, 2250, 3375, 5062, 7593, 11390, 17085, 25628, 38443, 57665, 60000, 60000],
  );
  backoff.reset();
  assert.equal(backoff.nextDelayMs(), 0);
  assert.equal(backoff.nextDelayMs(), 1000);
});

test("backoff: the jitter is ±50% of the base delay", () => {
  for (const [random, expected] of [
    [0, 500],
    [0.999, 1499],
  ]) {
    const backoff = new ExponentialBackoff({
      initialDelayMs: 1_000,
      backoffFactor: 1.5,
      maxDelayMs: 60_000,
      random: () => random,
      now: () => 0,
    });
    backoff.nextDelayMs();
    assert.equal(backoff.nextDelayMs(), expected);
  }
  const capped = new ExponentialBackoff({
    initialDelayMs: 1_000,
    backoffFactor: 1.5,
    maxDelayMs: 60_000,
    random: () => 0.999,
    now: () => 0,
  });
  for (let i = 0; i < 20; i++) {
    capped.nextDelayMs();
  }
  assert.equal(capped.nextDelayMs(), 89_940);
});

test("backoff: the time since the last attempt counts toward the delay", () => {
  let now = 0;
  const backoff = new ExponentialBackoff({
    initialDelayMs: 1_000,
    backoffFactor: 1.5,
    maxDelayMs: 60_000,
    random: () => 0.5,
    now: () => now,
  });
  backoff.nextDelayMs();
  backoff.attempted();
  now = 400;
  assert.equal(backoff.nextDelayMs(), 600);
  now = 10_000;
  assert.equal(backoff.nextDelayMs(), 0);
});

test("reconnects forever (7 times here), with a fresh token in the header each time; onReconnect once per reconnection", async (t) => {
  reconnectWith(t);
  const {
    server: s,
    ubik,
    websockets,
  } = await server({
    script: (socket, n) => {
      if (n < 7) {
        socket.close();
      } else {
        socket.sendMessage("DATA", { file: { status: "DONE" } });
      }
    },
  });
  t.after(() => s.close());
  let reconnects = 0;
  const updates = [];
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate: (u) => updates.push(u),
    onReconnect: () => reconnects++,
    onError: (e) => assert.fail(`onError: ${e}`),
  });
  await until(() => updates.length === 1);
  subscription.close();
  assert.equal(websockets().length, 8);
  assert.equal(reconnects, 7);
  const tokens = websockets().map((r) => r.headers.authorization);
  assert.equal(new Set(tokens).size, 8, "each opening gets its own token from the AuthClient");
  for (const request of s.requests) {
    assert.ok(!/token/.test(request.url), `${request.url} holds a token`);
  }
});

test("a socket that went silent for the limit is reconnected", async (t) => {
  reconnectWith(t, { silenceLimitMs: 100 });
  const { server: s, ubik, websockets } = await server();
  t.after(() => s.close());
  let reconnects = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => reconnects++,
  });
  await until(() => reconnects === 1);
  subscription.close();
  assert.equal(websockets().length, 2);
});

test("the delay starts over once a socket stayed up healthyAfterMs; a socket dropped at once waits the curve", async (t) => {
  reconnectWith(t, { initialDelayMs: 1_000, maxDelayMs: 2_000, healthyAfterMs: 50 });
  const times = [];
  const { server: s, ubik } = await server({
    open: () => {
      times.push(Date.now());
      return "open";
    },
    script: (socket, n) => {
      // The first socket stays up 150 ms (healthy), the second drops at once.
      setTimeout(() => socket.close(), n === 0 ? 150 : n === 1 ? 0 : 60_000);
    },
  });
  t.after(() => s.close());
  let reconnects = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => reconnects++,
  });
  await until(() => reconnects === 2, 5_000);
  subscription.close();
  const afterHealthy = times[1] - times[0] - 150;
  const afterQuickDrop = times[2] - times[1];
  assert.ok(afterHealthy < 150, `reopened ${afterHealthy} ms after a healthy socket closed`);
  // The first opening moved the curve to 1 s (without the reset, the first
  // reconnection would wait at least 500 - 150 ms); the reset made it 0, and
  // that reconnection moved it to 1 s again: at least 500 ms.
  assert.ok(afterQuickDrop >= 500 - 20, `reopened ${afterQuickDrop} ms after a quick drop`);
});

for (const [status, check] of [
  [404, (e) => e instanceof NotFoundError],
  [410, (e) => e instanceof UBIKError && e.statusCode === 410],
  [500, (e) => e instanceof UBIKError && e.statusCode === 500],
  [403, (e) => e instanceof UBIKError && e.statusCode === 403],
]) {
  test(`a reconnection refused with ${status} stops: onError gets the typed error, nothing reopens`, async (t) => {
    reconnectWith(t);
    const {
      server: s,
      ubik,
      websockets,
    } = await server({
      open: (_, n) => (n === 0 ? "open" : status),
      ask: () => status,
      script: (socket, n) => n === 0 && socket.close(),
    });
    t.after(() => s.close());
    const errors = [];
    let reconnects = 0;
    await ubik.storage().subscribe("f1", {
      onUpdate() {},
      onReconnect: () => reconnects++,
      onError: (e) => errors.push(e),
    });
    await until(() => errors.length === 1);
    await sleep(100);
    assert.equal(errors.length, 1);
    assert.ok(check(errors[0]));
    assert.equal(reconnects, 0);
    assert.equal(websockets().length, 2);
  });
}

test("a reconnection refused while the route would open (400), or busy (503), is tried again", async (t) => {
  reconnectWith(t);
  const {
    server: s,
    ubik,
    websockets,
  } = await server({
    open: (_, n) => (n === 0 || n === 3 ? "open" : 502),
    ask: (n) => (n === 0 ? 503 : 400),
    script: (socket, n) => n === 0 && socket.close(),
  });
  t.after(() => s.close());
  let reconnects = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => reconnects++,
    onError: (e) => assert.fail(`onError: ${e}`),
  });
  await until(() => reconnects === 1);
  subscription.close();
  assert.equal(websockets().length, 4);
});

test("a reconnection refused with 401: the token is dropped and the next opening has a new one", async (t) => {
  reconnectWith(t);
  let refusedToken;
  const {
    server: s,
    ubik,
    authClient,
    websockets,
  } = await server({
    open: (request, n) => {
      if (n === 0) {
        return "open";
      }
      refusedToken ??= request.headers.authorization;
      return request.headers.authorization === refusedToken ? 401 : "open";
    },
    // The plain GET is refused too, even after the transport's own retry.
    ask: (n) => (n < 2 ? 401 : 400),
    script: (socket, n) => n === 0 && socket.close(),
  });
  t.after(() => s.close());
  let reconnects = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => reconnects++,
    onError: (e) => assert.fail(`onError: ${e}`),
  });
  await until(() => reconnects === 1);
  subscription.close();
  // The transport dropped it once for its GET, the subscription once more.
  assert.equal(authClient.invalidated.length, 2);
  const last = websockets().at(-1);
  assert.notEqual(last.headers.authorization, refusedToken);
  assert.match(last.headers.authorization, /^Bearer token-\d+$/);
});

test("close() during a pending reconnection opens nothing; every socket and timer is gone", async (t) => {
  const before = handles();
  reconnectWith(t, { initialDelayMs: 300, maxDelayMs: 1_000 });
  const {
    server: s,
    ubik,
    sockets,
    websockets,
  } = await server({
    script: (socket) => socket.close(),
  });
  let reconnects = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => reconnects++,
  });
  await sockets[0].waitForClose();
  // The reconnection waits at least 150 ms: close() lands in that wait.
  await sleep(20);
  subscription.close();
  await sleep(800);
  assert.equal(websockets().length, 1);
  assert.equal(reconnects, 0);
  await s.close();
  await sleep(50);
  const after = handles();
  for (const kind of ["TCPSocketWrap", "Timeout"]) {
    assert.ok(
      (after[kind] ?? 0) <= (before[kind] ?? 0),
      `${kind}: ${after[kind]} live after, ${before[kind] ?? 0} before`,
    );
  }
});

test("close() while a reconnection is opening: that socket is closed, never used", async (t) => {
  const before = handles();
  reconnectWith(t);
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const {
    server: s,
    ubik,
    websockets,
  } = await server({
    open: async (_, n) => {
      if (n === 1) {
        await held;
      }
      return "open";
    },
    script: (socket, n) => n === 0 && socket.close(),
  });
  let reconnects = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => reconnects++,
  });
  await until(() => websockets().length === 2);
  subscription.close();
  release();
  await sleep(200);
  assert.equal(reconnects, 0);
  assert.equal(websockets().length, 2);
  await s.close();
  await sleep(50);
  // The client holds no socket: the one that was opening was closed.
  assert.ok((handles().TCPSocketWrap ?? 0) <= (before.TCPSocketWrap ?? 0));
});

test("the signal closes the subscription during a pending reconnection; onError isn't called", async (t) => {
  reconnectWith(t, { initialDelayMs: 300, maxDelayMs: 1_000 });
  const {
    server: s,
    ubik,
    sockets,
    websockets,
  } = await server({
    script: (socket) => socket.close(),
  });
  t.after(() => s.close());
  const controller = new AbortController();
  let errors = 0;
  await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onError: () => errors++,
    signal: controller.signal,
  });
  await sockets[0].waitForClose();
  controller.abort();
  await sleep(800);
  assert.equal(websockets().length, 1);
  assert.equal(errors, 0);
});
