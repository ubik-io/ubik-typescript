// The subscriptions reconnect on their own: Firestore's backoff curve, reset
// once a socket stayed up, forever until close(), a new token after a 401,
// a stop with onError on a refusal trying again can't fix, and nothing left
// open after close().
import assert from "node:assert/strict";
import { test } from "node:test";
import { ConnectionError, NotFoundError, UBIK, UBIKError } from "@ubik-io/ubik";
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
      return { status, body: status === 400 ? "Bad Request\n" : "" };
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

test("reconnects forever (7 times here), asking the AuthClient for its token each time; onReconnect once per reconnection", async (t) => {
  reconnectWith(t);
  const { server: s, websockets } = await server({
    script: (socket, n) => {
      if (n < 7) {
        socket.close();
      } else {
        socket.sendMessage("DATA", { file: { status: "DONE" } });
      }
    },
  });
  t.after(() => s.close());
  // Like AccessTokenRefresher: the same cached token while it is valid.
  let asked = 0;
  const authClient = {
    async getAccessToken() {
      asked++;
      return "cached";
    },
  };
  const ubik = new UBIK({ orgId: ORG, authClient, host: s.host });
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
  assert.equal(asked, 8, "each opening asks the AuthClient");
  for (const opening of websockets()) {
    assert.equal(opening.headers.authorization, "Bearer cached");
  }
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
  // Injected: no jitter, a still clock, and the waits recorded instead of slept.
  const delays = [];
  reconnectWith(t, {
    initialDelayMs: 1_000,
    maxDelayMs: 60_000,
    // Long enough that a busy machine still sees the second socket's close first.
    healthyAfterMs: 1_000,
    random: () => 0.5,
    now: () => 0,
    pause: async (ms) => {
      delays.push(ms);
    },
  });
  const { server: s, ubik } = await server({
    script: (socket, n) => {
      // The first socket outlives healthyAfterMs, the second drops at once.
      if (n === 0) {
        setTimeout(() => socket.close(), 1_500);
      } else if (n === 1) {
        socket.close();
      }
    },
  });
  t.after(() => s.close());
  let reconnects = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => reconnects++,
  });
  await until(() => reconnects === 2, 10_000);
  subscription.close();
  // The first opening; after the healthy socket: none (reset); after the quick drop: 1 s.
  assert.deepEqual(delays, [0, 0, 1_000]);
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

/** A server that opens every socket, closes the first one, and leaves the others open. */
function dropFirst() {
  return server({ script: (socket, n) => n === 0 && socket.close() });
}

for (const [name, fail, check] of [
  ["throws a plain Error", () => new Error("refresh token revoked"), (e) => e.statusCode === 0],
  ["gives no token", () => "", (e) => /gave no token/.test(e.message)],
  [
    "is refused by the token endpoint (401 invalid_grant: a revoked key)",
    () => new UBIKError("invalid_grant", 401, ""),
    (e) => e.statusCode === 401,
  ],
  [
    "is refused by the token endpoint (400 invalid_scope: a removed scope)",
    () => new UBIKError("invalid_scope", 400, ""),
    (e) => e.statusCode === 400,
  ],
]) {
  test(`a reconnection whose AuthClient ${name} stops: onError, no other try`, async (t) => {
    reconnectWith(t);
    const { server: s, ubik, websockets } = await dropFirst();
    t.after(() => s.close());
    let calls = 0;
    const authClient = {
      async getAccessToken() {
        calls++;
        if (calls === 1) {
          return "t1";
        }
        const failure = fail();
        if (typeof failure === "string") {
          return failure;
        }
        throw failure;
      },
      invalidate() {},
    };
    const errors = [];
    const own = new UBIK({ orgId: ORG, authClient, host: s.host });
    await own.storage().subscribe("f1", { onUpdate() {}, onError: (e) => errors.push(e) });
    void ubik;
    await until(() => errors.length === 1);
    await sleep(50);
    assert.equal(calls, 2);
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof UBIKError && check(errors[0]), String(errors[0]));
    assert.equal(websockets().length, 1);
  });
}

