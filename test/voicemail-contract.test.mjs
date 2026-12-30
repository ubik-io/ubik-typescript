// The voicemail module against the pinned OpenAPI file
// (test/openapi/voicemail.yaml, the developer site's build): every route is
// called with the file's method, path, query, scopes and body schema; the
// file's examples come back as they are; every request shape the SDK can send
// matches the file's request schema; the socket opens as the file says and
// its messages are what the SDK reads.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { UBIK } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { FakeAuthClient, FakeHttpClient, response } from "./helpers.mjs";
import { startServer } from "./websocket-server.mjs";

const site = parse(readFileSync(new URL("openapi/voicemail.yaml", import.meta.url), "utf8"));
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema(withNullables(structuredClone(site)), "voicemail");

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

function validate(schemaName, value) {
  const check = ajv.getSchema(`voicemail#/components/schemas/${schemaName}`);
  assert.ok(check(value), `${schemaName}: ${ajv.errorsText(check.errors)}`);
}

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";
const ID = "1c4e8a2f-6b3d-4f7a-9e15-2d8b6c0a4f31";
const SOCKET = "GET /api/v1/voicemail/me/subscribe";

/** The file's operations: "METHOD /path/{param}" → { path, operation }. */
const operations = new Map();
for (const [path, item] of Object.entries(site.paths)) {
  for (const [method, operation] of Object.entries(item)) {
    if (operation?.responses !== undefined) {
      operations.set(`${method.toUpperCase()} ${path}`, { path, operation });
    }
  }
}

function parameters(operation) {
  return (operation.parameters ?? []).map((p) =>
    p.$ref === undefined ? p : site.components.parameters[p.$ref.split("/").pop()],
  );
}

function requestExample(key) {
  return operations.get(key).operation.requestBody.content["application/json"].example;
}

/**
 * The scopes the file says a route needs: its security, the one list of a
 * person-token-only route (it has no x-api-key-scopes).
 */
function fileScopes(operation) {
  assert.equal(operation["x-person-token-only"], true);
  assert.equal(operation["x-api-key-scopes"], undefined);
  assert.equal(operation.security.length, 1);
  return operation.security[0].ubikToken.map((scope) => scope.replace("{org_id}", ORG));
}

/** The file's operation a request went to. */
function operationOf(request) {
  const url = new URL(request.url);
  for (const [key, { path, operation }] of operations) {
    const [method] = key.split(" ");
    const pattern = new RegExp(`^${path.replace(/\{[^}]+\}/g, "[^/]+")}$`);
    if (method === request.method && pattern.test(url.pathname)) {
      return { key, operation, url };
    }
  }
  assert.fail(`${request.method} ${url.pathname} isn't in the OpenAPI file`);
}

/** Each SDK call (but the socket), with the answer it gets (the file's example). */
const calls = [
  [
    "POST /api/v1/voicemail/me/list",
    (u) => u.personalVoicemail().list(requestExample("POST /api/v1/voicemail/me/list").list_query),
  ],
  ["GET /api/v1/voicemail/me/{message_id}", (u) => u.personalVoicemail().get(ID)],
  [
    "PATCH /api/v1/voicemail/me/{message_id}",
    (u) =>
      u
        .personalVoicemail()
        .update(ID, requestExample("PATCH /api/v1/voicemail/me/{message_id}").update),
  ],
  ["GET /api/v1/voicemail/me/{message_id}/audio", (u) => u.personalVoicemail().downloadAudio(ID)],
];

test("the SDK calls every route of the file, and only those", () => {
  assert.deepEqual([...calls.map(([key]) => key), SOCKET].sort(), [...operations.keys()].sort());
});

test("every route is person-token-only, with login:{org_id}:rw alone", () => {
  for (const [key, { operation }] of operations) {
    assert.deepEqual(fileScopes(operation), [`login:${ORG}:rw`], key);
    assert.ok(operation.responses["403"], key);
  }
  const forbidden = site.components.responses.ForbiddenMe.description;
  assert.match(forbidden, /API key's or a client's/);
  assert.match(forbidden, /impersonating/);
});

