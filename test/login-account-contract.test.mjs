// The login accounts module against the pinned OpenAPI file (test/openapi/authentication.yaml):
// every login account route is called with the file's method, path, query, scopes and
// body schema; the file's examples come back as they are; what the README and
// JSDoc say is still what the file says. The file's token route is the API key
// credentials' (test/api-key-credentials.test.mjs).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { UBIK } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { FakeAuthClient, FakeHttpClient, jsonResponse } from "./helpers.mjs";

const FILE = new URL("openapi/authentication.yaml", import.meta.url);
const openapi = parse(readFileSync(FILE, "utf8"));
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema(withNullables(structuredClone(openapi)), "authentication");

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
  const check = ajv.getSchema(`authentication#/components/schemas/${schemaName}`);
  assert.ok(check(value), `${schemaName}: ${ajv.errorsText(check.errors)}`);
}

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";
const EMAIL = "julie.gagnon@example.com";
const GROUP = "9b1f6c2e-5a3d-4f7b-8e1c-2d4a6b8c0e1f";
const TOKEN_ROUTE = "POST /api/v1/auth/oauth/token";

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
  ["POST /api/v1/auth/user/search", (ubik) => ubik.loginAccounts().search("julie")],
  [
    "POST /api/v1/auth/user/list",
    (ubik) => ubik.loginAccounts().list(requestExample("POST /api/v1/auth/user/list").list_query),
  ],
  ["GET /api/v1/auth/user/{b64Email}", (ubik) => ubik.loginAccounts().get(EMAIL)],
  [
    "POST /api/v1/auth/group/list",
    (ubik) => ubik.groups().list(requestExample("POST /api/v1/auth/group/list").list_query),
  ],
  ["GET /api/v1/auth/group/{group_id}", (ubik) => ubik.groups().get(GROUP)],
];

test("the SDK calls every login account and group route of the file; the only other route is the token's", () => {
  assert.deepEqual(
    [...calls.map(([key]) => key), TOKEN_ROUTE].sort(),
    [...operations.keys()].sort(),
  );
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
    if (key.endsWith("/list")) {
      assert.deepEqual(result.data, answer.data);
      assert.equal(result.total, answer.total);
    } else {
      assert.deepEqual(result, answer);
    }
  });
}

test("get sends the answer's email as the file's b64Email: standard base64, as is", async () => {
  const { operation } = operations.get("GET /api/v1/auth/user/{b64Email}");
  const example = success(operation).content.example;
  const httpClient = new FakeHttpClient(jsonResponse(200, example));
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await ubik.loginAccounts().get(example.email);
  const url = new URL(httpClient.requests[0].url);
  assert.equal(url.pathname, `/api/v1/auth/user/${Buffer.from(example.email).toString("base64")}`);
  const param = parameters(operation).find((p) => p.name === "b64Email");
  assert.equal(param.in, "path");
  assert.match(
    param.description,
    /standard alphabet, with =\s+padding\), as is: not percent-encoded/,
  );
  assert.match(param.description, /An encoding with a \/ in it\s+can't be sent/);
});

test("the list body without arguments matches ListUserRequest", async () => {
  const httpClient = new FakeHttpClient(jsonResponse(200, { data: [], total: 0 }));
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await ubik.loginAccounts().list();
  validate("ListUserRequest", JSON.parse(httpClient.requests[0].body));
});

test("the group list body without arguments matches ListGroupRequest; its page is the most the file takes", async () => {
  const httpClient = new FakeHttpClient(jsonResponse(200, { data: [], total: 0 }));
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await ubik.groups().list();
  validate("ListGroupRequest", JSON.parse(httpClient.requests[0].body));
  const { schemas } = openapi.components;
  assert.equal(schemas.Limit.properties.nb_per_page.maximum, 100);
  assert.match(schemas.GroupSort.properties.field_name.description, /Empty sorts by name/);
});

test("the file still says what the README and JSDoc say: list_query parts, empty sort by email, at most 100 per page, search's 100", () => {
  const { schemas } = openapi.components;
  assert.deepEqual(Object.keys(schemas.ListUserRequest.properties), ["org_id", "list_query"]);
  assert.deepEqual(Object.keys(schemas.SearchUserRequest.properties), ["org_id", "q"]);
  assert.deepEqual(Object.keys(schemas.ListQuery.properties), ["filter", "sort", "limit"]);
  // The SDK sends sort "" ascending when none is given: by email, ascending.
  assert.equal(
    schemas.Sort.properties.field_name.description,
    "The field to sort by. Empty sorts by email.",
  );
  assert.equal(
    schemas.Sort.properties.is_ascending.description,
    "true sorts ascending; false (or left out) sorts descending.",
  );
  // The SDK's default page is 100, the most this route takes.
  assert.equal(schemas.Limit.properties.nb_per_page.maximum, 100);
  assert.match(
    operations.get("POST /api/v1/auth/user/search").operation.description,
    /You get the first 100 matches, best first/,
  );
});