for (const [name, fail] of [
  ["no answer from the token endpoint (ConnectionError)", () => new ConnectionError("down", "")],
  ["a token endpoint 500 (a database error)", () => new UBIKError("server_error", 500, "")],
  ["a token endpoint 502", () => new UBIKError("bad gateway", 502, "")],
  ["a token endpoint 503", () => new UBIKError("unavailable", 503, "")],
  ["a token endpoint 504", () => new UBIKError("timeout", 504, "")],
]) {
  test(`a reconnection that gets ${name} tries again, then reconnects`, async (t) => {
    reconnectWith(t);
    const { server: s, websockets } = await dropFirst();
    t.after(() => s.close());
    let calls = 0;
    const authClient = {
      async getAccessToken() {
        calls++;
        if (calls === 2 || calls === 3) {
          throw fail();
        }
        return `t${calls}`;
      },
    };
    const ubik = new UBIK({ orgId: ORG, authClient, host: s.host });
    let reconnects = 0;
    const subscription = await ubik.storage().subscribe("f1", {
      onUpdate() {},
      onReconnect: () => reconnects++,
      onError: (e) => assert.fail(`onError: ${e}`),
    });
    await until(() => reconnects === 1);
    subscription.close();
    assert.equal(calls, 4);
    assert.equal(websockets().length, 2);
  });
}

test("a first opening whose every token is refused (401): rejects with that 401 after one new token", async (t) => {
  reconnectWith(t);
  const { server: s, websockets } = await server({ open: () => 401, ask: () => 401 });
  t.after(() => s.close());
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, host: s.host });
  await assert.rejects(
    ubik.storage().subscribe("f1", { onUpdate() {} }),
    (e) => e instanceof UBIKError && !(e instanceof ConnectionError) && e.statusCode === 401,
  );
  // One opening, its new token's opening, then the stop. Node 26 sends a refused opening twice.
  assert.ok(websockets().length <= 4, `${websockets().length} openings`);
  const tokens = new Set(websockets().map((r) => r.headers.authorization));
  assert.ok(tokens.size >= 2, "the second opening had a new token");
});

test("a reconnection refused with 401 again and again, by an AuthClient without invalidate: stops with the 401", async (t) => {
  reconnectWith(t);
  const { server: s, websockets } = await server({
    open: (_, n) => (n === 0 ? "open" : 401),
    ask: () => 401,
    script: (socket, n) => n === 0 && socket.close(),
  });
  t.after(() => s.close());
  const ubik = new UBIK({
    orgId: ORG,
    authClient: { getAccessToken: async () => "same" },
    host: s.host,
  });
  const errors = [];
  await ubik.storage().subscribe("f1", { onUpdate() {}, onError: (e) => errors.push(e) });
  await until(() => errors.length === 1);
  await sleep(50);
  assert.equal(errors[0].statusCode, 401);
  assert.ok(websockets().length <= 5, `${websockets().length} openings`);
});

test("a callback that throws or rejects is dropped: the process and the subscription go on", async (t) => {
  reconnectWith(t);
  const {
    server: s,
    ubik,
    sockets,
  } = await server({
    script: (socket, n) => {
      socket.sendMessage("DATA", { n, first: true });
      socket.sendMessage("DATA", { n, first: false });
      if (n === 0) {
        setTimeout(() => socket.close(), 20);
      }
    },
  });
  t.after(() => s.close());
  const updates = [];
  let reconnects = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate: (u) => {
      updates.push(u);
      if (u.first) {
        throw new Error("a bug in onUpdate");
      }
      return Promise.reject(new Error("a rejected onUpdate"));
    },
    onReconnect: async () => {
      reconnects++;
      throw new Error("a bug in onReconnect");
    },
  });
  await until(() => reconnects === 1 && updates.length === 4);
  subscription.close();
  await sockets[1].waitForClose();
  // A throwing onReconnect and onError are dropped too.
  const failing = await server({
    open: (_, n) => (n === 0 ? "open" : 404),
    ask: () => 404,
    script: (socket, n) => n === 0 && socket.close(),
  });
  t.after(() => failing.server.close());
  let errors = 0;
  await failing.ubik.storage().subscribe("f1", {
    onUpdate() {},
    onError: () => {
      errors++;
      throw new Error("a bug in onError");
    },
  });
  await until(() => errors === 1);
  await sleep(50);
});

