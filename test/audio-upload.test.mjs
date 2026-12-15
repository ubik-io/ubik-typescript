// ubik.audio().upload() and the subscribe websockets, against a local HTTP
// and websocket server standing in for the files and audio files routes:
// every step's success and failure, 410 and 500 openings, PING/PONG, a
// socket that closes, abort, timeout, and the token never in a URL.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AudioFiles,
  ConnectionError,
  FileStatusError,
  NotFoundError,
  UBIK,
  UBIKError,
} from "@ubik-io/ubik";
import {
  AUDIO_ID,
  AUDIO_SUBSCRIBE,
  CONTENT,
  CONVERTED,
  FILE_ID,
  fakeUBIK,
  fileDescriptor,
  ORG,
  reconnectWith,
  STORAGE_SUBSCRIBE,
} from "./fake-ubik.mjs";
import { FakeAuthClient } from "./helpers.mjs";
import { startServer } from "./websocket-server.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** "METHOD path" of each request, websocket openings as "WS path". */
function steps(server) {
  return server.requests.map(
    (r) => `${r.kind === "websocket" ? "WS" : r.method} ${r.url.split("?")[0]}`,
  );
}

async function allClosed(sockets) {
  await Promise.all([...sockets.storage, ...sockets.audio].map((s) => s.waitForClose()));
}

