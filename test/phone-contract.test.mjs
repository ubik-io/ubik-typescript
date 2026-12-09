// The phones module against the pinned OpenAPI file (test/openapi/phones.yaml):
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

const FILE = new URL("openapi/phones.yaml", import.meta.url);
const openapi = parse(readFileSync(FILE, "utf8"));
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema(withNullables(structuredClone(openapi)), "phones");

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
  const check = ajv.getSchema(`phones#/components/schemas/${schemaName}`);
  assert.ok(check(value), `${schemaName}: ${ajv.errorsText(check.errors)}`);
}

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";
const ID = "fd1e353a-83ab-52e5-8859-1de5fecad017";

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

/** The file's request example, without the org_id the SDK fills in. */
function withoutOrg(example) {
  const { org_id, ...rest } = example;
  assert.equal(org_id, ORG);
  return rest;
}

/** Each SDK call, with the answer it gets (the file's example). */
const calls = [
  ["GET /api/v1/phone/profile/search", (ubik) => ubik.phones().search("Reception")],
  [
    "POST /api/v1/phone/profile/list",
    (ubik) => ubik.phones().list(requestExample("POST /api/v1/phone/profile/list").list_query),
  ],
  ["GET /api/v1/phone/profile/{phone_id}", (ubik) => ubik.phones().get(ID)],
  [
    "POST /api/v1/phone/profile",
    (ubik) => ubik.phones().add(withoutOrg(requestExample("POST /api/v1/phone/profile"))),
  ],
  [
    "PATCH /api/v1/phone/profile/{phone_id}",
    (ubik) =>
      ubik
        .phones()
        .update(ID, withoutOrg(requestExample("PATCH /api/v1/phone/profile/{phone_id}"))),
  ],
  ["DELETE /api/v1/phone/profile/{phone_id}", (ubik) => ubik.phones().remove(ID)],
];

test("the SDK calls every route of the file, and only those", () => {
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
    if (key === "POST /api/v1/phone/profile/list") {
      assert.deepEqual(result.data, answer.data);
      assert.equal(result.total, answer.total);
    } else {
      assert.deepEqual(result, answer);
    }
  });
}

test("the list body without arguments matches PublicListPhoneRequest", async () => {
  const httpClient = new FakeHttpClient(jsonResponse(200, { data: [], total: 0 }));
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await ubik.phones().list();
  validate("PublicListPhoneRequest", JSON.parse(httpClient.requests[0].body));
});

test("an update that removes the user and the address with null values matches UpdatePhoneRequest", async () => {
  const httpClient = new FakeHttpClient(jsonResponse(200, {}));
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await ubik.phones().update(ID, {
    user_id: { value: "" },
    address: { value: null },
    music_on_hold_id: null,
    call_recording_settings: {
      value: { incoming_calls_enabled: false, outgoing_calls_enabled: false },
    },
  });
  validate("UpdatePhoneRequest", JSON.parse(httpClient.requests[0].body));
});

/** The fields of an interface written by hand in a source file. */
function handFields(file, name) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  const body = source.match(new RegExp(`(?:export )?interface ${name} \\{([\\s\\S]*?)\\n\\}`))[1];
  return [...body.matchAll(/^\s*(\w+)(\??): /gm)].map((m) => `${m[1]}${m[2]}`);
}

for (const name of ["AddPhoneRequest", "UpdatePhoneRequest"]) {
  test(`${name} is the file's, without org_id (the SDK fills it in)`, () => {
    const schema = openapi.components.schemas[name];
    const required = new Set(schema.required);
    const fromFile = Object.keys(schema.properties)
      .filter((field) => field !== "org_id")
      .map((field) => (required.has(field) ? field : `${field}?`));
    assert.deepEqual(handFields("phone/phones.ts", name), fromFile);
    assert.ok(required.has("org_id"));
  });
}

test("the file still says what the README and JSDoc say: list_query parts, empty sort by description, at most 100 per page", () => {
  const { schemas } = openapi.components;
  assert.deepEqual(Object.keys(schemas.PublicListPhoneRequest.properties), [
    "org_id",
    "list_query",
  ]);
  assert.deepEqual(Object.keys(schemas.PublicPhoneListQuery.properties), [
    "filter",
    "sort",
    "limit",
  ]);
  // The SDK sends sort "" ascending when none is given: by description, ascending.
  assert.equal(
    schemas.PublicPhoneSort.properties.field_name.description,
    "The field to sort on. Empty sorts by description.",
  );
  assert.equal(
    schemas.PublicPhoneSort.properties.is_ascending.description,
    "true sorts ascending; false, or left out, descending.",
  );
  // The SDK's default page is 100, the most this route takes.
  assert.equal(schemas.Limit.properties.nb_per_page.maximum, 100);
});
