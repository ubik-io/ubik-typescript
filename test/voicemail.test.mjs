// ubik.personalVoicemail(): routes, scopes, list defaults and paging, the
// audio download and its 409, errors (a token that isn't a person's own), and
// the subscribe websocket.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ApiKeyCredentials,
  NotFoundError,
  PermissionDeniedError,
  PersonalVoicemail,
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
  sort: { field_name: "", is_ascending: true },
  limit: { nb_per_page: 100, page: 1 },
};

function message(id, is_archived = false) {
  return {
    id,
    org_id: ORG,
    creation_timestamp_milli: 1794268800000,
    caller_id: { name: "Julie Gagnon", number: "+15145550142" },
    dst_extension: { id: "ext-1", number: 201, description: "Reception" },
    is_archived,
    conversation_id: "",
    mixdown_duration_milli: 12000,
    voicemail_state: "PROCESSED",
  };
}

test("ubik.personalVoicemail() gives a PersonalVoicemail", () => {
  const { ubik } = client();
  assert.ok(ubik.personalVoicemail() instanceof PersonalVoicemail);
});

const MAILBOXES = [
  { id: "ext-1", number: 201, description: "Reception" },
  { id: "ext-2", number: 202, description: "" },
];

const mailboxSeq = (dst_extension_id, seq) => ({
  resource_type: "VOICEMAIL_MESSAGE",
  org_id: ORG,
  dst_extension_id,
  seq,
});
const SEQ_LIST = [mailboxSeq("ext-1", Number.MAX_SAFE_INTEGER), mailboxSeq("ext-2", 0)];

test("list: every page has all the mailboxes and their change numbers, a page with no message too", async () => {
  const lists = { dst_extension_list: MAILBOXES, seq_list: SEQ_LIST };
  const { ubik } = client(
    bare(200, { data: [message("m1")], total: 2, ...lists }),
    bare(200, {
      data: [message("m2")],
      total: 2,
      ...lists,
      seq_list: [mailboxSeq("ext-1", 7), mailboxSeq("ext-2", 1)],
    }),
    bare(200, { data: [], total: 0, ...lists }),
    bare(200, { data: [], total: 0, dst_extension_list: [], seq_list: [] }),
  );
  const voicemail = ubik.personalVoicemail();
  const first = await voicemail.list({ limit: { nb_per_page: 1, page: 1 } });
  assert.deepEqual(first.dst_extension_list, MAILBOXES);
  assert.deepEqual(first.seq_list, SEQ_LIST);
  const second = await first.getNextPage();
  assert.deepEqual(second.data, [message("m2")]);
  assert.deepEqual(second.dst_extension_list, MAILBOXES);
  // Each page has its own numbers: they tell when a message came in between.
  assert.deepEqual(second.seq_list, [mailboxSeq("ext-1", 7), mailboxSeq("ext-2", 1)]);
  assert.equal(await second.getNextPage(), null);
  const none = await voicemail.list();
  assert.deepEqual([none.dst_extension_list, none.seq_list], [MAILBOXES, SEQ_LIST]);
  const noMailbox = await voicemail.list();
  assert.deepEqual([noMailbox.dst_extension_list, noMailbox.seq_list], [[], []]);
});