test("a reconnection refused with 429 waits the most next time (Firestore's resetToMax)", async (t) => {
  const delays = [];
  reconnectWith(t, {
    initialDelayMs: 1_000,
    maxDelayMs: 60_000,
    random: () => 0.5,
    now: () => 0,
    pause: async (ms) => {
      delays.push(ms);
    },
  });
  const { server: s, ubik } = await server({
    open: (_, n) => (n === 1 ? 502 : "open"),
    ask: () => 429,
    script: (socket, n) => n === 0 && socket.close(),
  });
  t.after(() => s.close());
  let reconnects = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => reconnects++,
  });
  await until(() => reconnects === 1);
  subscription.close();
  // The first opening; the drop (1 s); after the 429: the cap.
  assert.deepEqual(delays, [0, 1_000, 60_000]);
});

test("a first opening the route refuses with its own 400 (not the websocket library's) is that refusal, at once", async (t) => {
  reconnectWith(t);
  const s = await startServer({
    onRequest: () => ({ status: 400, body: "Missing org_id" }),
    onUpgrade: () => 400,
    onSocket: () => {},
  });
  t.after(() => s.close());
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), host: s.host });
  await assert.rejects(
    ubik.audio().subscribe("a1", { onUpdate() {} }),
    (e) => e instanceof UBIKError && e.statusCode === 400 && e.message === "Missing org_id",
  );
  assert.equal(s.requests.filter((r) => r.kind === "http").length, 1);
});

test("openings that keep failing while the route would open: an error naming the route, never accepted", async (t) => {
  reconnectWith(t);
  const { server: s, ubik } = await server({ open: () => 502 });
  t.after(() => s.close());
  await assert.rejects(
    ubik.storage().subscribe("f1", { onUpdate() {} }),
    (e) =>
      e instanceof ConnectionError &&
      e.message.includes("/api/v1/storage/file/f1/subscribe") &&
      /never accepted/.test(e.message),
  );
});

test("close() while a refused reconnection is asked why: nothing more opens, no callback", async (t) => {
  reconnectWith(t);
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  let asks = 0;
  const s = await startServer({
    onRequest: async () => {
      asks++;
      await held;
      return { status: 404, body: "" };
    },
    onUpgrade: (() => {
      let n = 0;
      return () => (n++ === 0 ? "open" : 502);
    })(),
    onSocket: (socket) => socket.close(),
  });
  t.after(() => s.close());
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), host: s.host });
  let calls = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => calls++,
    onError: () => calls++,
  });
  await until(() => asks === 1);
  subscription.close();
  release();
  await sleep(100);
  assert.equal(calls, 0);
  assert.equal(s.requests.filter((r) => r.kind === "websocket").length, 2);
});

/** RECONNECT_SOON's data: the server closes the socket in close_in_ms. */
const reconnectSoon = (socket, close_in_ms = 30_000) =>
  socket.sendMessage("RECONNECT_SOON", { close_in_ms });

/** Short times for a planned renewal: the old socket is closed 400 ms after RECONNECT_SOON. */
const CLOSE_IN_MS = 400;
const RENEWAL = {
  initialDelayMs: 60_000, // a normal reconnection would wait: none runs unseen
  maxDelayMs: 60_000,
  renewalProofAfterMs: 50,
  renewalCloseMarginMs: 100,
};

/**
 * A renewal as ringo-contact does it: RECONNECT_SOON on the first socket,
 * then onNext(old, next) once the next one is open, with the events seen.
 */
async function renewal(t, onNext, { settings = {}, announced = CLOSE_IN_MS } = {}) {
  reconnectWith(t, { ...RENEWAL, ...settings });
  const events = [];
  const made = await server({
    script: (socket, n) => {
      events.push(`open ${n}`);
      socket.waitForClose().then(() => events.push(`closed ${n}`));
      if (n === 0) {
        reconnectSoon(socket, announced);
      }
      if (n === 1) {
        onNext(made.sockets[0], socket);
      }
    },
  });
  t.after(() => made.server.close());
  const updates = [];
  const subscription = await made.ubik.storage().subscribe("f1", {
    onUpdate: (update) => updates.push(update.id),
    onReconnect: () => events.push("onReconnect"),
    onError: (e) => events.push(`onError ${e}`),
  });
  t.after(() => subscription.close());
  return { ...made, events, updates, subscription };
}

const ping = (socket) => socket.sendMessage("PING", { id: "p" });
const count = (events, name) => events.filter((e) => e === name).length;

