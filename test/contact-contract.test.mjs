// The contacts modules against the pinned OpenAPI file
// (test/openapi/contacts.yaml, the developer site's build): the organization
// contacts, the personal contacts, the contact views and their two sockets.
// Every route is called with the file's method, path, query, scopes and body
// schema; the file's examples come back as they are; every request shape the
// SDK can send matches the file's request schema.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { UBIK } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { FakeAuthClient, FakeHttpClient, response } from "./helpers.mjs";
import { startServer } from "./websocket-server.mjs";

const site = parse(readFileSync(new URL("openapi/contacts.yaml", import.meta.url), "utf8"));
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema(withNullables(structuredClone(site)), "contacts");

/** OpenAPI 3.0's `nullable` next to allOf/$ref (no type) as JSON Schema's "this, or null". */
function withNullables(node) {
  if (Array.isArray(node)) {
    return node.map(withNullables);
  }
  if (typeof node !== "object" || node === null) {
    return node;
  }
  const out = Object.fromEntries(Object.entries(node).map(([k, v]) => [k, withNullables(v)]));
  if (out.nullable === true && out.type === undefined) {
    const { nullable, description, ...rest } = out;
    return { description, anyOf: [rest, { type: "null" }] };
  }
  return out;
}

function validate(file, schemaName, value) {
  const check = ajv.getSchema(`${file}#/components/schemas/${schemaName}`);
  assert.ok(check, `${file} has no schema ${schemaName}`);
  assert.ok(check(value), `${file} ${schemaName}: ${ajv.errorsText(check.errors)}`);
}

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";
const ID = "4e7b2d9a-1c5f-4a8e-b3d6-9f2a7c1e5b48";
const PERSONAL = "/api/v1/contact/me";

/** A file's operations: "METHOD /path" → { path, operation }. */
function operationsOf(document, keep = () => true) {
  const map = new Map();
  for (const [path, item] of Object.entries(document.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (operation?.responses !== undefined && keep(path)) {
        map.set(`${method.toUpperCase()} ${path}`, { path, operation });
      }
    }
  }
  return map;
}

const isPersonal = (path) => path === PERSONAL || path.startsWith(`${PERSONAL}/`);
const allOperations = operationsOf(site);
const personalOperations = operationsOf(site, isPersonal);

function entryOf(key) {
  const entry = allOperations.get(key);
  assert.ok(entry, `${key} isn't in the file`);
  return { file: "contacts", document: site, ...entry };
}

function success(operation) {
  const status = Object.keys(operation.responses).find((s) => s.startsWith("2"));
  return {
    status: Number(status),
    content: operation.responses[status].content["application/json"],
  };
}

function requestExample(key) {
  return entryOf(key).operation.requestBody.content["application/json"].example;
}

function parameters({ document, operation }) {
  return (operation.parameters ?? []).map((p) =>
    p.$ref === undefined ? p : document.components.parameters[p.$ref.split("/").pop()],
  );
}

/**
 * True for a route only a person's own token opens: the file marks it
 * x-person-token-only: true (the site's public build keeps that key since
 * ubik-www contact-reference bb6fa10). The test below also checks that the
 * mark matches the route's shape: no x-api-key-scopes and security
 * ubikToken [].
 */
function personTokenOnly(operation) {
  return operation["x-person-token-only"] === true;
}

/**
 * The scopes the file says a route needs: x-api-key-scopes for the
 * organization routes; none for a person-token-only route (its security is
 * ubikToken []): the SDK asks the AuthClient with that empty list.
 */
function fileScopes({ operation }) {
  if (personTokenOnly(operation)) {
    return [];
  }
  return operation["x-api-key-scopes"].map((scope) => scope.replace("{org_id}", ORG));
}

/** The file's request example, without the org_id the SDK fills in. */
function withoutOrg(example) {
  const { org_id, ...rest } = example;
  assert.equal(org_id, ORG);
  return rest;
}