test("upload: adds, follows before uploading, uploads, waits DONE, converts, waits DONE, returns the converted file", async (t) => {
  const { ubik, server, authClient, sockets } = await fakeUBIK();
  t.after(() => server.close());

  const converted = await ubik.audio().upload(CONTENT, { filename: "Main menu greeting.mp3" });
  assert.deepEqual(converted, CONVERTED);
  assert.deepEqual(steps(server), [
    "POST /api/v1/storage/file",
    `WS ${STORAGE_SUBSCRIBE}`,
    `GET ${STORAGE_SUBSCRIBE}`,
    "POST /api/v1/storage/upload",
    "POST /api/v1/audio/file",
    `WS ${AUDIO_SUBSCRIBE}`,
    `GET ${AUDIO_SUBSCRIBE}`,
    `GET /api/v1/storage/file/${AUDIO_ID}`,
  ]);
  const [add, storageSocket, , upload, addAudio, audioSocket] = server.requests;
  assert.deepEqual(JSON.parse(add.body), {
    filename: "Main menu greeting.mp3",
    context: "AUDIO_FILE",
    org_id: ORG,
  });
  assert.equal(storageSocket.url, `${STORAGE_SUBSCRIBE}?org_id=${ORG}`);
  assert.equal(audioSocket.url, `${AUDIO_SUBSCRIBE}?org_id=${ORG}`);
  for (const socket of [storageSocket, audioSocket]) {
    assert.match(socket.headers.authorization, /^Bearer token-\d+$/);
    assert.match(socket.headers["user-agent"], /^ubik-typescript\//);
    assert.equal(socket.headers.origin, undefined);
  }
  assert.equal(upload.headers.fileid, FILE_ID);
  assert.equal(upload.headers.orgid, ORG);
  const boundary = /^multipart\/form-data; boundary=(.+)$/.exec(upload.headers["content-type"])[1];
  const body = upload.body;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="file"\r\nContent-Type: application/octet-stream\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  assert.deepEqual(body, Buffer.concat([head, Buffer.from(CONTENT), tail]));
  assert.deepEqual(JSON.parse(addAudio.body), { file_id: FILE_ID, org_id: ORG });
  // Every call asks for the member scope only.
  assert.ok(authClient.calls.every((scopes) => scopes.join() === `login:${ORG}:rw`));
  await allClosed(sockets);
});

test("the token is never in a URL: only in the Authorization header", async (t) => {
  reconnectWith(t);
  const { ubik, server, authClient } = await fakeUBIK({
    // A refused opening asked again, a socket that closes: every path that opens again.
    storageOpen: [503, "open"],
    storageAsk: [503, 400],
    conversionStatuses: [["NEW", "CLOSE"], ["DONE"]],
  });
  t.after(() => server.close());
  assert.deepEqual(await ubik.audio().upload(CONTENT, { filename: "x.mp3" }), CONVERTED);
  assert.equal(steps(server).filter((s) => s.startsWith("WS ")).length, 4);
  const tokens = Array.from({ length: authClient.count }, (_, i) => `token-${i + 1}`);
  assert.ok(tokens.length >= 4);
  for (const request of server.requests) {
    for (const token of tokens) {
      assert.ok(!request.url.includes(token), `${request.url} holds a token`);
    }
    assert.ok(!request.url.includes("access_token"), `${request.url} names access_token`);
    assert.match(request.headers.authorization, /^Bearer token-\d+$/);
  }
});

test("PING gets a PONG with the same data_base64", async (t) => {
  const { ubik, server, pongs } = await fakeUBIK({
    fileStatuses: ["SCANNING", "PING", "DONE"],
  });
  t.after(() => server.close());
  await ubik.audio().upload(CONTENT, { filename: "x.mp3" });
  assert.deepEqual(
    pongs.map((p) => JSON.parse(p)),
    [
      {
        type: "PONG",
        data_base64: Buffer.from(JSON.stringify({ id: "ping-1" })).toString("base64"),
      },
    ],
  );
});

test("a file status that fails (FAILED_ANTIVIRUS) is a FileStatusError naming it; nothing is converted", async (t) => {
  const { ubik, server, sockets } = await fakeUBIK({
    fileStatuses: ["SCANNING", "FAILED_ANTIVIRUS"],
  });
  t.after(() => server.close());
  await assert.rejects(
    ubik.audio().upload(CONTENT, { filename: "x.mp3" }),
    (error) =>
      error instanceof FileStatusError &&
      error instanceof UBIKError &&
      error.status === "FAILED_ANTIVIRUS" &&
      error.fileId === FILE_ID &&
      // A websocket message gave the status: the socket's 101, never 0.
      error.statusCode === 101 &&
      /FAILED_ANTIVIRUS/.test(error.message),
  );
  assert.ok(!steps(server).includes("POST /api/v1/audio/file"));
  await allClosed(sockets);
});

test("a file put back after a refused body (UPLOADING, WAITING_FOR_UPLOAD) is still in progress", async (t) => {
  const { ubik, server } = await fakeUBIK({
    fileStatuses: ["UPLOADING", "WAITING_FOR_UPLOAD", "SCANNING", "DONE"],
  });
  t.after(() => server.close());
  assert.deepEqual(await ubik.audio().upload(CONTENT, { filename: "x.mp3" }), CONVERTED);
});

test("the file's socket refused with 410 (already DONE): the file is read, and the upload goes on", async (t) => {
  const { ubik, server } = await fakeUBIK({
    storageOpen: [410],
    storageAsk: [410],
    fileStatuses: [],
  });
  t.after(() => server.close());
  assert.deepEqual(await ubik.audio().upload(CONTENT, { filename: "x.mp3" }), CONVERTED);
  assert.deepEqual(steps(server).slice(0, 5), [
    "POST /api/v1/storage/file",
    `WS ${STORAGE_SUBSCRIBE}`,
    `GET ${STORAGE_SUBSCRIBE}`,
    `GET /api/v1/storage/file/${FILE_ID}`,
    "POST /api/v1/storage/upload",
  ]);
});

test("the file's socket refused with 410 for a DELETED file is a FileStatusError DELETED", async (t) => {
  const { ubik, server } = await fakeUBIK({
    storageOpen: [410],
    storageAsk: [410],
    fileGet: { status: 200, body: fileDescriptor(FILE_ID, "DELETED") },
  });
  t.after(() => server.close());
  await assert.rejects(
    ubik.audio().upload(CONTENT, { filename: "x.mp3" }),
    (error) =>
      error instanceof FileStatusError &&
      error.status === "DELETED" &&
      // The file's read gave the status.
      error.statusCode === 200 &&
      error.requestId === "",
  );
});

test("the file's socket refused with 500 (already failed): the file's status names the failure", async (t) => {
  const { ubik, server } = await fakeUBIK({
    storageOpen: [500],
    storageAsk: [500],
    fileGet: { status: 200, body: fileDescriptor(FILE_ID, "FAILED_STORAGE_UPLOAD") },
  });
  t.after(() => server.close());
  await assert.rejects(
    ubik.audio().upload(CONTENT, { filename: "x.mp3" }),
    (error) =>
      error instanceof FileStatusError &&
      error.status === "FAILED_STORAGE_UPLOAD" &&
      // The file's read gave the status; the 500's request id stays.
      error.statusCode === 200 &&
      error.requestId !== "",
  );
});

test("the file's socket refused with 500 for a file still in progress is the server error itself", async (t) => {
  const { ubik, server } = await fakeUBIK({
    storageOpen: [500],
    storageAsk: [500],
    fileGet: { status: 200, body: fileDescriptor(FILE_ID, "SCANNING") },
  });
  t.after(() => server.close());
  await assert.rejects(
    ubik.audio().upload(CONTENT, { filename: "x.mp3" }),
    (error) =>
      !(error instanceof FileStatusError) && error instanceof UBIKError && error.statusCode === 500,
  );
});

test("the file's socket refused with 404 is a NotFoundError", async (t) => {
  const { ubik, server } = await fakeUBIK({ storageOpen: [404], storageAsk: [404] });
  t.after(() => server.close());
  await assert.rejects(ubik.audio().upload(CONTENT, { filename: "x.mp3" }), NotFoundError);
});

test("an upload refused (413) rejects with its UBIKError and closes the file's socket", async (t) => {
  const { ubik, server, sockets } = await fakeUBIK({ uploadStatus: 413 });
  t.after(() => server.close());
  await assert.rejects(
    ubik.audio().upload(CONTENT, { filename: "x.mp3" }),
    (error) =>
      error instanceof UBIKError && error.statusCode === 413 && error.message === "file too large",
  );
  assert.equal(sockets.storage.length, 1);
  await allClosed(sockets);
});

test("a conversion that fails (CONVERSION_ERROR) is a FileStatusError on the converted audio file", async (t) => {
  const { ubik, server, sockets } = await fakeUBIK({
    conversionStatuses: ["NEW", "CONVERTING_AUDIO", "CONVERSION_ERROR"],
  });
  t.after(() => server.close());
  await assert.rejects(
    ubik.audio().upload(CONTENT, { filename: "x.mp3" }),
    (error) =>
      error instanceof FileStatusError &&
      error.status === "CONVERSION_ERROR" &&
      error.fileId === AUDIO_ID &&
      error.statusCode === 101,
  );
  await allClosed(sockets);
});

test("the conversion's socket refused with 410 (already DONE): the converted file is returned", async (t) => {
  const { ubik, server } = await fakeUBIK({ audioOpen: [410], audioAsk: [410] });
  t.after(() => server.close());
  assert.deepEqual(await ubik.audio().upload(CONTENT, { filename: "x.mp3" }), CONVERTED);
  assert.deepEqual(steps(server).slice(-3), [
    `WS ${AUDIO_SUBSCRIBE}`,
    `GET ${AUDIO_SUBSCRIBE}`,
    `GET /api/v1/storage/file/${AUDIO_ID}`,
  ]);
});

test("the conversion's socket refused with 500 is a FileStatusError without a status", async (t) => {
  const { ubik, server } = await fakeUBIK({ audioOpen: [500], audioAsk: [500] });
  t.after(() => server.close());
  await assert.rejects(
    ubik.audio().upload(CONTENT, { filename: "x.mp3" }),
    (error) =>
      error instanceof FileStatusError &&
      error.status === "" &&
      error.fileId === AUDIO_ID &&
      error.statusCode === 500 &&
      /send file_id f1/.test(error.message),
  );
});

test("DONE reached before the conversion's socket listened: asked again once open, 410 ends the wait", async (t) => {
  const { ubik, server, sockets } = await fakeUBIK({ audioAsk: [410], conversionStatuses: [] });
  t.after(() => server.close());
  assert.deepEqual(await ubik.audio().upload(CONTENT, { filename: "x.mp3" }), CONVERTED);
  await allClosed(sockets);
});

test("a converted audio file already DONE (the same file sent again) needs no wait", async (t) => {
  const { ubik, server } = await fakeUBIK({
    addAudioAnswer: fileDescriptor(AUDIO_ID, "DONE"),
  });
  t.after(() => server.close());
  assert.deepEqual(await ubik.audio().upload(CONTENT, { filename: "x.mp3" }), CONVERTED);
  assert.ok(!steps(server).includes(`WS ${AUDIO_SUBSCRIBE}`));
});

test("a socket the server closes is opened again; the route is asked again, then DONE comes", async (t) => {
  reconnectWith(t);
  const { ubik, server } = await fakeUBIK({
    conversionStatuses: [
      ["NEW", "CLOSE"],
      ["UPLOADING_CONVERTED", "DONE"],
    ],
  });
  t.after(() => server.close());
  assert.deepEqual(await ubik.audio().upload(CONTENT, { filename: "x.mp3" }), CONVERTED);
  assert.deepEqual(steps(server).slice(5), [
    `WS ${AUDIO_SUBSCRIBE}`,
    `GET ${AUDIO_SUBSCRIBE}`,
    `WS ${AUDIO_SUBSCRIBE}`,
    `GET ${AUDIO_SUBSCRIBE}`,
    `GET /api/v1/storage/file/${AUDIO_ID}`,
  ]);
});

test("a socket that keeps closing is opened again for as long as it takes (7 times), then DONE comes", async (t) => {
  reconnectWith(t);
  const closing = Array.from({ length: 7 }, () => ["CLOSE"]);
  const { ubik, server } = await fakeUBIK({ conversionStatuses: [...closing, ["DONE"]] });
  t.after(() => server.close());
  assert.deepEqual(await ubik.audio().upload(CONTENT, { filename: "x.mp3" }), CONVERTED);
  assert.equal(steps(server).filter((s) => s === `WS ${AUDIO_SUBSCRIBE}`).length, 8);
});

test("a conversion's reconnection refused with 410 (DONE meanwhile): the converted file is returned", async (t) => {
  reconnectWith(t);
  const { ubik, server } = await fakeUBIK({
    conversionStatuses: [["NEW", "CLOSE"]],
    audioOpen: ["open", 410],
    // The check once open: it would open (400); the refused reconnection: 410.
    audioAsk: [400, 410],
  });
  t.after(() => server.close());
  assert.deepEqual(await ubik.audio().upload(CONTENT, { filename: "x.mp3" }), CONVERTED);
});

test("a file's reconnection refused with 404 rejects with the NotFoundError", async (t) => {
  reconnectWith(t);
  const { ubik, server } = await fakeUBIK({
    storageOnOpen: [["CLOSE"], []],
    storageOpen: ["open", 404],
    storageAsk: [400, 404],
    hold: { "POST /api/v1/storage/upload": () => sleep(100) },
  });
  t.after(() => server.close());
  await assert.rejects(ubik.audio().upload(CONTENT, { filename: "x.mp3" }), NotFoundError);
});

test("abort while waiting for the conversion rejects with the signal's reason and closes the socket", async (t) => {
  const { ubik, server, sockets } = await fakeUBIK({ conversionStatuses: ["NEW"] });
  t.after(() => server.close());
  const controller = new AbortController();
  const upload = ubik.audio().upload(CONTENT, { filename: "x.mp3", signal: controller.signal });
  while (sockets.audio.length === 0) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const reason = new Error("stop");
  controller.abort(reason);
  await assert.rejects(upload, (error) => error === reason);
  await allClosed(sockets);
});

test("a signal already aborted rejects before any request", async (t) => {
  const { ubik, server } = await fakeUBIK();
  t.after(() => server.close());
  await assert.rejects(
    ubik.audio().upload(CONTENT, { filename: "x.mp3", signal: AbortSignal.abort() }),
    (error) => error.name === "AbortError",
  );
  assert.equal(server.requests.length, 0);
});

test("abort during the upload request cancels it", async (t) => {
  const controller = new AbortController();
  const reason = new Error("stop");
  const server = await startServer({
    onRequest: async (request) => {
      const path = request.url.split("?")[0];
      if (path === "/api/v1/storage/file") {
        return { status: 201, body: JSON.stringify(fileDescriptor(FILE_ID, "WAITING_FOR_UPLOAD")) };
      }
      if (path === STORAGE_SUBSCRIBE) {
        return { status: 400, body: "Bad Request\n" };
      }
      // The upload: aborted while the server holds it.
      controller.abort(reason);
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      return { status: 200 };
    },
    onUpgrade: () => "open",
    onSocket: () => {},
  });
  t.after(() => server.close());
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), host: server.host });
  const started = Date.now();
  await assert.rejects(
    ubik.audio().upload(CONTENT, { filename: "x.mp3", signal: controller.signal }),
    (error) => error === reason,
  );
  assert.ok(Date.now() - started < 1_500, "the upload request wasn't cancelled");
});