test("RECONNECT_SOON, then the old socket PINGs and is closed on time: the next one took over, onReconnect isn't called", async (t) => {
  const { events, sockets, websockets } = await renewal(t, (old) => {
    setTimeout(() => ping(old), 150);
    setTimeout(() => old.close(), CLOSE_IN_MS);
  });
  await until(() => events.includes("closed 0"));
  await sleep(250); // past the time the SDK would have closed it
  assert.deepEqual(events, ["open 0", "open 1", "closed 0"]);
  // FakeAuthClient answers token-N at its Nth call: the next socket asked it again.
  const tokens = websockets().map((r) => r.headers.authorization);
  assert.deepEqual(tokens, ["Bearer token-1", "Bearer token-2"]);
  assert.equal(sockets.length, 2);
});

test("RECONNECT_SOON: an update only the old socket gets, after the next one opened, isn't lost", async (t) => {
  // The route answers the next opening before it sends to it: in between, only the old socket gets updates.
  const { events, updates } = await renewal(t, (old, next) => {
    setTimeout(() => old.sendMessage("DATA", { id: "old only" }), 20);
    setTimeout(() => {
      old.sendMessage("DATA", { id: "both" });
      next.sendMessage("DATA", { id: "both" });
    }, 150);
    setTimeout(() => old.close(), CLOSE_IN_MS);
  });
  await until(() => events.includes("closed 0"));
  await sleep(50);
  assert.deepEqual(updates, ["old only", "both", "both"]);
  assert.equal(events.includes("onReconnect"), false);
});

test("RECONNECT_SOON: the old socket says nothing more once the next one opened: onReconnect once, at the next one's message", async (t) => {
  const { events, sockets } = await renewal(t, (old) => {
    setTimeout(() => old.close(), CLOSE_IN_MS);
  });
  await until(() => events.includes("closed 0"));
  await sleep(50);
  assert.equal(events.includes("onReconnect"), false);
  ping(sockets[1]);
  await until(() => events.includes("onReconnect"));
  ping(sockets[1]);
  await sleep(250);
  assert.equal(events.filter((e) => e === "onReconnect").length, 1);
});

test("RECONNECT_SOON: a message right after the next opening doesn't show the old socket still works: onReconnect", async (t) => {
  const { events, sockets } = await renewal(
    t,
    (old) => {
      setTimeout(() => ping(old), 20);
      setTimeout(() => old.close(), CLOSE_IN_MS);
    },
    { settings: { renewalProofAfterMs: 10_000 } },
  );
  await until(() => events.includes("closed 0"));
  ping(sockets[1]);
  await until(() => events.includes("onReconnect"));
});

test("RECONNECT_SOON: the old socket PINGs but closes well before the announced time (a server stopping): onReconnect once", async (t) => {
  const { events, sockets } = await renewal(
    t,
    (old) => {
      setTimeout(() => ping(old), 100);
      setTimeout(() => old.close(), 150);
    },
    { announced: 30_000 },
  );
  await until(() => events.includes("closed 0"));
  ping(sockets[1]);
  await until(() => events.includes("onReconnect"));
  ping(sockets[1]);
  await sleep(50);
  assert.equal(count(events, "onReconnect"), 1);
});

test("RECONNECT_SOON: the server never closes the old socket: the SDK closes it after the announced time", async (t) => {
  const started = Date.now();
  const { events } = await renewal(t, (old) => setTimeout(() => ping(old), 150));
  await until(() => events.includes("closed 0"));
  assert.ok(Date.now() - started >= CLOSE_IN_MS);
  await sleep(50);
  assert.equal(events.includes("onReconnect"), false);
  assert.equal(events.includes("closed 1"), false);
});

test("RECONNECT_SOON: a dead old socket the server never closes: closed at the announced time, not after the silence limit, then onReconnect", async (t) => {
  const { events, sockets } = await renewal(t, () => {});
  await until(() => events.includes("closed 0"));
  ping(sockets[1]);
  await until(() => events.includes("onReconnect"));
  assert.deepEqual(events, ["open 0", "open 1", "closed 0", "onReconnect"]);
});