/** Each SDK call (but the sockets), with the answer it gets (the file's example). */
const calls = [
  ["GET /api/v1/contact/search", (u) => u.contacts().search("Gagnon")],
  [
    "POST /api/v1/contact/list",
    (u) => u.contacts().list(requestExample("POST /api/v1/contact/list").list_query),
  ],
  ["GET /api/v1/contact/{contact_id}", (u) => u.contacts().get(ID)],
  [
    "POST /api/v1/contact",
    (u) => u.contacts().add(withoutOrg(requestExample("POST /api/v1/contact"))),
  ],
  [
    "PATCH /api/v1/contact/{contact_id}",
    (u) => u.contacts().update(ID, requestExample("PATCH /api/v1/contact/{contact_id}").update),
  ],
  ["DELETE /api/v1/contact/{contact_id}", (u) => u.contacts().remove(ID)],
  ["GET /api/v1/contact/me/search", (u) => u.personalContacts().search("Gagnon")],
  [
    "POST /api/v1/contact/me/list",
    (u) => u.personalContacts().list(requestExample("POST /api/v1/contact/me/list").list_query),
  ],
  ["GET /api/v1/contact/me/{contact_id}", (u) => u.personalContacts().get(ID)],
  [
    "POST /api/v1/contact/me",
    (u) => u.personalContacts().add(requestExample("POST /api/v1/contact/me")),
  ],
  [
    "PATCH /api/v1/contact/me/{contact_id}",
    (u) =>
      u
        .personalContacts()
        .update(ID, requestExample("PATCH /api/v1/contact/me/{contact_id}").update),
  ],
  ["DELETE /api/v1/contact/me/{contact_id}", (u) => u.personalContacts().remove(ID)],
  [
    "POST /api/v1/contact/me/view/list",
    (u) => u.contactViews().list(requestExample("POST /api/v1/contact/me/view/list").list_query),
  ],
  ["GET /api/v1/contact/me/view/{view_id}", (u) => u.contactViews().get(ID)],
  [
    "POST /api/v1/contact/me/view",
    (u) => u.contactViews().add(requestExample("POST /api/v1/contact/me/view")),
  ],
  [
    "PATCH /api/v1/contact/me/view/{view_id}",
    (u) =>
      u.contactViews().update(ID, requestExample("PATCH /api/v1/contact/me/view/{view_id}").update),
  ],
  ["DELETE /api/v1/contact/me/view/{view_id}", (u) => u.contactViews().remove(ID)],
];
const SOCKETS = ["GET /api/v1/contact/list/subscribe", "GET /api/v1/contact/me/subscribe"];

test("the SDK calls every route of the file, and only those", () => {
  const called = [...calls.map(([key]) => key), ...SOCKETS].sort();
  assert.deepEqual(called, [...allOperations.keys()].sort());
});

test("person-token-only: exactly the 12 /me operations; the SDK asks them for [] and the others for their x-api-key-scopes", async (t) => {
  const personal = [...allOperations]
    .filter(([, { operation }]) => personTokenOnly(operation))
    .map(([key]) => key)
    .sort();
  assert.equal(personal.length, 12);
  assert.deepEqual(personal, [...personalOperations.keys()].sort());
  for (const [key, { operation }] of allOperations) {
    if (operation["x-person-token-only"] !== undefined) {
      assert.equal(operation["x-person-token-only"], true, key);
    }
    // The mark and the shape agree: no route has one without the other.
    assert.equal(personTokenOnly(operation), operation["x-api-key-scopes"] === undefined, key);
    if (personTokenOnly(operation)) {
      assert.deepEqual(operation.security, [{ ubikToken: [] }], key);
      assert.equal(operation["x-api-key-scopes"], undefined, key);
      assert.equal(operation["x-api-key-rights"], undefined, key);
    } else {
      assert.ok(operation.security[0].ubikToken.length > 0, key);
    }
  }
  // Each HTTP call: the AuthClient is asked for [] exactly when the route is person-token-only.
  for (const [key, call] of calls) {
    const { operation } = entryOf(key);
    const { status, content } = success(operation);
    const httpClient = new FakeHttpClient(response(status, JSON.stringify(content.example)));
    const authClient = new FakeAuthClient();
    await call(new UBIK({ orgId: ORG, authClient, httpClient }));
    assert.equal(authClient.calls[0].length === 0, personTokenOnly(operation), key);
  }
  // The two sockets too.
  const server = await startServer({
    onRequest: () => ({ status: 400, body: "Bad Request\n" }),
    onUpgrade: () => "open",
    onSocket: () => {},
  });
  t.after(() => server.close());
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, host: server.host });
  (await ubik.contacts().subscribe({ onUpdate() {} })).close();
  (await ubik.personalContacts().subscribe({ onUpdate() {} })).close();
  assert.deepEqual(
    authClient.calls,
    SOCKETS.map((key) => fileScopes(entryOf(key))),
  );
  assert.deepEqual(authClient.calls[1], []);
});