for (const [key, call] of calls) {
  test(`${key}: method, path, query, scopes and body are the file's; the example comes back as is`, async () => {
    const { operation } = operations.get(key);
    const status = Object.keys(operation.responses).find((s) => s.startsWith("2"));
    const content = operation.responses[status].content;
    const json = content["application/json"];
    // The audio's answer is the MP3, not JSON: no example.
    const isFile = json === undefined;
    const httpClient = new FakeHttpClient(
      isFile
        ? response(Number(status), "ID3", { "Content-Type": "audio/mpeg" })
        : response(Number(status), JSON.stringify(json.example), { "Content-Type": "text/plain" }),
    );
    const authClient = new FakeAuthClient();
    const ubik = new UBIK({ orgId: ORG, authClient, httpClient });
    const result = await call(ubik);

    const [request] = httpClient.requests;
    const { key: called, url } = operationOf(request);
    assert.equal(called, key);
    assert.deepEqual(authClient.calls, [fileScopes(operation)]);
    const query = parameters(operation).filter((p) => p.in === "query");
    assert.deepEqual(
      [...url.searchParams.keys()],
      query.map((p) => p.name),
    );
    if (query.some((p) => p.name === "org_id")) {
      assert.equal(url.searchParams.get("org_id"), ORG);
    }
    const bodySchema = operation.requestBody?.content?.["application/json"]?.schema;
    if (bodySchema === undefined) {
      assert.equal(request.body, null);
    } else {
      const body = JSON.parse(request.body);
      validate(bodySchema.$ref.split("/").pop(), body);
      assert.deepEqual(body, requestExample(key));
    }

    if (isFile) {
      assert.deepEqual(Object.keys(content), [request.headers.Accept]);
      assert.equal(await new Response(result).text(), "ID3");
      return;
    }
    validate(json.schema.$ref.split("/").pop(), json.example);
    if (key === "POST /api/v1/voicemail/me/list") {
      assert.deepEqual(result.data, json.example.data);
      assert.equal(result.total, json.example.total);
      assert.deepEqual(result.dst_extension_list, json.example.dst_extension_list);
      assert.deepEqual(result.seq_list, json.example.seq_list);
      assert.deepEqual(
        result.seq_list.map((s) => s.dst_extension_id),
        result.dst_extension_list.map((m) => m.id),
      );
    } else {
      assert.deepEqual(result, json.example);
    }
  });
}

/** The body the SDK sends for one call. */
async function sent(call) {
  const httpClient = new FakeHttpClient(
    response(200, JSON.stringify({ data: [], total: 0 }), { "Content-Type": "text/plain" }),
  );
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await call(ubik);
  return JSON.parse(httpClient.requests[0].body);
}

test("every list shape the SDK sends matches ListMeVoicemailRequest: no argument, each filter, the sort", async () => {
  const queries = [
    undefined,
    {
      filter: { operation_list: [{ field_name: "is_archived", operator: "=", values: ["false"] }] },
    },
    {
      filter: {
        operation_list: [{ field_name: "dst_extension_id", operator: "=", values: [ID, ID] }],
      },
    },
    ...["<", "<=", ">", ">="].map((operator) => ({
      filter: {
        operation_list: [
          { field_name: "creation_timestamp_milli", operator, values: ["1794268800000"] },
        ],
      },
    })),
    { sort: { field_name: "creation_timestamp_milli", is_ascending: true } },
    { sort: { field_name: "", is_ascending: false }, limit: { nb_per_page: 1, page: 3 } },
  ];
  for (const query of queries) {
    validate("ListMeVoicemailRequest", await sent((u) => u.personalVoicemail().list(query)));
  }
});

test("both updates the SDK sends match UpdateMeMessageRequest", async () => {
  for (const value of [true, false]) {
    validate(
      "UpdateMeMessageRequest",
      await sent((u) => u.personalVoicemail().update(ID, { is_archived: { value } })),
    );
  }
});