for (const first of ["old", "next"]) {
  test(`RECONNECT_SOON: both sockets drop, the ${first} one first: one reconnection, one onReconnect`, async (t) => {
    const { events, sockets } = await renewal(
      t,
      (old, next) => {
        const [a, b] = first === "old" ? [old, next] : [next, old];
        setTimeout(() => a.close(), 100);
        setTimeout(() => b.close(), 130);
      },
      { announced: 30_000, settings: { initialDelayMs: 1, maxDelayMs: 5 } },
    );
    await until(() => ["open 2", "closed 0", "closed 1"].every((e) => events.includes(e)));
    ping(sockets[2]);
    await sleep(100);
    assert.equal(count(events, "onReconnect"), 1);
    assert.equal(events.includes("open 3"), false);
  });
}

test("RECONNECT_SOON: the network dies after the next opening: no onReconnect while offline, one once reconnected", async (t) => {
  // Neither socket says anything more; both end by a limit of the SDK.
  const { events, sockets } = await renewal(t, () => {}, {
    settings: { silenceLimitMs: 900, initialDelayMs: 1, maxDelayMs: 5 },
  });
  await until(() => events.includes("closed 0"));
  assert.equal(events.includes("onReconnect"), false);
  await until(() => events.includes("open 2"));
  ping(sockets[2]);
  await sleep(50);
  assert.equal(count(events, "onReconnect"), 1);
});

test("RECONNECT_SOON: the computer's clock being set doesn't change what the old socket showed", async (t) => {
  const realNow = Date.now;
  t.after(() => {
    Date.now = realNow;
  });
  const { events, sockets } = await renewal(
    t,
    (old) => {
      // Once the next one is open on both ends.
      setTimeout(() => {
        Date.now = () => realNow() + 3_600_000;
        ping(old);
      }, 100);
      setTimeout(() => old.close(), 200);
    },
    { announced: 30_000, settings: { renewalProofAfterMs: 10_000 } },
  );
  await sleep(400);
  Date.now = realNow;
  assert.ok(events.includes("closed 0"));
  ping(sockets[1]);
  await until(() => events.includes("onReconnect"));
});

test("RECONNECT_SOON: close() inside onReconnect: nothing opens or is called after it", async (t) => {
  let calls = 0;
  const updates = [];
  reconnectWith(t, RENEWAL);
  const made = await server({
    script: (socket, n) => {
      if (n === 0) {
        reconnectSoon(socket, CLOSE_IN_MS);
        setTimeout(() => socket.close(), CLOSE_IN_MS);
      } else {
        setTimeout(() => socket.sendMessage("DATA", { id: "u" }), CLOSE_IN_MS + 100);
      }
    },
  });
  t.after(() => made.server.close());
  const subscription = await made.ubik.storage().subscribe("f1", {
    onUpdate: (update) => updates.push(update),
    onReconnect: () => {
      calls++;
      subscription.close();
    },
  });
  t.after(() => subscription.close());
  await until(() => calls === 1);
  await Promise.all(made.sockets.map((socket) => socket.waitForClose()));
  await sleep(100);
  assert.equal(calls, 1);
  assert.deepEqual(updates, [], "the update that came with it isn't given after close()");
  assert.equal(made.websockets().length, 2);
});

test("RECONNECT_SOON: the next socket drops while the old one is still open: one reconnection, one onReconnect", async (t) => {
  const { events, updates } = await renewal(
    t,
    (old, next) => {
      next.close();
      // Too early to show it still works: its own end would call onReconnect too.
      setTimeout(() => old.sendMessage("DATA", { id: "still heard" }), 20);
      setTimeout(() => old.close(), CLOSE_IN_MS);
    },
    { settings: { initialDelayMs: 1, maxDelayMs: 5 } },
  );
  await until(() => events.includes("open 2") && events.includes("closed 0"));
  await sleep(250);
  assert.equal(events.filter((e) => e === "onReconnect").length, 1);
  assert.equal(events.filter((e) => e.startsWith("open")).length, 3);
  assert.deepEqual(updates, ["still heard"]);
});

test("RECONNECT_SOON: close() while both sockets are open closes both, and nothing is called later", async (t) => {
  const { events, subscription, sockets } = await renewal(t, () => {}, { announced: 30_000 });
  await until(() => events.includes("open 1"));
  await sleep(50);
  subscription.close();
  // At once, not when the SDK would have closed the old one (30 s).
  await until(() => events.includes("closed 0") && events.includes("closed 1"));
  await sleep(50);
  assert.equal(sockets.length, 2);
  assert.equal(events.includes("onReconnect"), false);
  assert.equal(events.filter((e) => e.startsWith("open")).length, 2);
});