/** The file's operation a request went to. */
function keyOf(request) {
  const url = new URL(request.url);
  const keys = [...allOperations.keys()];
  // A literal path first: /contact/me beats /contact/{contact_id}.
  const sorted = keys.sort((a, b) => (a.includes("{") ? 1 : 0) - (b.includes("{") ? 1 : 0));
  for (const key of sorted) {
    const [method, path] = key.split(" ");
    const pattern = new RegExp(`^${path.replace(/\{[^}]+\}/g, "[^/]+")}$`);
    if (method === request.method && pattern.test(url.pathname)) {
      return { key, url };
    }
  }
  assert.fail(`${request.method} ${url.pathname} isn't in the OpenAPI file`);
}

for (const [key, call] of calls) {
  test(`${key}: method, path, query, scopes and body are the file's; the example comes back as is`, async () => {
    const entry = entryOf(key);
    const { status, content } = success(entry.operation);
    const answer = content.example;
    // The service sends no Content-Type that says JSON: the answers come as text.
    const httpClient = new FakeHttpClient(response(status, JSON.stringify(answer)));
    const authClient = new FakeAuthClient();
    const ubik = new UBIK({ orgId: ORG, authClient, httpClient });
    const result = await call(ubik);

    const [request] = httpClient.requests;
    const { key: called, url } = keyOf(request);
    assert.equal(called, key);
    assert.deepEqual(authClient.calls, [fileScopes(entry)]);
    const query = parameters(entry).filter((p) => p.in === "query");
    assert.deepEqual(
      [...url.searchParams.keys()],
      query.map((p) => p.name),
    );
    if (query.some((p) => p.name === "org_id")) {
      assert.equal(url.searchParams.get("org_id"), ORG);
    }
    const bodySchema = entry.operation.requestBody?.content?.["application/json"]?.schema;
    if (bodySchema === undefined) {
      assert.equal(request.body, null);
    } else {
      const body = JSON.parse(request.body);
      validate(entry.file, bodySchema.$ref.split("/").pop(), body);
      assert.deepEqual(body, requestExample(key));
    }

    if (content.schema.$ref === undefined) {
      assert.equal(answer, null);
      assert.equal(result, undefined);
      return;
    }
    validate(entry.file, content.schema.$ref.split("/").pop(), answer);
    if (key.endsWith("/list")) {
      assert.deepEqual(result.data, answer.data);
      assert.equal(result.total, answer.total);
    } else {
      assert.deepEqual(result, answer);
    }
  });
}

test("every 2xx JSON answer is sent with Content-Type text/plain, which the SDK reads as JSON", () => {
  for (const key of calls.map(([k]) => k)) {
    const { operation } = entryOf(key);
    const { content } = success(operation);
    if (content.schema.$ref !== undefined) {
      const status = Object.keys(operation.responses).find((s) => s.startsWith("2"));
      assert.match(
        operation.responses[status].description,
        /Content-Type: text\/plain; read it as JSON/,
        key,
      );
    }
  }
});

/** The body the SDK sends for a call. */
async function sent(call) {
  const httpClient = new FakeHttpClient(response(200, JSON.stringify({ data: [], total: 0 })));
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await call(ubik);
  return JSON.parse(httpClient.requests[0].body);
}

const PHONES = [{ phone_number_e164: "+15145550142", description: "" }];

