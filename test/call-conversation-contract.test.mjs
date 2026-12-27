// The call conversations module against the pinned OpenAPI file
// (test/openapi/call-conversations.yaml, the developer site's build): every
// route is called with the file's method, path, query, scopes and body
// schema; the file's examples come back as they are; the socket opens as the
// file says and its messages are what the SDK reads.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ApiKeyCredentials, UBIK } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { FakeAuthClient, FakeHttpClient, jsonResponse, newKeyFile, response } from "./helpers.mjs";
import { startServer } from "./websocket-server.mjs";

const site = parse(
  readFileSync(new URL("openapi/call-conversations.yaml", import.meta.url), "utf8"),
);
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema(withNullables(structuredClone(site)), "conversation");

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

function validate(ref, value) {
  const check = ajv.getSchema(`conversation${ref}`);
  assert.ok(check(value), `${ref}: ${ajv.errorsText(check.errors)}`);
}

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";
const ID = "0f6a2d8c-4b9e-4c3a-8e1f-7d5b3a9c2e64";
const ROUTE = "/api/v1/call-conversation/{call_conversation_id}";
const SOCKET = `GET ${ROUTE}/subscribe`;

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

const forOrg = (scopes) => scopes.map((scope) => scope.replace("{org_id}", ORG));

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

/** Each SDK call (but the socket), with the file's request example. */
const calls = [
  [`GET ${ROUTE}`, (c) => c.get(ID)],
  [`GET ${ROUTE}/messages/list`, (c) => c.listMessages(ID)],
  [`POST ${ROUTE}/message`, (c, body) => c.addMessage(ID, body)],
  [`POST ${ROUTE}/read`, (c, body) => c.markRead(ID, body.sequence_id)],
  [`POST ${ROUTE}/reaction`, (c, body) => c.react(ID, body.message_id, body.emoji)],
  [`POST ${ROUTE}/invitation`, (c, body) => c.addInvitation(ID, body.user_id)],
];

test("the SDK calls every route of the file, and only those", () => {
  assert.deepEqual([...calls.map(([key]) => key), SOCKET].sort(), [...operations.keys()].sort());
});

test("the writes are person-token-only; the reads are open to an API key, and to a person with login alone", () => {
  for (const [key, { operation }] of operations) {
    const isWrite = key.startsWith("POST ");
    assert.equal(operation["x-person-token-only"], isWrite ? true : undefined, key);
    assert.equal(operation["x-api-key-scopes"] === undefined, isWrite, key);
    // One of the file's scope sets is login alone: a person without the call history right.
    assert.ok(
      operation.security.some(({ ubikToken }) => ubikToken.join() === "login:{org_id}:rw"),
      key,
    );
  }
});

for (const [key, call] of calls) {
  test(`${key}: method, path, query, scopes and body are the file's; the example comes back as is`, async () => {
    const { path, operation } = operations.get(key);
    const status = Object.keys(operation.responses).find((s) => s.startsWith("2"));
    const json = operation.responses[status].content?.["application/json"];
    const text = json === undefined ? "" : JSON.stringify(json.example);
    const answer = () => response(Number(status), text, { "Content-Type": "text/plain" });
    const example = operation.requestBody && requestExample(key);

    // A person: the app's own authClient.
    const httpClient = new FakeHttpClient(answer());
    const authClient = new FakeAuthClient();
    const ubik = new UBIK({ orgId: ORG, authClient, httpClient });
    const result = await call(ubik.callConversations(), example);
    const [request] = httpClient.requests;
    const { key: called, url } = operationOf(request);
    assert.equal(called, key);
    assert.deepEqual(authClient.calls, [[`login:${ORG}:rw`]]);
    const query = parameters(operation).filter((p) => p.in === "query");
    assert.deepEqual(
      [...url.searchParams.keys()],
      query.filter((p) => p.required).map((p) => p.name),
    );
    assert.equal(url.searchParams.get("org_id"), ORG);

    if (example === undefined) {
      assert.equal(request.body, null);
    } else {
      const pointer = `#/paths/${path.replaceAll("/", "~1").replaceAll("{", "%7B").replaceAll("}", "%7D")}/post/requestBody/content/application~1json/schema`;
      validate(pointer, JSON.parse(request.body));
      assert.deepEqual(JSON.parse(request.body), example);
    }
    if (json === undefined) {
      assert.equal(result, undefined);
    } else {
      validate(json.schema.$ref, json.example);
      assert.deepEqual(result, json.example);
    }

    // An API key: the file's x-api-key-scopes, on the routes that take one.
    if (operation["x-api-key-scopes"] !== undefined) {
      const keyHttp = new FakeHttpClient(
        jsonResponse(200, { access_token: "t", token_type: "Bearer", expires_in: 900 }),
        answer(),
      );
      const credentials = ApiKeyCredentials.fromJSON(newKeyFile().file);
      const withKey = new UBIK({ orgId: ORG, credentials, httpClient: keyHttp });
      await call(withKey.callConversations(), example);
      assert.deepEqual(
        new URLSearchParams(keyHttp.requests[0].body).get("scope").split(" "),
        forOrg(operation["x-api-key-scopes"]).sort(),
      );
    }
  });
}

