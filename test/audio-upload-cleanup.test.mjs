// ubik.audio().upload() leaves nothing behind and stops at once: no websocket
// outlives the call, and an abort reaches every request it sends.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AUDIO_ID, CONTENT, fakeUBIK, STORAGE_SUBSCRIBE } from "./fake-ubik.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** How many live handles of each kind the process holds. */
function handles() {
  const counts = {};
  for (const kind of process.getActiveResourcesInfo()) {
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return counts;
}

test("a file socket dropped, then the upload failing: no socket is opened again, none stays open", async () => {
  const before = handles();
  const { ubik, server, sockets } = await fakeUBIK({
    // The file socket closes at once: upload() waits to open it again...
    storageOnOpen: ["CLOSE"],
    // ...while the upload fails, during that wait.
    hold: { "POST /api/v1/storage/upload": () => sleep(100) },
    uploadStatus: 413,
  });
  await assert.rejects(
    ubik.audio().upload(CONTENT, { filename: "x.mp3" }),
    (error) => error.statusCode === 413,
  );
  // Longer than the wait before opening again.
  await sleep(1_500);
  const openings = server.requests.filter(
    (r) => r.kind === "websocket" && r.url.startsWith(STORAGE_SUBSCRIBE),
  );
  assert.equal(openings.length, 1, "a file socket was opened after upload() returned");
  await Promise.all(sockets.storage.map((s) => s.waitForClose()));
  await server.close();
  await sleep(50);
  const after = handles();
  for (const kind of ["TCPSocketWrap", "Timeout"]) {
    assert.ok(
      (after[kind] ?? 0) <= (before[kind] ?? 0),
      `${kind}: ${after[kind]} live after, ${before[kind] ?? 0} before`,
    );
  }
});

test("abort during POST /api/v1/audio/file rejects at once with the signal's reason", async (t) => {
  const controller = new AbortController();
  const reason = new Error("stop");
  const { ubik, server } = await fakeUBIK({
    hold: {
      "POST /api/v1/audio/file": async () => {
        controller.abort(reason);
        await sleep(2_000);
      },
    },
  });
  t.after(() => server.close());
  const started = Date.now();
  await assert.rejects(
    ubik.audio().upload(CONTENT, { filename: "x.mp3", signal: controller.signal }),
    (error) => error === reason,
  );
  assert.ok(Date.now() - started < 1_500, "the convert request wasn't cancelled");
});

test("abort during the last get never returns the converted file", async (t) => {
  const controller = new AbortController();
  const reason = new Error("stop");
  const { ubik, server } = await fakeUBIK({
    hold: {
      [`GET /api/v1/storage/file/${AUDIO_ID}`]: async () => {
        controller.abort(reason);
        await sleep(300);
      },
    },
  });
  t.after(() => server.close());
  const started = Date.now();
  await assert.rejects(
    ubik.audio().upload(CONTENT, { filename: "x.mp3", signal: controller.signal }),
    (error) => error === reason,
  );
  assert.ok(Date.now() - started < 300 + 200, "the get wasn't cancelled");
});