test("every list_query shape matches the file: no argument, each filter field and operator, each sort field, a page", async () => {
  const shapes = (fields, sortFields, sample) => [
    {},
    { limit: { nb_per_page: 1, page: 3 } },
    { sort: { field_name: "", is_ascending: false } },
    ...sortFields.map((field_name) => ({ sort: { field_name, is_ascending: true } })),
    ...fields.flatMap((field_name) =>
      ["=", "!=", ">", ">=", "<", "<="].map((operator) => ({
        filter: { operation_list: [{ field_name, operator, values: [sample(field_name)] }] },
      })),
    ),
  ];
  const contactFields = ["id", "fullname", "company_name", "creation_timestamp_milli"];
  const value = (field) =>
    field === "creation_timestamp_milli" ? "1793628900000" : field === "favorite" ? "true" : "x";
  for (const query of shapes(contactFields, contactFields, value)) {
    validate("contacts", "ListContactRequest", await sent((u) => u.contacts().list(query)));
    validate(
      "contacts",
      "ListPersonalContactRequest",
      await sent((u) => u.personalContacts().list(query)),
    );
  }
  const viewFields = ["id", "description", "favorite", "creation_timestamp_milli"];
  for (const query of shapes(viewFields, viewFields, value)) {
    validate("contacts", "ListContactViewRequest", await sent((u) => u.contactViews().list(query)));
  }
  // The fields the SDK's types allow are the files' (ContactFieldName, ContactViewFieldName).
  const { schemas } = site.components;
  assert.deepEqual(schemas.ContactOperation.properties.field_name.enum, contactFields);
  assert.deepEqual(schemas.ContactViewOperation.properties.field_name.enum, viewFields);
  assert.deepEqual(
    site.components.schemas.ContactOperation.properties.field_name.enum,
    contactFields,
  );
});

test("every add and update shape matches the file", async () => {
  for (const request of [
    { fullname: "Nathalie Roy", phone_number_list: PHONES },
    { fullname: "Nathalie Roy", company_name: "Toitures Roy", phone_number_list: PHONES },
  ]) {
    validate("contacts", "AddContactRequest", await sent((u) => u.contacts().add(request)));
    validate(
      "contacts",
      "AddPersonalContactRequest",
      await sent((u) => u.personalContacts().add(request)),
    );
  }
  for (const update of [
    {},
    { fullname: { value: "Nathalie Roy" } },
    { company_name: { value: "" } },
    { phone_number_list: { value: PHONES } },
    {
      fullname: { value: "N. Roy" },
      company_name: { value: "Roy" },
      phone_number_list: { value: PHONES },
    },
  ]) {
    validate(
      "contacts",
      "UpdateContactRequest",
      await sent((u) => u.contacts().update(ID, update)),
    );
    validate(
      "contacts",
      "UpdatePersonalContactRequest",
      await sent((u) => u.personalContacts().update(ID, update)),
    );
  }
  const members = [
    { org_id: ORG, resource_type: "EXTENSION", resource_id: ID },
    { org_id: ORG, resource_type: "CONTACT", resource_id: ID },
    { org_id: "", resource_type: "PERSONAL_CONTACT", resource_id: ID },
  ];
  for (const request of [
    { description: "Reception" },
    { description: "Reception", favorite: false, member_list: members },
    { description: "Reception", member_list: [] },
  ]) {
    validate("contacts", "AddContactViewRequest", await sent((u) => u.contactViews().add(request)));
  }
  for (const update of [
    {},
    { description: { value: "Front desk" } },
    { favorite: { value: false } },
    { member_list: { value: members } },
    { member_list: { value: [] } },
  ]) {
    validate(
      "contacts",
      "UpdateContactViewRequest",
      await sent((u) => u.contactViews().update(ID, update)),
    );
  }
});

/** The fields of an interface written by hand in a source file. */
function handFields(file, name) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  const body = source.match(new RegExp(`(?:export )?interface ${name} \\{([\\s\\S]*?)\\n\\}`))[1];
  return [...body.matchAll(/^\s*(\w+)(\??): /gm)].map((m) => `${m[1]}${m[2]}`);
}

