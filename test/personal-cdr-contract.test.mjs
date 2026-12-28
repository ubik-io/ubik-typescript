// The personal CDRs against the pinned OpenAPI file (test/openapi/call-history.yaml,
// the developer site's build): every /api/v1/cdr/me route is called with the
// file's method, path, query, scopes and body schema; the file's examples come
// back as they are; every request shape the SDK can send matches the file's
// request schema; the socket opens as the file says and its messages are what
// the SDK reads.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { UBIK } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { FakeAuthClient, FakeHttpClient, response } from "./helpers.mjs";
import { startServer } from "./websocket-server.mjs";

const site = parse(readFileSync(new URL("openapi/call-history.yaml", import.meta.url), "utf8"));
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema(withNullables(structuredClone(site)), "call-history");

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
  const check = ajv.getSchema(`call-history#/components/schemas/${schemaName}`);
  assert.ok(check(value), `${schemaName}: ${ajv.errorsText(check.errors)}`);
}

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";
const ID = "3f6c1a9e-8b2d-4e7f-9a1c-5d3b2e8f4a6c";
const SOCKET = "GET /api/v1/cdr/me/subscribe";

/** The file's personal operations: "METHOD /path/{param}" → { path, operation }. */
const operations = new Map();
for (const [path, item] of Object.entries(site.paths)) {
  if (!path.startsWith("/api/v1/cdr/me")) {
    continue;
  }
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
const LIST = "POST /api/v1/cdr/me/list";
const UPDATE = "PATCH /api/v1/cdr/me/{id}";
const UPDATE_ALL = "PATCH /api/v1/cdr/me";
const calls = [
  [LIST, (u) => u.personalCdrs().list(withoutOrg(LIST))],
  ["GET /api/v1/cdr/me/{id}", (u) => u.personalCdrs().get(ID)],
  [
    "GET /api/v1/cdr/me/{id}/recording/{recording_session_id}",
    (u) => u.personalCdrs().getRecording(ID, "f0e02be9-ea12-528c-a1a6-8beb4b084a50"),
  ],
  [UPDATE, (u) => u.personalCdrs().update(ID, requestExample(UPDATE).update)],
  [UPDATE_ALL, (u) => u.personalCdrs().updateAll(withoutOrg(UPDATE_ALL))],
];

/** The file's request example, without the org_id the client sends. */
function withoutOrg(key) {
  const { org_id, ...request } = requestExample(key);
  assert.equal(org_id, ORG);
  return request;
}

test("the SDK calls every personal route of the file, and only those", () => {
  assert.deepEqual([...calls.map(([key]) => key), SOCKET].sort(), [...operations.keys()].sort());
});

test("every personal route is person-token-only, with login:{org_id}:rw alone", () => {
  for (const [key, { operation }] of operations) {
    assert.deepEqual(fileScopes(operation), [`login:${ORG}:rw`], key);
    assert.ok(operation.responses["403"], key);
  }
});

for (const [key, call] of calls) {
  test(`${key}: method, path, query, scopes and body are the file's; the example comes back as is`, async () => {
    const { operation } = operations.get(key);
    // updateAll's 200 has no body.
    const json = operation.responses["200"].content?.["application/json"];
    const httpClient = new FakeHttpClient(
      response(200, json === undefined ? "" : JSON.stringify(json.example), {
        "Content-Type": "text/plain",
      }),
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
    // X-Flatten-Response is optional, and never sent.
    const headers = Object.keys(request.headers).map((name) => name.toLowerCase());
    for (const header of parameters(operation).filter((p) => p.in === "header")) {
      assert.equal(header.required, false, `${header.name} is optional`);
      assert.ok(!headers.includes(header.name.toLowerCase()), `${header.name} isn't sent`);
    }
    const bodySchema = operation.requestBody?.content?.["application/json"]?.schema;
    if (bodySchema === undefined) {
      assert.equal(request.body, null);
    } else {
      const body = JSON.parse(request.body);
      validate(bodySchema.$ref.split("/").pop(), body);
      assert.deepEqual(body, requestExample(key));
    }

    if (json === undefined) {
      assert.equal(key, UPDATE_ALL);
      assert.equal(result, undefined);
      return;
    }
    validate(json.schema.$ref.split("/").pop(), json.example);
    if (key === LIST) {
      assert.deepEqual(result.data, json.example.data);
      assert.equal(result.total, json.example.total);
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

test("every list shape the SDK sends matches ListMeCDRRequest: no argument, each filter, the sort", async () => {
  const filter = (field_name, operator, value) => ({
    filter: { operation_list: [{ field_name, operator, values: [value] }] },
  });
  const requests = [
    undefined,
    { resource_type: "USER" },
    { list_query: filter("call_conversation_id", "=", ID) },
    { resource_type: "PHONE", list_query: filter("resource_id", "=", ID) },
    { resource_type: "USER", list_query: filter("direction", "!=", "INTERNAL") },
    ...["NEW", "OPENED"].map((state) => ({
      resource_type: "USER",
      list_query: filter("missed_call_state", "=", state),
    })),
    ...["<", "<=", ">", ">="].map((operator) => ({
      resource_type: "USER",
      list_query: filter("start_timestamp_milli", operator, "1790827200000"),
    })),
    {
      resource_type: "USER",
      list_query: {
        sort: { field_name: "start_timestamp_milli", is_ascending: true },
        limit: { nb_per_page: 1, page: 3 },
      },
    },
    { resource_type: "USER", list_query: { sort: { field_name: "", is_ascending: false } } },
  ];
  for (const request of requests) {
    validate("ListMeCDRRequest", await sent((u) => u.personalCdrs().list(request)));
  }
  assert.equal(
    site.components.schemas.MeListQuery.properties.limit.properties.nb_per_page.maximum,
    100,
  );
});

test("the requests typed by hand have the file's fields but org_id", () => {
  const fields = (schema) => Object.keys(site.components.schemas[schema].properties);
  assert.deepEqual(fields("ListMeCDRRequest"), ["org_id", "resource_type", "list_query"]);
  assert.deepEqual(fields("MeListQuery"), ["filter", "sort", "limit"]);
  assert.deepEqual(fields("UpdateMeCDRRequest"), ["org_id", "update"]);
  assert.deepEqual(fields("UpdateMeCDRsRequest"), [
    "org_id",
    "to_created_timestamp_milli",
    "update",
  ]);
  assert.deepEqual(fields("ListMeCDRResponse"), ["data", "total"]);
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
  (await ubik.personalCdrs().subscribe({ onUpdate() {} })).close();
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

test("the socket's messages are the shape the SDK reads: DATA holds a ChangeNotice, never the CDR", () => {
  const { operation } = operations.get(SOCKET);
  const name = operation.responses["101"].$ref.split("/").pop();
  const message = site.components.responses[name].content["application/json"];
  assert.equal(message.schema.$ref, "#/components/schemas/SocketMessage");
  validate("SocketMessage", message.example);
  const notice = JSON.parse(Buffer.from(message.example.data_base64, "base64").toString());
  validate("ChangeNotice", notice);
  assert.deepEqual(notice, {
    resource_type: "CDR",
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
  assert.deepEqual(site.components.schemas.ChangeNotice.properties.action.enum, ["ADD", "UPDATE"]);
});