test("timeoutMs: no final status in time is a ConnectionError naming the step", async (t) => {
  const { ubik, server, sockets } = await fakeUBIK({ conversionStatuses: ["NEW"] });
  t.after(() => server.close());
  await assert.rejects(
    ubik.audio().upload(CONTENT, { filename: "x.mp3", timeoutMs: 400 }),
    (error) =>
      error instanceof ConnectionError &&
      error.statusCode === 0 &&
      /timed out after 400 ms, waiting for the conversion of audio file a1/.test(error.message),
  );
  await allClosed(sockets);
});

test("the default timeout is 1 hour, the services' own job limit", () => {
  assert.equal(AudioFiles.DEFAULT_UPLOAD_TIMEOUT_MS, 3_600_000);
});

test("upload: filename, content and timeoutMs are checked before any request", async (t) => {
  const { ubik, server } = await fakeUBIK();
  t.after(() => server.close());
  for (const filename of [undefined, "", "  \u0001"]) {
    await assert.rejects(ubik.audio().upload(CONTENT, { filename }), /filename is required/);
  }
  await assert.rejects(ubik.audio().upload("text", { filename: "x" }), /Uint8Array/);
  for (const timeoutMs of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(ubik.audio().upload(CONTENT, { filename: "x", timeoutMs }), /timeoutMs/);
  }
  assert.equal(server.requests.length, 0);
});