test("AddContactRequest is the file's, without org_id (the SDK fills it in)", () => {
  const schema = site.components.schemas.AddContactRequest;
  const required = new Set(schema.required);
  const fromFile = Object.keys(schema.properties)
    .filter((field) => field !== "org_id")
    .map((field) => (required.has(field) ? field : `${field}?`));
  assert.deepEqual(handFields("contact/contacts.ts", "AddContactRequest"), fromFile);
  assert.ok(required.has("org_id"));
});

test("the default order the docs give: the SDK's empty sort, ascending, is by creation time, oldest first", () => {
  for (const name of ["ContactListQuery", "ContactViewListQuery"]) {
    const { sort } = site.components.schemas[name].properties;
    assert.match(
      sort.properties.field_name.description,
      /^The field to sort by\. Empty sorts by creation_timestamp_milli\./,
    );
    assert.match(sort.properties.is_ascending.description, /^true sorts ascending/);
    assert.equal(site.components.schemas.Limit.properties.nb_per_page.maximum, 100);
  }
});

test("the personal routes: no scope, and a 403 for a token that isn't a person's own", () => {
  for (const [key, { operation }] of personalOperations) {
    assert.deepEqual(operation.security, [{ ubikToken: [] }], key);
    assert.equal(operation["x-api-key-scopes"], undefined, key);
    assert.ok(operation.responses["403"], key);
  }
  const forbidden = site.components.responses.ForbiddenMe;
  assert.match(forbidden.description, /API key's or a client's/);
  assert.match(forbidden.description, /impersonating/);
});

test("the sockets: opened with the file's query, the token only in the header", async (t) => {
  const server = await startServer({
    onRequest: () => ({ status: 400, body: "Bad Request\n" }),
    onUpgrade: () => "open",
    onSocket: () => {},
  });
  t.after(() => server.close());
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, host: server.host });
  (await ubik.contacts().subscribe({ onUpdate() {} })).close();
  (await ubik.personalContacts().subscribe({ organizationContacts: true, onUpdate() {} })).close();
  const openings = server.requests.filter((r) => r.kind === "websocket");
  for (const [index, key] of SOCKETS.entries()) {
    const entry = entryOf(key);
    const url = new URL(openings[index].url, server.host);
    assert.equal(url.pathname, entry.path);
    const query = parameters(entry)
      .filter((p) => p.in === "query")
      .map((p) => p.name);
    // access_token is for UBIK's own pages only: the SDK sends the header.
    assert.ok(query.includes("access_token"));
    assert.deepEqual(
      [...url.searchParams.keys()],
      query.filter((name) => name !== "access_token"),
    );
    assert.match(openings[index].headers.authorization, /^Bearer token-\d+$/);
    assert.equal(url.searchParams.get("org_id"), ORG);
    assert.ok(entry.operation.responses["403"]);
  }
  // Following the organization's contacts too takes the scope its own socket takes.
  assert.deepEqual(authClient.calls, [
    fileScopes(entryOf(SOCKETS[0])),
    fileScopes(entryOf(SOCKETS[0])),
  ]);
  const orgId = parameters(entryOf(SOCKETS[1])).find((p) => p.name === "org_id");
  assert.equal(orgId.required, false);
  assert.match(orgId.description, /login:\{org_id\}:rw/);
});

test("the sockets' refusals: the 400 is the route's own text, not the websocket library's « Bad Request »", () => {
  const { operation } = entryOf("GET /api/v1/contact/list/subscribe");
  const ref = operation.responses["400"].$ref.split("/").pop();
  const example = site.components.responses[ref].content["text/plain"].example;
  assert.equal(example, "field org_id cannot be empty");
  assert.notEqual(example.trim(), "Bad Request");
});