test("the cursor listMessages sends is the file's query parameter, and the file says an empty next_cursor is the last page", async () => {
  const { operation } = operations.get(`GET ${ROUTE}/messages/list`);
  const cursor = parameters(operation).find((p) => p.name === "cursor");
  const httpClient = new FakeHttpClient(
    response(200, JSON.stringify({ messages: [], next_cursor: "", read_status_list: [] })),
  );
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await ubik.callConversations().listMessages(ID, "k1");
  assert.equal(new URL(httpClient.requests[0].url).searchParams.get(cursor.name), "k1");
  assert.equal(cursor.in, "query");
  assert.equal(cursor.required, false);
  assert.match(
    site.components.schemas.MessageList.properties.next_cursor.description,
    /empty on the last page/,
  );
});

test("AddMessageRequest (written by hand) has the file's fields, the same ones required", () => {
  const { schema } = operations.get(`POST ${ROUTE}/message`).operation.requestBody.content[
    "application/json"
  ];
  assert.deepEqual(Object.keys(schema.properties), [
    "message_type",
    "payload",
    "mention_user_id_list",
    "reply_to_message_id",
  ]);
  assert.deepEqual(schema.required, ["message_type", "payload"]);
  assert.deepEqual(schema.properties.message_type.enum, ["MARKDOWN"]);
  assert.deepEqual(Object.keys(schema.properties.payload.properties), ["markdown"]);
});

test("the socket: opened with the file's query, the token only in the header", async (t) => {
  const server = await startServer({
    onRequest: () => ({ status: 400, body: "Bad Request\n" }),
    onUpgrade: () => "open",
    onSocket: () => {},
  });
  t.after(() => server.close());
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), host: server.host });
  (await ubik.callConversations().subscribe(ID, { onUpdate() {} })).close();
  const [opening] = server.requests.filter((r) => r.kind === "websocket");
  const { path, operation } = operations.get(SOCKET);
  const url = new URL(opening.url, server.host);
  assert.equal(url.pathname, path.replace("{call_conversation_id}", ID));
  const query = parameters(operation)
    .filter((p) => p.in === "query")
    .map((p) => p.name);
  // access_token is for UBIK's own pages only: the SDK sends the header.
  assert.ok(query.includes("access_token"));
  assert.deepEqual(
    [...url.searchParams.keys()],
    query.filter((name) => name !== "access_token"),
  );
  assert.match(opening.headers.authorization, /^Bearer token-\d+$/);
});

test("the socket's messages are the shape the SDK reads: DATA holds a ChangeNotice, never the message", () => {
  const { operation } = operations.get(SOCKET);
  const name = operation.responses["101"].$ref.split("/").pop();
  const message = site.components.responses[name].content["application/json"];
  validate(message.schema.$ref, message.example);
  const notice = JSON.parse(Buffer.from(message.example.data_base64, "base64").toString());
  validate("#/components/schemas/ChangeNotice", notice);
  assert.deepEqual(notice, {
    resource_type: "call-conversation",
    action: "ADD",
    org_id: ORG,
    id: ID,
  });
  assert.deepEqual(site.components.schemas.SocketMessage.properties.type.enum, [
    "PING",
    "PONG",
    "DATA",
    "RECONNECT_SOON",
  ]);
});