test("the file says an empty sort is newest first, the order the SDK's default list relies on", () => {
  const { sort } = site.components.schemas.MeListQuery.properties;
  assert.equal(sort.$ref, "#/components/schemas/MeSort");
  assert.match(
    site.components.schemas.MeSort.properties.field_name.description,
    /^The field to sort by\. Empty sorts newest first, whatever is_ascending says\./,
  );
  assert.equal(site.components.schemas.Limit.properties.nb_per_page.maximum, 100);
});

test("the audio's 409: the only 409, its text « voicemail is EXPIRED »", () => {
  for (const [key, { operation }] of operations) {
    if (key !== "GET /api/v1/voicemail/me/{message_id}/audio") {
      assert.equal(operation.responses["409"], undefined, key);
    }
  }
  const conflict = operations.get("GET /api/v1/voicemail/me/{message_id}/audio").operation
    .responses["409"];
  assert.equal(conflict.content["text/plain"].example, "voicemail is EXPIRED");
});

test("the socket: opened with the file's query, the token only in the header", async (t) => {
  const server = await startServer({
    onRequest: () => ({ status: 400, body: "Bad Request\n" }),
    onUpgrade: () => "open",
    onSocket: () => {},
  });
  t.after(() => server.close());
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, host: server.host });
  (await ubik.personalVoicemail().subscribe({ onUpdate() {} })).close();
  const [opening] = server.requests.filter((r) => r.kind === "websocket");
  const { path, operation } = operations.get(SOCKET);
  const url = new URL(opening.url, server.host);
  assert.equal(url.pathname, path);
  const query = parameters(operation)
    .filter((p) => p.in === "query")
    .map((p) => p.name);
  // access_token is for UBIK's own pages only: the SDK sends the header.
  assert.ok(query.includes("access_token"));
  assert.deepEqual(
    [...url.searchParams.keys()],
    query.filter((name) => name !== "access_token"),
  );
  assert.equal(url.searchParams.get("org_id"), ORG);
  assert.match(opening.headers.authorization, /^Bearer token-\d+$/);
  assert.deepEqual(authClient.calls, [fileScopes(operation)]);
});

test("the socket's messages are the shape the SDK reads: DATA holds a ChangeNotice, never the message", () => {
  const { operation } = operations.get(SOCKET);
  const name = operation.responses["101"].$ref.split("/").pop();
  const message = site.components.responses[name].content["application/json"];
  assert.equal(message.schema.$ref, "#/components/schemas/SocketMessage");
  validate("SocketMessage", message.example);
  const notice = JSON.parse(Buffer.from(message.example.data_base64, "base64").toString());
  validate("ChangeNotice", notice);
  assert.deepEqual(notice, {
    resource_type: "VOICEMAIL_MESSAGE",
    action: "UPDATE",
    org_id: ORG,
    id: ID,
  });
  // The mailboxes' notice, without an id.
  validate("ChangeNotice", {
    resource_type: "DST_EXTENSION_LIST",
    action: "UPDATE",
    org_id: ORG,
    id: "",
  });
  assert.deepEqual(site.components.schemas.ChangeNotice.properties.resource_type.enum, [
    "VOICEMAIL_MESSAGE",
    "DST_EXTENSION_LIST",
  ]);
  assert.deepEqual(site.components.schemas.SocketMessage.properties.type.enum, [
    "PING",
    "PONG",
    "DATA",
    "RECONNECT_SOON",
    "SEQ",
  ]);
  // onSeq's SeqList, written by hand: the file has it in this text only.
  assert.match(
    site.components.schemas.SocketMessage.properties.data_base64.description,
    /SEQ: \{"dst_extension_list":\[\.\.\.\],"seq_list":\[\.\.\.\]\}, as in the answer of List your voicemail messages/,
  );
  assert.deepEqual(site.components.schemas.ChangeNotice.properties.action.enum, ["ADD", "UPDATE"]);
});
