// ubik.contacts(), ubik.personalContacts() and ubik.contactViews(): routes,
// scopes, list defaults and paging, errors, answers without a Content-Type,
// and the two subscribe websockets.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ApiKeyCredentials,
  Contacts,
  ContactViews,
  NotFoundError,
  PermissionDeniedError,
  PersonalContacts,
  UBIK,
  UBIKError,
} from "@ubik-io/ubik";
import { reconnectWith } from "./fake-ubik.mjs";
import { FakeAuthClient, FakeHttpClient, jsonResponse, newKeyFile, response } from "./helpers.mjs";
import { startServer } from "./websocket-server.mjs";

const ORG = "org-1";
const READ = [`login:${ORG}:rw`];
const WRITE = [`login:${ORG}:rw`, `contact:${ORG}:rw`];
const PHONES = [{ phone_number_e164: "+15145550142", description: "Cell" }];

function client(...handlers) {
  const httpClient = new FakeHttpClient(...handlers);
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient, host: "https://api.test" });
  return { ubik, httpClient, authClient };
}

function bodyOf(request) {
  return JSON.parse(request.body);
}

/** The service's answers: JSON, sent with no Content-Type (or text/plain). */
function bare(status, value) {
  return response(status, JSON.stringify(value));
}

const DEFAULT_LIST_QUERY = {
  filter: { operation_list: [] },
  sort: { field_name: "", is_ascending: true },
  limit: { nb_per_page: 100, page: 1 },
};

test("ubik.contacts(), personalContacts() and contactViews() give the three classes", () => {
  const { ubik } = client();
  assert.ok(ubik.contacts() instanceof Contacts);
  assert.ok(ubik.personalContacts() instanceof PersonalContacts);
  assert.ok(ubik.contactViews() instanceof ContactViews);
});

// Organization contacts.

test("search sends GET /api/v1/contact/search?org_id=&q= with login rw; an answer with no Content-Type is read as JSON", async () => {
  const answer = { data: [{ id: "c1", fullname: "Marie Tremblay" }], total: 3 };
  const { ubik, httpClient, authClient } = client(bare(200, answer));
  assert.deepEqual(await ubik.contacts().search("Gagnon & fils"), answer);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(
    request.url,
    "https://api.test/api/v1/contact/search?org_id=org-1&q=Gagnon%20%26%20fils",
  );
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [READ]);
});

test("search: an empty q, or one of only spaces and control characters, is refused before any call", async () => {
  const { ubik, httpClient } = client();
  for (const q of ["", "   ", "\u0001\t", undefined]) {
    await assert.rejects(ubik.contacts().search(q), /q is required/);
    await assert.rejects(ubik.personalContacts().search(q), /q is required/);
  }
  assert.equal(httpClient.requests.length, 0);
});

test("list without arguments: the default list_query, org_id in the body, login rw", async () => {
  const { ubik, httpClient, authClient } = client(
    response(200, JSON.stringify({ data: [{ id: "a" }], total: 1 }), {
      "content-type": "text/plain; charset=utf-8",
    }),
  );
  const page = await ubik.contacts().list();
  assert.deepEqual(page.data, [{ id: "a" }]);
  assert.equal(page.hasNextPage(), false);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/contact/list");
  assert.deepEqual(bodyOf(request), { org_id: ORG, list_query: DEFAULT_LIST_QUERY });
  assert.deepEqual(authClient.calls, [READ]);
});

test("list: a whole list_query is sent as given; for await walks every page", async () => {
  const { ubik, httpClient } = client(
    bare(200, { data: [{ id: "a" }, { id: "b" }], total: 3 }),
    bare(200, { data: [{ id: "c" }], total: 3 }),
  );
  const filter = {
    operation_list: [{ field_name: "company_name", operator: "=", values: ["Toitures Roy"] }],
  };
  const sort = { field_name: "fullname", is_ascending: true };
  const ids = [];
  for await (const contact of ubik.contacts().list({
    filter,
    sort,
    limit: { nb_per_page: 2, page: 1 },
  })) {
    ids.push(contact.id);
  }
  assert.deepEqual(ids, ["a", "b", "c"]);
  assert.deepEqual(
    httpClient.requests.map((r) => bodyOf(r).list_query),
    [1, 2].map((page) => ({ filter, sort, limit: { nb_per_page: 2, page } })),
  );
});