test("a websocket opening refused with 401: the plain GET gets a new token, then the socket opens with it", async (t) => {
  reconnectWith(t);
  let firstToken;
  const { ubik, server, authClient } = await fakeUBIK({
    // The first token is refused (Node 26's websocket sends a refused 401
    // opening twice, with the same token; Node 22's once).
    storageOpen: (request) => {
      firstToken ??= request.headers.authorization;
      return request.headers.authorization === firstToken ? 401 : "open";
    },
    storageAsk: [401, 400],
  });
  t.after(() => server.close());
  assert.deepEqual(await ubik.audio().upload(CONTENT, { filename: "x.mp3" }), CONVERTED);
  const storage = server.requests.filter((r) => r.url.startsWith(STORAGE_SUBSCRIBE));
  const refused = storage.filter((r) => r.headers.authorization === firstToken);
  assert.ok(refused.length >= 1 && refused.every((r) => r.kind === "websocket"));
  assert.deepEqual(
    storage.slice(refused.length).map((r) => r.kind),
    ["http", "http", "websocket", "http"],
  );
  assert.equal(authClient.invalidated.length, 1);
  assert.notEqual(storage.at(-2).headers.authorization, firstToken);
});

test("in a browser (no Node websocket), following a status is refused, the token never in a URL", async (t) => {
  const { ubik, server } = await fakeUBIK();
  t.after(() => server.close());
  const original = globalThis.WebSocket;
  globalThis.WebSocket = undefined;
  t.after(() => {
    globalThis.WebSocket = original;
  });
  await assert.rejects(
    ubik.storage().subscribe(FILE_ID, { onUpdate() {} }),
    (error) => error instanceof UBIKError && /needs Node 22.3 or later/.test(error.message),
  );
  assert.equal(server.requests.length, 0);
});

