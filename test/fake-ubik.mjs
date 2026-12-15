// A local server playing the files and audio files routes, for the tests of
// ubik.audio().upload().
import { UBIK } from "@ubik-io/ubik";
// Internal, not exported by the package: the same module the package loads.
import { reconnectSettings } from "../dist/esm/internal/subscription.js";
import { FakeAuthClient } from "./helpers.mjs";
import { startServer } from "./websocket-server.mjs";

export const ORG = "org-1";
export const FILE_ID = "f1";
export const AUDIO_ID = "a1";
export const CONTENT = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x00, 0xff, 0x0d, 0x0a]);

export function fileDescriptor(id, status, extra = {}) {
  return {
    id,
    owner_email: "key-1",
    org_id: ORG,
    filename: "Main menu greeting.mp3",
    context: "AUDIO_FILE",
    share_with_scope_list: [`login:${ORG}:rw`],
    share_with_user_id_list: null,
    creation_timestamp_milli: 1793628900000,
    status,
    size_in_bytes: 0,
    sha256_sum: "",
    metadata: "",
    ...extra,
  };
}

export const CONVERTED = {
  ...fileDescriptor(AUDIO_ID, "DONE"),
  filename: "Main menu greeting.wav",
  context: "AUDIO_FILE_CONVERTED",
  size_in_bytes: 2880044,
  download_url: "https://storage.example/a1",
};
delete CONVERTED.sha256_sum;
delete CONVERTED.metadata;

export const STORAGE_SUBSCRIBE = `/api/v1/storage/file/${FILE_ID}/subscribe`;
export const AUDIO_SUBSCRIBE = `/api/v1/audio/file/${AUDIO_ID}/subscribe`;

/**
 * A server playing the files and audio files routes. Each option changes one
 * step; by default every step succeeds:
 * - fileStatuses / conversionStatuses: what each socket sends, in order
 *   (after the upload for the file; once opened for the conversion). A
 *   "PING" entry sends a PING; "CLOSE" closes the socket. conversionStatuses
 *   may be a list per socket, in turn.
 * - storageOpen / audioOpen: the answer to each websocket opening, in turn
 *   ("open", or a status); the last one repeats. storageOpen may be a
 *   function of the request instead.
 * - storageAsk / audioAsk: the answer to each plain GET of the subscribe
 *   route, in turn (400: it would open); the last one repeats.
 * - uploadStatus, fileGet: the upload's answer, the file's get.
 * - storageOnOpen: what each file socket sends once open, before the upload
 *   (e.g. ["CLOSE"]); may be a list per socket, in turn.
 * - hold: "METHOD path" → an async function awaited before that request is
 *   answered (to abort meanwhile, or delay it).
 */
export async function fakeUBIK(options = {}) {
  const o = {
    fileStatuses: ["SCANNING", "TRANSFERRING_TO_STORAGE", "DONE"],
    conversionStatuses: [
      "NEW",
      "DOWNLOADING_ORIGINAL",
      "CONVERTING_AUDIO",
      "UPLOADING_CONVERTED",
      "DONE",
    ],
    storageOpen: ["open"],
    audioOpen: ["open"],
    storageAsk: [400],
    audioAsk: [400],
    uploadStatus: 200,
    fileGet: { status: 200, body: fileDescriptor(FILE_ID, "DONE") },
    addAudioAnswer: fileDescriptor(AUDIO_ID, "WAITING_FOR_UPLOAD"),
    storageOnOpen: [],
    hold: {},
    ...options,
  };
  const turn = (list) => (list.length > 1 ? list.shift() : list[0]);
  const sockets = { storage: [], audio: [] };
  const pongs = [];
  const play = async (socket, statuses, wrap) => {
    for (const status of statuses) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (status === "PING") {
        socket.sendMessage("PING", { id: "ping-1" });
        const received = await socket.waitForMessages(pongs.length + 1);
        pongs.push(received.at(-1));
      } else if (status === "CLOSE") {
        socket.close();
        return;
      } else {
        socket.sendMessage("DATA", wrap(status));
      }
    }
  };
  const fileUpdate = (status) => ({
    request_id: "r1",
    issuer_email: "",
    file: fileDescriptor(FILE_ID, status),
  });
  const conversionUpdate = (status) => ({
    request_id: "r2",
    issuer_email: "",
    original_file: { id: FILE_ID },
    audio_file: { id: AUDIO_ID, org_id: ORG },
    status,
  });
  const text = (status, body = "") => ({ status, body });
  const json = (status, value) => ({ status, body: JSON.stringify(value) });
  const server = await startServer({
    onRequest: async (request) => {
      const path = request.url.split("?")[0];
      await o.hold[`${request.method} ${path}`]?.(request);
      if (request.method === "POST" && path === "/api/v1/storage/file") {
        return json(201, fileDescriptor(FILE_ID, "WAITING_FOR_UPLOAD"));
      }
      if (request.method === "GET" && path === STORAGE_SUBSCRIBE) {
        const status = turn(o.storageAsk);
        return text(status, status === 400 ? "Bad Request\n" : "");
      }
      if (request.method === "POST" && path === "/api/v1/storage/upload") {
        if (o.uploadStatus === 200) {
          const socket = sockets.storage.at(-1);
          if (socket !== undefined) {
            play(socket, o.fileStatuses, fileUpdate);
          }
        }
        return text(o.uploadStatus, o.uploadStatus === 413 ? "file too large" : "");
      }
      if (request.method === "GET" && path === `/api/v1/storage/file/${FILE_ID}`) {
        return json(o.fileGet.status, o.fileGet.body);
      }
      if (request.method === "POST" && path === "/api/v1/audio/file") {
        return json(201, o.addAudioAnswer);
      }
      if (request.method === "GET" && path === AUDIO_SUBSCRIBE) {
        const status = turn(o.audioAsk);
        return text(status, status === 400 ? "Bad Request\n" : "");
      }
      if (request.method === "GET" && path === `/api/v1/storage/file/${AUDIO_ID}`) {
        return json(200, CONVERTED);
      }
      return text(599, `unexpected ${request.method} ${path}`);
    },
    onUpgrade: (request) => {
      const path = request.url.split("?")[0];
      if (path === STORAGE_SUBSCRIBE) {
        return typeof o.storageOpen === "function" ? o.storageOpen(request) : turn(o.storageOpen);
      }
      if (path === AUDIO_SUBSCRIBE) {
        return turn(o.audioOpen);
      }
      return 404;
    },
    onSocket: (socket, request) => {
      const path = request.url.split("?")[0];
      if (path === STORAGE_SUBSCRIBE) {
        sockets.storage.push(socket);
        const script = Array.isArray(o.storageOnOpen[0]) ? turn(o.storageOnOpen) : o.storageOnOpen;
        play(socket, script, fileUpdate);
      } else {
        sockets.audio.push(socket);
        const script = Array.isArray(o.conversionStatuses[0])
          ? turn(o.conversionStatuses)
          : o.conversionStatuses;
        play(socket, script, conversionUpdate);
      }
    },
  });
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, host: server.host });
  return { ubik, server, authClient, sockets, pongs };
}

/**
 * Sets the subscriptions' reconnection settings for one test (fast delays by
 * default), and puts them back after it.
 */
export function reconnectWith(t, settings = {}) {
  const saved = { ...reconnectSettings };
  Object.assign(reconnectSettings, { initialDelayMs: 1, maxDelayMs: 5 }, settings);
  t.after(() => Object.assign(reconnectSettings, saved));
  return reconnectSettings;
}
