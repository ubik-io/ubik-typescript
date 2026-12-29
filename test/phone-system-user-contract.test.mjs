// The phone system users module against the pinned OpenAPI file
// (test/openapi/phone-system-users.yaml): every route is called with the
// file's method, path, query, scopes and body schema; the file's examples come
// back as they are; what the README and JSDoc say is still what the file says.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { UBIK } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { FakeAuthClient, FakeHttpClient, jsonResponse } from "./helpers.mjs";

const FILE = new URL("openapi/phone-system-users.yaml", import.meta.url);
const openapi = parse(readFileSync(FILE, "utf8"));
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema(withNullables(structuredClone(openapi)), "phone-system-users");

/**
 * OpenAPI 3.0's `nullable` next to allOf/$ref (no type), which Ajv refuses,
 * as JSON Schema's "this, or null".
 */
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
  const check = ajv.getSchema(`phone-system-users#/components/schemas/${schemaName}`);
  assert.ok(check(value), `${schemaName}: ${ajv.errorsText(check.errors)}`);
}

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";
const USER = "e8f6a65d-7b33-55ee-ad17-5b11f8a459b2";

/** The file's operations: "METHOD /path/{param}" → operation. */
const operations = new Map();
for (const [path, item] of Object.entries(openapi.paths)) {
  for (const [method, operation] of Object.entries(item)) {
    if (operation?.responses !== undefined) {
      operations.set(`${method.toUpperCase()} ${path}`, { path, operation });
    }
  }
}

/** The operation's success status and its JSON content. */
function success(operation) {
  const status = Object.keys(operation.responses).find((s) => s.startsWith("2"));
  return {
    status: Number(status),
    content: operation.responses[status].content["application/json"],
  };
}

/** The file's request example (the first of its examples when it has several). */
function requestExample(key) {
  const media = operations.get(key).operation.requestBody.content["application/json"];
  return media.example ?? Object.values(media.examples)[0].value;
}

function parameters(operation) {
  return (operation.parameters ?? []).map((p) =>
    p.$ref === undefined ? p : openapi.components.parameters[p.$ref.split("/").pop()],
  );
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

/** Each SDK call, with the answer it gets (the file's example). */
const calls = [
  ["GET /api/v1/user/search", (ubik) => ubik.phoneSystemUsers().search("Julie")],
  [
    "POST /api/v1/user/list",
    (ubik) => ubik.phoneSystemUsers().list(requestExample("POST /api/v1/user/list").list_query),
  ],
  ["GET /api/v1/user/{user_id}", (ubik) => ubik.phoneSystemUsers().get(USER)],
];

test("the SDK calls every route of the file", () => {
  assert.deepEqual(calls.map(([key]) => key).sort(), [...operations.keys()].sort());
});

for (const [key, call] of calls) {
  test(`${key}: method, path, query, scopes and body are the file's; the example comes back as is`, async () => {
    const { operation } = operations.get(key);
    const { status, content } = success(operation);
    const answer =
      content.example !== undefined
        ? content.example
        : Object.values(content.examples ?? {})[0]?.value;
    const httpClient = new FakeHttpClient(jsonResponse(status, answer));
    const authClient = new FakeAuthClient();
    const ubik = new UBIK({ orgId: ORG, authClient, httpClient });
    const result = await call(ubik);

    const [request] = httpClient.requests;
    const { key: called, url } = operationOf(request);
    assert.equal(called, key);
    assert.deepEqual(authClient.calls, [
      operation["x-api-key-scopes"].map((scope) => scope.replace("{org_id}", ORG)),
    ]);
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

    validate(content.schema.$ref.split("/").pop(), answer);
    if (key === "POST /api/v1/user/list") {
      assert.deepEqual(result.data, answer.data);
      assert.equal(result.total, answer.total);
    } else {
      assert.deepEqual(result, answer);
    }
  });
}

test("the list body without arguments matches ListUserRequest", async () => {
  const httpClient = new FakeHttpClient(jsonResponse(200, { data: [], total: 0 }));
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await ubik.phoneSystemUsers().list();
  validate("ListUserRequest", JSON.parse(httpClient.requests[0].body));
});

test("the list body takes every filter field, sort field and operator of the file", async () => {
  const { Operation, Sort } = openapi.components.schemas;
  const fields = Operation.properties.field_name.enum;
  assert.deepEqual(Sort.properties.field_name.enum, ["", ...fields]);
  for (const field_name of fields) {
    for (const operator of Operation.properties.operator.enum) {
      const httpClient = new FakeHttpClient(jsonResponse(200, { data: [], total: 0 }));
      const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
      await ubik.phoneSystemUsers().list({
        filter: { operation_list: [{ field_name, operator, values: ["1"] }] },
        sort: { field_name, is_ascending: false },
      });
      validate("ListUserRequest", JSON.parse(httpClient.requests[0].body));
    }
  }
});

test("the file still says what the README and JSDoc say: search's 100 and its empty fields, no billing identity, at most 100 per page", () => {
  const { schemas } = openapi.components;
  assert.deepEqual(Object.keys(schemas.ListUserRequest.properties), ["org_id", "list_query"]);
  assert.deepEqual(Object.keys(schemas.ListQuery.properties), ["filter", "sort", "limit"]);
  assert.equal(schemas.Limit.properties.nb_per_page.maximum, 100);
  // Left out, the API sorts by fullname descending: the SDK sends its own default.
  assert.equal(
    schemas.ListQuery.properties.sort.description,
    "The order. Left out, by fullname, descending.",
  );
  assert.match(
    schemas.Operation.properties.field_name.description,
    /an\s+empty\s+value\s+with\s+=\s+finds\s+the\s+users\s+without\s+one/,
  );
  const search = operations.get("GET /api/v1/user/search").operation.description;
  assert.match(search, /You get the first 100 matches and how many match in all/);
  assert.match(
    search,
    /language is always empty, call_recording_enabled is\s+always false and call_recording_updated_timestamp_milli is always 0/,
  );
  assert.match(
    schemas.GetUserResponse.properties.auth_user.description,
    /null when the user has none/,
  );
  assert.match(
    schemas.GetUserResponse.properties.billing_identity.description,
    /null when they aren't categorized/,
  );
});