test("a failed opening is tried again on the backoff curve, not at once", async (t) => {
  const settings = reconnectWith(t, { initialDelayMs: 200, maxDelayMs: 1_000 });
  const openings = [];
  const answers = [503, 503, "open"];
  const { ubik, server } = await fakeUBIK({
    storageOpen: () => {
      openings.push(Date.now());
      return answers.shift() ?? "open";
    },
    storageAsk: [503, 503, 400],
  });
  t.after(() => server.close());
  assert.deepEqual(await ubik.audio().upload(CONTENT, { filename: "x.mp3" }), CONVERTED);
  assert.ok(openings.length >= 3);
  // At least half of each base delay (the jitter is ±50%): 200 ms, then 300 ms.
  const bases = [settings.initialDelayMs, settings.initialDelayMs * settings.backoffFactor];
  for (let i = 1; i < 3; i++) {
    const gap = openings[i] - openings[i - 1];
    assert.ok(gap >= bases[i - 1] / 2 - 20, `attempt ${i + 1} came after ${gap} ms`);
  }
});

for (const [name, options, check] of [
  ["404", { storageOpen: [404], storageAsk: [404] }, (e) => e instanceof NotFoundError],
  ["401, twice", { storageOpen: [401], storageAsk: [401] }, (e) => e.statusCode === 401],
  ["403", { storageOpen: [403], storageAsk: [403] }, (e) => e.statusCode === 403],
  [
    "a failure 3 times while the route would open",
    { storageOpen: [502], storageAsk: [400] },
    (e) => e instanceof ConnectionError,
  ],
]) {
  test(`the file's first opening refused (${name}): upload() rejects before sending the content`, async (t) => {
    reconnectWith(t);
    const { ubik, server } = await fakeUBIK(options);
    t.after(() => server.close());
    await assert.rejects(ubik.audio().upload(CONTENT, { filename: "x.mp3" }), check);
    assert.ok(!steps(server).includes("POST /api/v1/storage/upload"), "the content was sent");
  });
}

test("the check once open is cancelled when the wait ends: no request outlives upload()", async (t) => {
  let aborted = false;
  const { ubik, server } = await fakeUBIK({
    hold: {
      [`GET ${STORAGE_SUBSCRIBE}`]: (request) =>
        new Promise((resolve) => {
          const timer = setTimeout(resolve, 3_000);
          request.socket.on("close", () => {
            aborted = true;
            clearTimeout(timer);
            resolve();
          });
        }),
    },
  });
  t.after(() => server.close());
  assert.deepEqual(await ubik.audio().upload(CONTENT, { filename: "x.mp3" }), CONVERTED);
  await sleep(100);
  assert.ok(aborted, "the file's check was still running");
});