test("RECONNECT_SOON: the signal aborts, or the reconnection is refused, while the old socket is still open: every socket is closed", async (t) => {
  for (const end of ["abort", "refusal"]) {
    await t.test(end, async (t) => {
      reconnectWith(t, { ...RENEWAL, initialDelayMs: 1, maxDelayMs: 5 });
      const made = await server({
        open: (_, n) => (n < 2 ? "open" : 403),
        ask: () => 403,
        script: (socket, n) => {
          if (n === 0) {
            reconnectSoon(socket);
          } else if (end === "refusal") {
            setTimeout(() => socket.close(), 50);
          }
        },
      });
      t.after(() => made.server.close());
      const controller = new AbortController();
      const calls = [];
      await made.ubik.storage().subscribe("f1", {
        onUpdate() {},
        onReconnect: () => calls.push("onReconnect"),
        onError: (e) => calls.push(e.statusCode),
        signal: controller.signal,
      });
      await until(() => made.sockets.length === 2);
      if (end === "abort") {
        await sleep(100);
        controller.abort();
      } else {
        await until(() => calls.length === 1);
      }
      await Promise.all(made.sockets.map((socket) => socket.waitForClose()));
      await sleep(50);
      assert.deepEqual(calls, end === "abort" ? [] : [403]);
    });
  }
});

test("RECONNECT_SOON again from the old socket after the next one took over: no other opening", async (t) => {
  const { events } = await renewal(t, (old) => {
    setTimeout(() => reconnectSoon(old, 250), 150);
    setTimeout(() => old.close(), CLOSE_IN_MS);
  });
  await until(() => events.includes("closed 0"));
  await sleep(100);
  assert.deepEqual(events, ["open 0", "open 1", "closed 0"]);
});

test("RECONNECT_SOON from the next socket before the old one closed: the old one is closed, onReconnect once", async (t) => {
  const { events } = await renewal(t, (_old, next) => {
    setTimeout(() => reconnectSoon(next, CLOSE_IN_MS), 100);
    setTimeout(() => ping(next), 300);
    setTimeout(() => next.close(), 100 + CLOSE_IN_MS);
  });
  await until(() => events.includes("closed 1"));
  await sleep(250);
  assert.equal(events.filter((e) => e === "onReconnect").length, 1);
  assert.equal(events.filter((e) => e.startsWith("open")).length, 3);
  assert.ok(events.indexOf("closed 0") < events.indexOf("closed 1"));
  assert.equal(events.includes("closed 2"), false);
});

test("RECONNECT_SOON without a usable close_in_ms: the old socket is closed at once, onReconnect once", async (t) => {
  for (const announced of [null, 0, -1, "30000"]) {
    await t.test(String(announced), async (t) => {
      const { events } = await renewal(t, () => {}, {
        announced,
        settings: { renewalCloseMarginMs: 5_000 },
      });
      await until(() => events.includes("closed 0") && events.includes("onReconnect"), 2_000);
      assert.equal(events.filter((e) => e === "onReconnect").length, 1);
    });
  }
});

test("RECONNECT_SOON: a failed next opening falls back to the normal reconnection when the old one closes", async (t) => {
  reconnectWith(t);
  let reconnects = 0;
  const {
    server: s,
    ubik,
    sockets,
    websockets,
  } = await server({
    open: (_, n) => (n === 1 ? 502 : "open"),
    script: (socket, n) => {
      if (n === 0) {
        reconnectSoon(socket);
        setTimeout(() => socket.close(), 100);
      }
    },
  });
  t.after(() => s.close());
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => reconnects++,
    onError: (e) => assert.fail(`onError: ${e}`),
  });
  await until(() => reconnects === 1);
  await sleep(50);
  assert.equal(websockets().length, 3);
  assert.equal(reconnects, 1);
  subscription.close();
  // Only one socket was ever open with the old one: the third, now closed.
  await Promise.all(sockets.map((socket) => socket.waitForClose()));
});