test("the sockets' messages are the shape the SDK reads: DATA holds a ChangeNotice, never the item", () => {
  const decode = (message) =>
    JSON.parse(Buffer.from(message.example.data_base64, "base64").toString());
  const examples = {};
  for (const key of SOCKETS) {
    const { operation } = entryOf(key);
    const name = operation.responses["101"].$ref.split("/").pop();
    const message = site.components.responses[name].content["application/json"];
    assert.equal(message.schema.$ref, "#/components/schemas/SocketMessage", key);
    validate("contacts", "SocketMessage", message.example);
    validate("contacts", "ChangeNotice", decode(message));
    examples[key] = { name, notice: decode(message) };
  }
  assert.equal(examples["GET /api/v1/contact/list/subscribe"].name, "SwitchingProtocols");
  assert.equal(examples["GET /api/v1/contact/list/subscribe"].notice.resource_type, "CONTACT");
  // The personal socket's own 101: a PERSONAL_CONTACT notice, org_id empty.
  assert.equal(examples["GET /api/v1/contact/me/subscribe"].name, "SwitchingProtocolsPersonal");
  assert.deepEqual(
    { ...examples["GET /api/v1/contact/me/subscribe"].notice, id: "" },
    { resource_type: "PERSONAL_CONTACT", action: "UPDATE", org_id: "", id: "", seq: 3 },
  );
  assert.deepEqual(site.components.schemas.SocketMessage.properties.type.enum, [
    "PING",
    "PONG",
    "DATA",
    "RECONNECT_SOON",
    "SEQ",
  ]);
  // onSeq's ListSeq, written by hand: the file has it in this text only.
  assert.match(
    site.components.schemas.SocketMessage.properties.data_base64.description,
    /SEQ: \{"seq_list":\[\{"resource_type":"CONTACT","org_id":"[^"]*","seq":\d+\}\]\}/,
  );
  assert.deepEqual(Object.keys(site.components.schemas.ChangeNotice.properties), [
    "resource_type",
    "action",
    "org_id",
    "id",
    "seq",
  ]);
  assert.match(
    site.paths["/api/v1/contact/me/subscribe"].get.description,
    /org_id is empty in these notices/,
  );
  validate("contacts", "ChangeNotice", {
    resource_type: "CONTACT_VIEW",
    action: "REMOVE",
    org_id: "",
    id: ID,
    seq: 1,
  });
});

test("the favorite view before its first save matches ContactView", () => {
  // A shape guard: the file's ContactView must keep accepting this answer, of
  // ringo-contact newFavoriteView (contact/favorite-view.go): reserved id, no
  // description, no creation time, no member.
  validate("contacts", "ContactView", {
    id: "favorite",
    auth_user_email: "julie.gagnon@example.com",
    description: "",
    favorite: true,
    member_list: [],
    creation_timestamp_milli: 0,
  });
});

test("a view answer as the service builds it (only the visible members, a member gone) matches ContactView", () => {
  // Visible: the token's organizations and the personal contacts, whose org_id is ""
  // (CheckMemberList); members of other organizations are never in member_list.
  validate("contacts", "ContactView", {
    id: ID,
    auth_user_email: "julie.gagnon@example.com",
    description: "Reception",
    favorite: false,
    member_list: [
      {
        org_id: "",
        resource_type: "PERSONAL_CONTACT",
        resource_id: ID,
        extension: null,
        contact: { id: ID, fullname: "Denis Côté", company_name: "", phone_number_list: PHONES },
      },
      {
        org_id: ORG,
        resource_type: "EXTENSION",
        resource_id: ID,
        extension: { id: ID, number: 201, description: "Reception" },
        contact: null,
      },
      { org_id: ORG, resource_type: "CONTACT", resource_id: ID, extension: null, contact: null },
    ],
    creation_timestamp_milli: 1793628900000,
  });
  assert.match(
    site.components.schemas.ContactView.properties.member_list.description,
    /^The members you see/,
  );
  assert.equal(site.components.schemas.MemberList.maxItems, 100);
  assert.match(
    site.components.schemas.MemberList.description,
    /at most 100 with those of other organizations/,
  );
});

test("the two contact lists answer data, total and seq, which ListAnswerWithSeq is written for by hand", () => {
  for (const name of ["ListContactResponse", "ListPersonalContactResponse"]) {
    const { properties, required } = site.components.schemas[name];
    assert.deepEqual(Object.keys(properties).sort(), ["data", "seq", "total"], name);
    assert.deepEqual([...required].sort(), ["data", "seq", "total"], name);
    assert.equal(properties.seq.type, "integer", name);
  }
});