test("get sends GET /api/v1/contact/{id}?org_id= with login rw", async () => {
  const contact = { id: "c/1", fullname: "Marie Tremblay" };
  const { ubik, httpClient, authClient } = client(bare(200, contact));
  assert.deepEqual(await ubik.contacts().get("c/1"), contact);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/contact/c%2F1?org_id=org-1");
  assert.deepEqual(authClient.calls, [READ]);
});

test("add sends POST /api/v1/contact with org_id, always the client's, and login + contact rw; 201 returns the contact", async () => {
  const added = { id: "c1", fullname: "Nathalie Roy" };
  const { ubik, httpClient, authClient } = client(bare(201, added));
  const request = { fullname: "Nathalie Roy", phone_number_list: PHONES };
  assert.deepEqual(await ubik.contacts().add({ ...request, org_id: "other-org" }), added);
  const [sent] = httpClient.requests;
  assert.equal(sent.method, "POST");
  assert.equal(sent.url, "https://api.test/api/v1/contact");
  assert.deepEqual(bodyOf(sent), { ...request, org_id: ORG });
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("update sends PATCH /api/v1/contact/{id} with { org_id, update } and login + contact rw", async () => {
  const { ubik, httpClient, authClient } = client(bare(200, { id: "c1" }));
  const update = { company_name: { value: "" }, phone_number_list: { value: PHONES } };
  assert.deepEqual(await ubik.contacts().update("c1", update), { id: "c1" });
  const [request] = httpClient.requests;
  assert.equal(request.method, "PATCH");
  assert.equal(request.url, "https://api.test/api/v1/contact/c1");
  assert.deepEqual(bodyOf(request), { org_id: ORG, update });
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("remove sends DELETE /api/v1/contact/{id}?org_id= with login + contact rw; 200 null gives undefined", async () => {
  const { ubik, httpClient, authClient } = client(response(200, "null"));
  assert.equal(await ubik.contacts().remove("c1"), undefined);
  const [request] = httpClient.requests;
  assert.equal(request.method, "DELETE");
  assert.equal(request.url, "https://api.test/api/v1/contact/c1?org_id=org-1");
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("get, update, remove: an empty, . or .. id is refused before any call, on all three classes", async () => {
  const { ubik, httpClient } = client();
  for (const id of ["", ".", ".."]) {
    for (const module of [ubik.contacts(), ubik.personalContacts(), ubik.contactViews()]) {
      await assert.rejects(module.get(id), /id/);
      await assert.rejects(module.update(id, {}), /id/);
      await assert.rejects(module.remove(id), /id/);
    }
  }
  assert.equal(httpClient.requests.length, 0);
});

test("errors: 400 is a UBIKError with the API's text, 404 a NotFoundError, 403 a PermissionDeniedError", async () => {
  const { ubik } = client(
    response(400, "field phone_number_list needs at least 1 phone number"),
    response(404, ""),
    response(403, `You need scope 'contact:${ORG}:rw' to perform this request`),
  );
  await assert.rejects(
    ubik.contacts().add({ fullname: "x", phone_number_list: [] }),
    (e) =>
      e instanceof UBIKError &&
      e.statusCode === 400 &&
      e.message === "field phone_number_list needs at least 1 phone number",
  );
  await assert.rejects(ubik.contacts().get("c1"), NotFoundError);
  await assert.rejects(ubik.contacts().remove("c1"), PermissionDeniedError);
});

// Personal contacts and contact views.

test("personal contacts: every route, no org_id anywhere, getAccessToken asked with no scope", async () => {
  const contact = { id: "p1", auth_user_email: "julie@example.com" };
  const { ubik, httpClient, authClient } = client(
    bare(200, { data: [contact], total: 1 }),
    bare(200, { data: [contact], total: 1 }),
    bare(201, contact),
    bare(200, contact),
    bare(200, contact),
    response(200, "null"),
  );
  const personal = ubik.personalContacts();
  const add = { fullname: "Isabelle Lavoie", phone_number_list: PHONES };
  const update = { fullname: { value: "Isabelle L." } };
  assert.deepEqual(await personal.search("Lavoie"), { data: [contact], total: 1 });
  assert.deepEqual((await personal.list()).data, [contact]);
  assert.deepEqual(await personal.add(add), contact);
  assert.deepEqual(await personal.get("p1"), contact);
  assert.deepEqual(await personal.update("p1", update), contact);
  assert.equal(await personal.remove("p1"), undefined);
  assert.deepEqual(
    httpClient.requests.map((r) => [r.method, r.url, r.body === null ? null : bodyOf(r)]),
    [
      ["GET", "https://api.test/api/v1/contact/me/search?q=Lavoie", null],
      ["POST", "https://api.test/api/v1/contact/me/list", { list_query: DEFAULT_LIST_QUERY }],
      ["POST", "https://api.test/api/v1/contact/me", add],
      ["GET", "https://api.test/api/v1/contact/me/p1", null],
      ["PATCH", "https://api.test/api/v1/contact/me/p1", { update }],
      ["DELETE", "https://api.test/api/v1/contact/me/p1", null],
    ],
  );
  assert.deepEqual(authClient.calls, [[], [], [], [], [], []]);
});

test("contact views: every route, no org_id anywhere, getAccessToken asked with no scope", async () => {
  const view = { id: "v1", description: "Reception", member_list: [] };
  const { ubik, httpClient, authClient } = client(
    bare(200, { data: [view], total: 1 }),
    bare(201, view),
    bare(200, view),
    bare(200, view),
    response(200, "null"),
  );
  const views = ubik.contactViews();
  const add = {
    description: "Reception",
    favorite: false,
    member_list: [
      { org_id: ORG, resource_type: "EXTENSION", resource_id: "e1" },
      { org_id: "", resource_type: "PERSONAL_CONTACT", resource_id: "p1" },
    ],
  };
  const update = { favorite: { value: false }, member_list: { value: [] } };
  const query = {
    filter: { operation_list: [{ field_name: "favorite", operator: "=", values: ["true"] }] },
  };
  assert.deepEqual((await views.list(query)).data, [view]);
  assert.deepEqual(await views.add(add), view);
  assert.deepEqual(await views.get("v1"), view);
  assert.deepEqual(await views.update("v1", update), view);
  assert.equal(await views.remove("v1"), undefined);
  assert.deepEqual(
    httpClient.requests.map((r) => [r.method, r.url, r.body === null ? null : bodyOf(r)]),
    [
      [
        "POST",
        "https://api.test/api/v1/contact/me/view/list",
        { list_query: { ...DEFAULT_LIST_QUERY, ...query } },
      ],
      ["POST", "https://api.test/api/v1/contact/me/view", add],
      ["GET", "https://api.test/api/v1/contact/me/view/v1", null],
      ["PATCH", "https://api.test/api/v1/contact/me/view/v1", { update }],
      ["DELETE", "https://api.test/api/v1/contact/me/view/v1", null],
    ],
  );
  assert.deepEqual(authClient.calls, [[], [], [], [], []]);
});

test('the favorite view: read and updated by its id, "favorite"', async () => {
  // Protects: an app reaches the one favorite view with the routes of any
  // other view, and gets its empty description and creation time 0 as sent.
  const empty = {
    id: "favorite",
    auth_user_email: "julie@example.com",
    description: "",
    favorite: true,
    member_list: [],
    creation_timestamp_milli: 0,
  };
  const { ubik, httpClient } = client(bare(200, empty), bare(200, empty));
  const update = {
    member_list: { value: [{ org_id: ORG, resource_type: "EXTENSION", resource_id: "e1" }] },
  };
  assert.deepEqual(await ubik.contactViews().get("favorite"), empty);
  await ubik.contactViews().update("favorite", update);
  assert.deepEqual(
    httpClient.requests.map((r) => [r.method, r.url, r.body === null ? null : bodyOf(r)]),
    [
      ["GET", "https://api.test/api/v1/contact/me/view/favorite", null],
      ["PATCH", "https://api.test/api/v1/contact/me/view/favorite", { update }],
    ],
  );
});

test("a view's answer comes as is: only the members the token sees (its organizations, personal contacts), a member gone with extension and contact null", async () => {
  // The service's builder (ContactViewResponseBuilder) keeps only the visible
  // members: those of the token's organizations and the personal contacts
  // (org_id ""). Members of other organizations are stored but never sent.
  const view = {
    id: "v1",
    auth_user_email: "julie@example.com",
    description: "Reception",
    favorite: false,
    member_list: [
      {
        org_id: ORG,
        resource_type: "EXTENSION",
        resource_id: "e1",
        extension: { id: "e1", number: 201, description: "Reception" },
        contact: null,
      },
      {
        org_id: "",
        resource_type: "PERSONAL_CONTACT",
        resource_id: "p1",
        extension: null,
        contact: {
          id: "p1",
          fullname: "Denis Côté",
          company_name: "",
          phone_number_list: PHONES,
        },
      },
      {
        org_id: ORG,
        resource_type: "CONTACT",
        resource_id: "gone",
        extension: null,
        contact: null,
      },
    ],
    creation_timestamp_milli: 1793628900000,
  };
  const { ubik } = client(bare(200, view));
  const answer = await ubik.contactViews().get("v1");
  assert.deepEqual(answer, view);
});

test("a custom authClient's token is sent as is, asked with no scope; nothing goes to the token endpoint", async () => {
  const httpClient = new FakeHttpClient(bare(200, { data: [], total: 0 }));
  const asked = [];
  const ubik = new UBIK({
    orgId: ORG,
    httpClient,
    host: "https://api.test",
    authClient: {
      getAccessToken: async (scopes) => {
        asked.push(scopes);
        return "the-person's-own-token";
      },
    },
  });
  await ubik.personalContacts().search("Lavoie");
  assert.deepEqual(asked, [[]]);
  assert.equal(httpClient.requests.length, 1);
  assert.equal(httpClient.requests[0].headers.Authorization, "Bearer the-person's-own-token");
});

test("an API-key client calling a /me route gets the 403 as a PermissionDeniedError", async () => {
  const credentials = ApiKeyCredentials.fromJSON(newKeyFile().file);
  const forbidden = "A service account cannot use personal contacts or views";
  const httpClient = new FakeHttpClient(
    jsonResponse(200, { access_token: "key-token", token_type: "Bearer", expires_in: 900 }),
    response(403, forbidden),
    response(403, forbidden),
    response(403, forbidden),
  );
  const ubik = new UBIK({ orgId: ORG, credentials, httpClient, host: "https://api.test" });
  const check = (e) =>
    e instanceof PermissionDeniedError && e.statusCode === 403 && e.message === forbidden;
  await assert.rejects(ubik.personalContacts().get("p1"), check);
  await assert.rejects(ubik.personalContacts().list(), check);
  await assert.rejects(ubik.contactViews().get("v1"), check);
  // The token request asked for no scope: an empty scope.
  const [tokenRequest, first] = httpClient.requests;
  assert.equal(new URLSearchParams(tokenRequest.body).get("scope"), "");
  assert.equal(first.headers.Authorization, "Bearer key-token");
});

// The subscribe websockets.

/** A server whose subscribe routes open (or refuse) and play `script(socket, n)`. */
async function subscribeServer({
  open = () => "open",
  ask = () => [400, "Bad Request\n"],
  script,
}) {
  let sockets = 0;
  const server = await startServer({
    onRequest: (request) => {
      const [status, body] = ask(request);
      return { status, body };
    },
    onUpgrade: (request) => open(request),
    onSocket: (socket) => script?.(socket, sockets++),
  });
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, host: server.host });
  return { server, ubik, authClient };
}

function collector() {
  const items = [];
  let wake;
  return {
    items,
    push: (item) => {
      items.push(item);
      wake?.();
    },
    async waitFor(count) {
      while (items.length < count) {
        await new Promise((resolve) => {
          wake = resolve;
        });
      }
      return items;
    },
  };
}

const notice = (resource_type, action, org_id, id) => ({ resource_type, action, org_id, id });

test("contacts subscribe: opens /api/v1/contact/list/subscribe?org_id= with login rw; each DATA notice comes to onUpdate; PING is answered", async (t) => {
  let serverSocket;
  const { server, ubik, authClient } = await subscribeServer({
    script: (socket) => {
      serverSocket = socket;
      socket.sendMessage("DATA", notice("CONTACT", "ADD", ORG, "c1"));
      socket.sendMessage("PING", { id: "p1" });
      socket.sendMessage("DATA", notice("CONTACT", "REMOVE", ORG, "c1"));
    },
  });
  t.after(() => server.close());
  const received = collector();
  const subscription = await ubik.contacts().subscribe({ onUpdate: received.push });
  assert.deepEqual(await received.waitFor(2), [
    notice("CONTACT", "ADD", ORG, "c1"),
    notice("CONTACT", "REMOVE", ORG, "c1"),
  ]);
  const [pong] = await serverSocket.waitForMessages(1);
  assert.deepEqual(JSON.parse(pong), {
    type: "PONG",
    data_base64: Buffer.from(JSON.stringify({ id: "p1" })).toString("base64"),
  });
  subscription.close();
  await serverSocket.waitForClose();
  const [opening] = server.requests;
  assert.equal(opening.kind, "websocket");
  assert.equal(opening.url, `/api/v1/contact/list/subscribe?org_id=${ORG}`);
  assert.equal(opening.headers.authorization, "Bearer token-1");
  assert.deepEqual(authClient.calls, [READ]);
});

test("personal subscribe: opens /api/v1/contact/me/subscribe with no query and no scope; notices have org_id empty", async (t) => {
  let serverSocket;
  const { server, ubik, authClient } = await subscribeServer({
    script: (socket) => {
      serverSocket = socket;
      socket.sendMessage("DATA", notice("PERSONAL_CONTACT", "UPDATE", "", "p1"));
      socket.sendMessage("DATA", notice("CONTACT_VIEW", "ADD", "", "v1"));
    },
  });
  t.after(() => server.close());
  const received = collector();
  const subscription = await ubik.personalContacts().subscribe({ onUpdate: received.push });
  assert.deepEqual(await received.waitFor(2), [
    notice("PERSONAL_CONTACT", "UPDATE", "", "p1"),
    notice("CONTACT_VIEW", "ADD", "", "v1"),
  ]);
  subscription.close();
  await serverSocket.waitForClose();
  assert.equal(server.requests[0].url, "/api/v1/contact/me/subscribe");
  assert.deepEqual(authClient.calls, [[]]);
});

const seqOf = (resource_type, org_id, seq) => ({ resource_type, org_id, seq });

test("personal subscribe with organizationContacts: one websocket with org_id, asked with login rw; the numbers come to onSeq, notices keep their seq", async (t) => {
  const { server, ubik, authClient } = await subscribeServer({
    script: (socket) => {
      socket.sendMessage("DATA", { ...notice("CONTACT", "ADD", ORG, "c1"), seq: 4 });
      socket.sendMessage("SEQ", {
        seq_list: [
          seqOf("CONTACT", ORG, 4),
          seqOf("PERSONAL_CONTACT", "", 0),
          seqOf("CONTACT_VIEW", "", Number.MAX_SAFE_INTEGER),
        ],
      });
      socket.sendMessage("DATA", { ...notice("PERSONAL_CONTACT", "ADD", "", "p1"), seq: 1 });
    },
  });
  t.after(() => server.close());
  const received = collector();
  const subscription = await ubik.personalContacts().subscribe({
    organizationContacts: true,
    onUpdate: received.push,
    onSeq: received.push,
  });
  // In the order they came: a notice can come before the numbers.
  assert.deepEqual(await received.waitFor(3), [
    { ...notice("CONTACT", "ADD", ORG, "c1"), seq: 4 },
    [
      seqOf("CONTACT", ORG, 4),
      seqOf("PERSONAL_CONTACT", "", 0),
      seqOf("CONTACT_VIEW", "", Number.MAX_SAFE_INTEGER),
    ],
    { ...notice("PERSONAL_CONTACT", "ADD", "", "p1"), seq: 1 },
  ]);
  subscription.close();
  assert.equal(server.requests.length, 1);
  assert.equal(server.requests[0].url, `/api/v1/contact/me/subscribe?org_id=${ORG}`);
  assert.deepEqual(authClient.calls, [READ]);
});

test("personal subscribe: organizationContacts false, or not a boolean, is the websocket without org_id", async (t) => {
  const { server, ubik } = await subscribeServer({});
  t.after(() => server.close());
  for (const organizationContacts of [false, undefined, "false"]) {
    (await ubik.personalContacts().subscribe({ organizationContacts, onUpdate() {} })).close();
  }
  assert.deepEqual(
    server.requests.map((r) => r.url),
    Array(3).fill("/api/v1/contact/me/subscribe"),
  );
});

test("contacts subscribe: onSeq gets the list's number; without onSeq, when it throws, or for data that is no list, the notices still come", async (t) => {
  const { server, ubik } = await subscribeServer({
    script: (socket) => {
      socket.sendMessage("SEQ", null);
      socket.sendMessage("SEQ", {});
      socket.sendMessage("SEQ", { seq_list: [seqOf("CONTACT", ORG, 7)] });
      socket.sendMessage("DATA", { ...notice("CONTACT", "ADD", ORG, "c1"), seq: 8 });
    },
  });
  t.after(() => server.close());
  const seen = [];
  for (const onSeq of [
    undefined,
    (list) => {
      seen.push(list);
      throw new Error("the app's bug");
    },
  ]) {
    const received = collector();
    const subscription = await ubik.contacts().subscribe({ onUpdate: received.push, onSeq });
    assert.equal((await received.waitFor(1))[0].seq, 8);
    subscription.close();
  }
  assert.deepEqual(seen, [[seqOf("CONTACT", ORG, 7)]]);
});

test("onSeq comes at each opening: after a dropped connection, once onReconnect was called; and on a planned renewal, while the old websocket still delivers", async (t) => {
  const calls = collector();
  const opened = [];
  const { server, ubik } = await subscribeServer({
    script: (socket, n) => {
      opened.push(socket);
      socket.sendMessage("SEQ", { seq_list: [seqOf("CONTACT", ORG, n)] });
      if (n === 0) {
        setTimeout(() => socket.close(), 20);
      } else if (n === 1) {
        socket.sendMessage("RECONNECT_SOON", { close_in_ms: 30_000 });
      } else {
        // The old websocket gives a change once the next one is open.
        opened[1].sendMessage("DATA", { ...notice("CONTACT", "ADD", ORG, "c1"), seq: 3 });
      }
    },
  });
  t.after(() => server.close());
  const subscription = await ubik.contacts().subscribe({
    onUpdate: (update) => calls.push(`update ${update.seq}`),
    onSeq: ([{ seq }]) => calls.push(`seq ${seq}`),
    onReconnect: () => calls.push("reconnect"),
  });
  await calls.waitFor(5);
  subscription.close();
  assert.deepEqual(calls.items.slice(0, 3), ["seq 0", "reconnect", "seq 1"]);
  // Two websockets: the last two come in either order.
  assert.deepEqual(calls.items.slice(3).sort(), ["seq 2", "update 3"]);
});

test("the lists: every page has its seq, the largest one exact; the searches have none", async () => {
  for (const list of [
    (ubik) => ubik.contacts().list({ limit: { nb_per_page: 1, page: 1 } }),
    (ubik) => ubik.personalContacts().list({ limit: { nb_per_page: 1, page: 1 } }),
    (ubik) => ubik.contactViews().list({ limit: { nb_per_page: 1, page: 1 } }),
  ]) {
    const httpClient = new FakeHttpClient(
      jsonResponse(200, { data: [{ id: "1" }], total: 2, seq: 0 }),
      jsonResponse(200, { data: [{ id: "2" }], total: 2, seq: Number.MAX_SAFE_INTEGER }),
    );
    const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
    const first = await list(ubik);
    const second = await first.getNextPage();
    assert.deepEqual([first.seq, second.seq], [0, Number.MAX_SAFE_INTEGER]);
  }
});

test("subscribe: the route's own 400 « field org_id cannot be empty » is a refusal, not « would open »: rejected at once", async (t) => {
  reconnectWith(t);
  const { server, ubik } = await subscribeServer({
    open: () => 400,
    ask: () => [400, "field org_id cannot be empty"],
  });
  t.after(() => server.close());
  await assert.rejects(
    ubik.contacts().subscribe({ onUpdate() {} }),
    (e) =>
      e instanceof UBIKError &&
      e.statusCode === 400 &&
      e.message === "field org_id cannot be empty",
  );
  assert.equal(server.requests.filter((r) => r.kind === "websocket").length, 1);
  assert.equal(server.requests.filter((r) => r.kind === "http").length, 1);
});

test("subscribe: a 403 (not a member; not a person's own token) is a PermissionDeniedError, never retried", async (t) => {
  reconnectWith(t);
  for (const [subscribe, text] of [
    [(ubik) => ubik.contacts().subscribe({ onUpdate() {} }), `You need scope 'login:${ORG}:rw'`],
    [
      (ubik) => ubik.personalContacts().subscribe({ onUpdate() {} }),
      "A service account cannot use personal contacts or views",
    ],
  ]) {
    const { server, ubik } = await subscribeServer({ open: () => 403, ask: () => [403, text] });
    t.after(() => server.close());
    await assert.rejects(subscribe(ubik), (e) => e instanceof PermissionDeniedError);
    assert.equal(server.requests.filter((r) => r.kind === "websocket").length, 1);
  }
});

test("subscribe: a reconnection refused with 403 closes the subscription and goes to onError", async (t) => {
  reconnectWith(t);
  let openings = 0;
  const { server, ubik } = await subscribeServer({
    open: () => (openings++ === 0 ? "open" : 403),
    ask: () => [403, `You need scope 'login:${ORG}:rw' to perform this request`],
    script: (socket) => socket.close(),
  });
  t.after(() => server.close());
  const errors = collector();
  await ubik.contacts().subscribe({ onUpdate() {}, onError: errors.push });
  const [error] = await errors.waitFor(1);
  assert.ok(error instanceof PermissionDeniedError);
  assert.equal(openings, 2);
});

test("subscribe: onUpdate is required", async (t) => {
  const { server, ubik } = await subscribeServer({});
  t.after(() => server.close());
  await assert.rejects(ubik.contacts().subscribe({}), /onUpdate is required/);
  await assert.rejects(ubik.personalContacts().subscribe(), /onUpdate is required/);
  assert.equal(server.requests.length, 0);
});