test("RECONNECT_SOON: the old socket closing while the next one opens: the next one takes over, one onReconnect", async (t) => {
  reconnectWith(t, { initialDelayMs: 60_000, maxDelayMs: 60_000 });
  let release;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const {
    server: s,
    ubik,
    sockets,
    websockets,
  } = await server({
    open: async (_, n) => {
      if (n === 1) {
        await held;
      }
      return "open";
    },
    script: (socket, n) => {
      if (n === 0) {
        reconnectSoon(socket);
        setTimeout(() => {
          socket.close();
          setTimeout(release, 50);
        }, 50);
      }
    },
  });
  t.after(() => s.close());
  let reconnects = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => reconnects++,
  });
  await until(() => reconnects === 1);
  await sleep(50);
  assert.equal(websockets().length, 2);
  subscription.close();
  await sockets[1].waitForClose();
});

test("an unknown message type is skipped: the subscription goes on", async (t) => {
  const { server: s, ubik } = await server({
    script: (socket) => {
      socket.sendMessage("SOMETHING_NEW", { x: 1 });
      socket.sendMessage("DATA", { ok: true });
    },
  });
  t.after(() => s.close());
  const updates = [];
  const subscription = await ubik.storage().subscribe("f1", { onUpdate: (u) => updates.push(u) });
  await until(() => updates.length === 1);
  subscription.close();
  assert.deepEqual(updates, [{ ok: true }]);
});

/** An opening the server never answers, until release(). */
function held() {
  let release;
  const answer = new Promise((resolve) => {
    release = resolve;
  });
  return { answer, release: (status) => release(status) };
}

test("an opening the server never answers fails after openingTimeoutMs; the next one opens", async (t) => {
  reconnectWith(t, { openingTimeoutMs: 100 });
  const {
    server: s,
    ubik,
    websockets,
  } = await server({
    open: (_, n) => (n === 0 ? new Promise(() => {}) : "open"),
  });
  t.after(() => s.close());
  const started = Date.now();
  const subscription = await ubik.storage().subscribe("f1", { onUpdate() {} });
  subscription.close();
  assert.equal(websockets().length, 2);
  assert.ok(Date.now() - started < 2_000);
});

test("RECONNECT_SOON: a next opening the server never answers falls back when the old one closes", async (t) => {
  reconnectWith(t, { openingTimeoutMs: 100 });
  const {
    server: s,
    ubik,
    websockets,
  } = await server({
    open: (_, n) => (n === 1 ? new Promise(() => {}) : "open"),
    script: (socket, n) => {
      if (n === 0) {
        reconnectSoon(socket);
        setTimeout(() => socket.close(), 300);
      }
    },
  });
  t.after(() => s.close());
  let reconnects = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => reconnects++,
  });
  await until(() => reconnects === 1);
  subscription.close();
  assert.equal(websockets().length, 3);
});

test("RECONNECT_SOON: the old socket closes, then the next opening is refused: it reconnects", async (t) => {
  reconnectWith(t);
  const next = held();
  const {
    server: s,
    ubik,
    sockets,
    websockets,
  } = await server({
    open: (_, n) => (n === 1 ? next.answer : "open"),
    script: (socket, n) => {
      if (n === 0) {
        reconnectSoon(socket);
        setTimeout(() => socket.close(), 30);
      }
    },
  });
  t.after(() => s.close());
  let reconnects = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => reconnects++,
    onError: (e) => assert.fail(`onError: ${e}`),
  });
  await sockets[0].waitForClose();
  await sleep(30);
  next.release(502);
  await until(() => reconnects === 1);
  subscription.close();
  assert.equal(websockets().length, 3);
});

