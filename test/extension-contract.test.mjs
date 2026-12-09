// The extensions module against the pinned OpenAPI file (test/openapi/extensions.yaml):
// every route is called with the file's method, path, query, scopes and body
// schema; the file's examples come back as they are; the types written by
// hand say what the file says.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { UBIK } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { FakeAuthClient, FakeHttpClient, jsonResponse } from "./helpers.mjs";

const FILE = new URL("openapi/extensions.yaml", import.meta.url);
const openapi = parse(readFileSync(FILE, "utf8"));
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema(withNullables(structuredClone(openapi)), "extensions");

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
  const check = ajv.getSchema(`extensions#/components/schemas/${schemaName}`);
  assert.ok(check(value), `${schemaName}: ${ajv.errorsText(check.errors)}`);
}

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";
const ID = "5b8e2f4a-9c1d-4e7f-a3b6-2d8c4f1e9a70";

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

function requestExample(key) {
  return operations.get(key).operation.requestBody.content["application/json"].example;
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

/** The file's request example, without the org_id the SDK fills in. */
function withoutOrg(example) {
  const { org_id, ...rest } = example;
  assert.equal(org_id, ORG);
  return rest;
}

/** Each SDK call, with the answer it gets (the file's example). */
const calls = [
  ["GET /api/v1/extension/search", (ubik) => ubik.extensions().search("Reception")],
  [
    "POST /api/v1/extension/list",
    (ubik) => ubik.extensions().list(requestExample("POST /api/v1/extension/list").list_query),
  ],
  ["GET /api/v1/extension/{extension_id}", (ubik) => ubik.extensions().get(ID)],
  [
    "POST /api/v1/extension",
    (ubik) => ubik.extensions().add(withoutOrg(requestExample("POST /api/v1/extension"))),
  ],
  [
    "PATCH /api/v1/extension/{extension_id}",
    (ubik) =>
      ubik.extensions().update(ID, requestExample("PATCH /api/v1/extension/{extension_id}").update),
  ],
  ["DELETE /api/v1/extension/{extension_id}", (ubik) => ubik.extensions().remove(ID)],
];

test("the SDK calls every route of the file, and only those", () => {
  assert.deepEqual(calls.map(([key]) => key).sort(), [...operations.keys()].sort());
});

for (const [key, call] of calls) {
  test(`${key}: method, path, query, scopes and body are the file's; the example comes back as is`, async () => {
    const { operation } = operations.get(key);
    const { status, content } = success(operation);
    const answer = content.example;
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
    // X-Flatten-Response is never sent: answers are always filled in.
    assert.ok(Object.keys(request.headers).every((h) => h.toLowerCase() !== "x-flatten-response"));
    const bodySchema = operation.requestBody?.content?.["application/json"]?.schema;
    if (bodySchema === undefined) {
      assert.equal(request.body, null);
    } else {
      const body = JSON.parse(request.body);
      validate(bodySchema.$ref.split("/").pop(), body);
      assert.deepEqual(body, requestExample(key));
    }

    if (content.schema.$ref === undefined) {
      assert.equal(answer, null);
      assert.equal(result, undefined);
      return;
    }
    validate(content.schema.$ref.split("/").pop(), answer);
    if (key === "POST /api/v1/extension/list") {
      assert.deepEqual(result.data, answer.data);
      assert.equal(result.total, answer.total);
    } else {
      assert.deepEqual(result, answer);
    }
  });
}

test("the list body without arguments matches ListExtensionRequest", async () => {
  const httpClient = new FakeHttpClient(jsonResponse(200, { data: [], total: 0 }));
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await ubik.extensions().list();
  validate("ListExtensionRequest", JSON.parse(httpClient.requests[0].body));
});

test("an update that clears fields with null matches UpdateExtensionRequest", async () => {
  const httpClient = new FakeHttpClient(jsonResponse(200, {}));
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await ubik.extensions().update(ID, {
    description: { value: "Support" },
    general_settings: { owner_email_list: null },
    holidays: null,
  });
  validate("UpdateExtensionRequest", JSON.parse(httpClient.requests[0].body));
});

/** The fields of an interface written by hand in a source file. */
function handFields(file, name) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  const body = source.match(new RegExp(`(?:export )?interface ${name} \\{([\\s\\S]*?)\\n\\}`))[1];
  return [...body.matchAll(/^\s*(\w+)(\??): /gm)].map((m) => `${m[1]}${m[2]}`);
}

test("AddExtensionRequest is the file's, without org_id (the SDK fills it in)", () => {
  const schema = openapi.components.schemas.AddExtensionRequest;
  const required = new Set(schema.required);
  const fromFile = Object.keys(schema.properties)
    .filter((field) => field !== "org_id")
    .map((field) => (required.has(field) ? field : `${field}?`));
  assert.deepEqual(handFields("extension/extensions.ts", "AddExtensionRequest"), fromFile);
  assert.ok(required.has("org_id"));
});

test("ListExtensionQuery: the file's ListQuery parts, and the default order the docs give", () => {
  const { schemas } = openapi.components;
  assert.deepEqual(Object.keys(schemas.ListExtensionRequest.properties), ["org_id", "list_query"]);
  assert.deepEqual(Object.keys(schemas.ListQuery.properties), ["filter", "sort", "limit"]);
  // The SDK sends sort "" ascending when none is given: by number, smallest first.
  assert.equal(
    schemas.Sort.properties.field_name.description,
    "The field to sort by. Empty sorts by number.",
  );
  assert.match(schemas.Sort.properties.is_ascending.description, /^true sorts ascending/);
  assert.equal(schemas.Limit.properties.nb_per_page.maximum, 1000);
});