test("list without arguments: POST /api/v1/voicemail/me/list, the default list_query, org_id in the body, login rw; JSON sent as text/plain is read", async () => {
  const { ubik, httpClient, authClient } = client(bare(200, { data: [message("m1")], total: 1 }));
  const page = await ubik.personalVoicemail().list();
  assert.deepEqual(page.data, [message("m1")]);
  assert.equal(page.total, 1);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/voicemail/me/list");
  assert.deepEqual(JSON.parse(request.body), { org_id: ORG, list_query: DEFAULT_LIST_QUERY });
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("list: the new-messages count (is_archived = false) and a whole list_query are sent as given; for await walks every page", async () => {
  const first = Array.from({ length: 2 }, (_, i) => message(`m${i}`));
  const { ubik, httpClient } = client(
    bare(200, { data: first, total: 3 }),
    bare(200, { data: [message("m2")], total: 3 }),
  );
  const query = {
    filter: {
      operation_list: [
        { field_name: "is_archived", operator: "=", values: ["false"] },
        { field_name: "creation_timestamp_milli", operator: "<=", values: ["1794268800000"] },
      ],
    },
    sort: { field_name: "creation_timestamp_milli", is_ascending: false },
    limit: { nb_per_page: 2, page: 1 },
  };
  const ids = [];
  for await (const item of ubik.personalVoicemail().list(query)) {
    ids.push(item.id);
  }
  assert.deepEqual(ids, ["m0", "m1", "m2"]);
  const [one, two] = httpClient.requests.map((r) => JSON.parse(r.body));
  assert.deepEqual(one, { org_id: ORG, list_query: query });
  assert.deepEqual(two.list_query, { ...query, limit: { nb_per_page: 2, page: 2 } });
});

test("get sends GET /api/v1/voicemail/me/{id}?org_id= with login rw; the transcription comes back", async () => {
  const answer = { ...message("m1"), transcription: { text: "Call me back", language: "en" } };
  const { ubik, httpClient, authClient } = client(bare(200, answer));
  assert.deepEqual(await ubik.personalVoicemail().get("m1"), answer);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, `https://api.test/api/v1/voicemail/me/m1?org_id=${ORG}`);
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("update sends PATCH /api/v1/voicemail/me/{id} with { org_id, update } and login rw; the message comes back", async () => {
  const { ubik, httpClient, authClient } = client(bare(200, message("m1", true)));
  const update = { is_archived: { value: true } };
  assert.deepEqual(await ubik.personalVoicemail().update("m1", update), message("m1", true));
  const [request] = httpClient.requests;
  assert.equal(request.method, "PATCH");
  assert.equal(request.url, "https://api.test/api/v1/voicemail/me/m1");
  assert.deepEqual(JSON.parse(request.body), { org_id: ORG, update });
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("downloadAudio sends GET /api/v1/voicemail/me/{id}/audio?org_id= asking audio/mpeg, with login rw; the MP3 comes as a stream", async () => {
  const { ubik, httpClient, authClient } = client(
    response(200, "ID3", { "Content-Type": "audio/mpeg" }),
  );
  const stream = await ubik.personalVoicemail().downloadAudio("m1");
  assert.equal(await new Response(stream).text(), "ID3");
  const [request] = httpClient.requests;
  assert.equal(request.url, `https://api.test/api/v1/voicemail/me/m1/audio?org_id=${ORG}`);
  assert.equal(request.headers.Accept, "audio/mpeg");
  assert.equal(request.timeoutMs, 10 * 60_000);
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("downloadAudio: the audio deleted at the end of its retention is a UBIKError 409 with the API's text", async () => {
  const { ubik } = client(response(409, "voicemail is EXPIRED"));
  await assert.rejects(
    ubik.personalVoicemail().downloadAudio("m1"),
    (e) =>
      e instanceof UBIKError &&
      !(e instanceof NotFoundError) &&
      e.statusCode === 409 &&
      e.message === "voicemail is EXPIRED",
  );
});

test("get, update, downloadAudio: an empty, . or .. id is refused before any call", async () => {
  const { ubik, httpClient } = client();
  const voicemail = ubik.personalVoicemail();
  for (const id of ["", ".", ".."]) {
    await assert.rejects(voicemail.get(id), /id/);
    await assert.rejects(voicemail.update(id, { is_archived: { value: true } }), /id/);
    await assert.rejects(voicemail.downloadAudio(id), /id/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("errors: 404 (not one of your messages, or no user) is a NotFoundError; 403 (not your mailbox) a PermissionDeniedError; 400 a UBIKError with the API's text", async () => {
  const { ubik } = client(
    response(404, ""),
    response(404, "no user found for this account in this org"),
    response(403, "extension 'ext-9' is not one of your mailboxes"),
    response(400, "field update.is_archived is mandatory"),
  );
  const voicemail = ubik.personalVoicemail();
  await assert.rejects(voicemail.get("m1"), NotFoundError);
  await assert.rejects(voicemail.list(), NotFoundError);
  await assert.rejects(
    voicemail.list({
      filter: {
        operation_list: [{ field_name: "dst_extension_id", operator: "=", values: ["ext-9"] }],
      },
    }),
    PermissionDeniedError,
  );
  await assert.rejects(
    voicemail.update("m1", {}),
    (e) =>
      e instanceof UBIKError &&
      e.statusCode === 400 &&
      e.message === "field update.is_archived is mandatory",
  );
});

test("an API-key client gets the 403 as a PermissionDeniedError; its token was asked with login rw", async () => {
  const credentials = ApiKeyCredentials.fromJSON(newKeyFile().file);
  const forbidden = "A service account cannot use personal voicemail";
  const httpClient = new FakeHttpClient(
    jsonResponse(200, { access_token: "key-token", token_type: "Bearer", expires_in: 900 }),
    response(403, forbidden),
    response(403, forbidden),
  );
  const ubik = new UBIK({ orgId: ORG, credentials, httpClient, host: "https://api.test" });
  const check = (e) =>
    e instanceof PermissionDeniedError && e.statusCode === 403 && e.message === forbidden;
  await assert.rejects(ubik.personalVoicemail().get("m1"), check);
  await assert.rejects(ubik.personalVoicemail().list(), check);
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

const notice = (action, id) => ({ resource_type: "VOICEMAIL_MESSAGE", action, org_id: ORG, id });
const mailboxesNotice = {
  resource_type: "DST_EXTENSION_LIST",
  action: "UPDATE",
  org_id: ORG,
  id: "",
};

test("subscribe: opens /api/v1/voicemail/me/subscribe?org_id= with login rw, the token in the header; each DATA notice comes to onUpdate; PING is answered", async (t) => {
  let serverSocket;
  const { server, ubik, authClient } = await subscribeServer({
    script: (socket) => {
      serverSocket = socket;
      socket.sendMessage("DATA", notice("ADD", "m1"));
      socket.sendMessage("PING", { id: "p1" });
      socket.sendMessage("DATA", notice("UPDATE", "m1"));
      socket.sendMessage("DATA", mailboxesNotice);
    },
  });
  t.after(() => server.close());
  const received = [];
  let wake;
  const subscription = await ubik.personalVoicemail().subscribe({
    onUpdate: (item) => {
      received.push(item);
      wake?.();
    },
  });
  while (received.length < 3) {
    await new Promise((resolve) => {
      wake = resolve;
    });
  }
  assert.deepEqual(received, [notice("ADD", "m1"), notice("UPDATE", "m1"), mailboxesNotice]);
  const [pong] = await serverSocket.waitForMessages(1);
  assert.deepEqual(JSON.parse(pong), {
    type: "PONG",
    data_base64: Buffer.from(JSON.stringify({ id: "p1" })).toString("base64"),
  });
  subscription.close();
  await serverSocket.waitForClose();
  const [opening] = server.requests;
  assert.equal(opening.kind, "websocket");
  assert.equal(opening.url, `/api/v1/voicemail/me/subscribe?org_id=${ORG}`);
  assert.equal(opening.headers.authorization, "Bearer token-1");
  assert.deepEqual(authClient.calls, [SCOPES]);
});

test("subscribe: a 403 (an API key, an impersonation) is a PermissionDeniedError, never retried", async (t) => {
  reconnectWith(t);
  const { server, ubik } = await subscribeServer({
    open: () => 403,
    ask: () => [403, "You cannot use personal voicemail while impersonating"],
  });
  t.after(() => server.close());
  await assert.rejects(
    ubik.personalVoicemail().subscribe({ onUpdate() {} }),
    (e) =>
      e instanceof PermissionDeniedError &&
      e.message === "You cannot use personal voicemail while impersonating",
  );
  assert.equal(server.requests.filter((r) => r.kind === "websocket").length, 1);
});

test("subscribe: onSeq gets the mailboxes and their numbers, in the order the messages came; without onSeq, when it throws, or for data that is no list, the notices still come", async (t) => {
  const seqList = { dst_extension_list: MAILBOXES, seq_list: SEQ_LIST };
  const { server, ubik } = await subscribeServer({
    script: (socket) => {
      socket.sendMessage("DATA", notice("ADD", "m1"));
      socket.sendMessage("SEQ", null);
      socket.sendMessage("SEQ", { seq_list: SEQ_LIST });
      socket.sendMessage("SEQ", { dst_extension_list: MAILBOXES });
      socket.sendMessage("SEQ", seqList);
      socket.sendMessage("SEQ", { dst_extension_list: [], seq_list: [] });
      socket.sendMessage("DATA", notice("UPDATE", "m1"));
    },
  });
  t.after(() => server.close());
  const received = async (onSeq) => {
    const seen = [];
    let done;
    const last = new Promise((resolve) => {
      done = resolve;
    });
    const subscription = await ubik.personalVoicemail().subscribe({
      onUpdate: (item) => {
        seen.push(item);
        if (item.action === "UPDATE") {
          done();
        }
      },
      onSeq: onSeq && ((list) => onSeq(seen, list)),
    });
    await last;
    subscription.close();
    return seen;
  };
  const notices = [notice("ADD", "m1"), notice("UPDATE", "m1")];
  assert.deepEqual(await received(undefined), notices);
  const withLists = [
    notices[0],
    seqList,
    { dst_extension_list: [], seq_list: [] }, // no mailbox: still told
    notices[1],
  ];
  assert.deepEqual(await received((seen, list) => seen.push(list)), withLists);
  assert.deepEqual(
    await received((seen, list) => {
      seen.push(list);
      throw new Error("the app's bug");
    }),
    withLists,
  );
});