test("RECONNECT_SOON: close() while the next opening is held closes that socket", async (t) => {
  reconnectWith(t);
  // A plugged client: Node's WebSocket keeps a closed CONNECTING socket's
  // TCP connection until the server answers, so the server can't see it.
  const sockets = [];
  const webSocketClient = {
    open() {
      const socket = new HeldSocket();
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
  const opening = ubik.storage().subscribe("f1", { onUpdate() {} });
  await until(() => sockets.length === 1);
  sockets[0].open();
  const subscription = await opening;
  sockets[0].message("RECONNECT_SOON", { close_in_ms: 30_000 });
  await until(() => sockets.length === 2);
  subscription.close();
  assert.equal(sockets[1].closeCalls, 1, "the held next socket was closed");
  assert.equal(sockets[0].closeCalls, 1);
});

/** A client socket that opens only when told to. */
class HeldSocket {
  readyState = 0;
  closeCalls = 0;
  #listeners = {};
  addEventListener(type, listener) {
    this.#listeners[type] = [...(this.#listeners[type] ?? []), listener];
  }
  #emit(type, event) {
    for (const listener of this.#listeners[type] ?? []) {
      listener(event);
    }
  }
  open() {
    this.readyState = 1;
    this.#emit("open", {});
  }
  message(type, data) {
    const data_base64 = Buffer.from(JSON.stringify(data)).toString("base64");
    this.#emit("message", { data: JSON.stringify({ type, data_base64 }) });
  }
  send() {}
  close() {
    this.closeCalls++;
    this.readyState = 3;
  }
}

test("RECONNECT_SOON twice during one swap: one next socket, 2 openings in all", async (t) => {
  reconnectWith(t);
  const next = held();
  const {
    server: s,
    ubik,
    websockets,
  } = await server({
    open: (_, n) => (n === 1 ? next.answer : "open"),
    script: (socket, n) => {
      if (n === 0) {
        reconnectSoon(socket);
        setTimeout(() => reconnectSoon(socket), 30);
      }
    },
  });
  t.after(() => s.close());
  let reconnects = 0;
  const subscription = await ubik.storage().subscribe("f1", {
    onUpdate() {},
    onReconnect: () => reconnects++,
  });
  await sleep(100);
  next.release("open");
  await sleep(100);
  subscription.close();
  assert.equal(websockets().length, 2);
  assert.equal(reconnects, 0);
});

test("asked why with a token the AuthClient refuses (UBIKError 400): stops with that 400", async (t) => {
  reconnectWith(t);
  const { server: s } = await server({
    open: (_, n) => (n === 0 ? "open" : 502),
    script: (socket, n) => n === 0 && socket.close(),
  });
  t.after(() => s.close());
  let calls = 0;
  const authClient = {
    async getAccessToken() {
      calls++;
      // The token for each opening works; the one for each GET asking why is refused.
      if (calls >= 3 && calls % 2 === 1) {
        // The same text as the websocket library's 400, which means "would open" for the route.
        throw new UBIKError("Bad Request", 400, "");
      }
      return "t";
    },
  };
  const ubik = new UBIK({ orgId: ORG, authClient, host: s.host });
  const errors = [];
  await ubik.storage().subscribe("f1", { onUpdate() {}, onError: (e) => errors.push(e) });
  await until(() => errors.length === 1);
  assert.equal(errors[0].statusCode, 400);
  assert.equal(calls, 3);
});

test("a 429 on the first opening keeps the normal curve, then rejects with the 429", async (t) => {
  const delays = [];
  reconnectWith(t, {
    initialDelayMs: 1_000,
    maxDelayMs: 60_000,
    random: () => 0.5,
    now: () => 0,
    pause: async (ms) => {
      delays.push(ms);
    },
  });
  const { server: s, ubik } = await server({ open: () => 502, ask: () => 429 });
  t.after(() => s.close());
  await assert.rejects(
    ubik.storage().subscribe("f1", { onUpdate() {} }),
    (e) => e instanceof UBIKError && e.statusCode === 429,
  );
  assert.deepEqual(delays, [0, 1_000, 1_500]);
});

test("an abort during the first opening, with a client that never fires close: subscribe() rejects with the signal's reason", async (t) => {
  reconnectWith(t);
  const sockets = [];
  const webSocketClient = {
    open() {
      const socket = new HeldSocket();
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
  const controller = new AbortController();
  const opening = ubik.storage().subscribe("f1", { onUpdate() {}, signal: controller.signal });
  await until(() => sockets.length === 1);
  const reason = new Error("the caller gave up");
  controller.abort(reason);
  const outcome = await Promise.race([
    opening.then(
      () => "resolved",
      (e) => e,
    ),
    sleep(1_000).then(() => "hung"),
  ]);
  assert.equal(outcome, reason);
  assert.equal(sockets[0].closeCalls, 1);
});

test("openings that all time out: the error names the route and says how many timed out", async (t) => {
  reconnectWith(t, { openingTimeoutMs: 50 });
  const { server: s, ubik } = await server({ open: () => new Promise(() => {}) });
  t.after(() => s.close());
  await assert.rejects(
    ubik.storage().subscribe("f1", { onUpdate() {} }),
    (e) =>
      e instanceof ConnectionError &&
      e.message.includes("/api/v1/storage/file/f1/subscribe") &&
      /3 openings failed, 3 of them timed out after 50 ms/.test(e.message),
  );
});
