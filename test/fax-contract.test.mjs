// The fax module against the pinned OpenAPI file (test/openapi/fax.yaml):
// every fax route is called with the file's method, path, query, scopes and
// body schema; the file's examples come back as they are; what the JSDoc says
// is still what the file says.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { UBIK } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { FakeAuthClient, FakeHttpClient, jsonResponse } from "./helpers.mjs";

const FILE = new URL("openapi/fax.yaml", import.meta.url);
const openapi = parse(readFileSync(FILE, "utf8"));
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema(withNullables(structuredClone(openapi)), "fax");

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
  const check = ajv.getSchema(`fax#/components/schemas/${schemaName}`);
  assert.ok(check(value), `${schemaName}: ${ajv.errorsText(check.errors)}`);
}

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";
const FAX = "3f6a9c2e-5b8d-4e1a-9c7f-4b2d6e8a0c02";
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
const LIST = "POST /api/v1/fax/list";
const calls = [
  [
    LIST,
    (ubik) => {
      const example = requestExample(LIST);
      return ubik.faxes().list(example.direction, example.list_query);
    },
  ],
  ["GET /api/v1/fax/{id}", (ubik) => ubik.faxes().get(FAX)],
  ["GET /api/v1/fax/{id}/dl", (ubik) => ubik.faxes().getPdfLink(FAX)],
];

test("the SDK calls every route of the file, and no other", () => {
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
      assert.deepEqual(body, { ...requestExample(key), org_id: ORG });
    }

    validate(content.schema.$ref.split("/").pop(), answer);
    if (key === LIST) {
      assert.deepEqual(result.data, answer.data);
      assert.equal(result.total, answer.total);
    } else {
      assert.deepEqual(result, answer);
    }
  });
}

test("the list body without a query matches ListFaxRequest, newest first", async () => {
  for (const direction of ["SENT", "RECEIVED"]) {
    const httpClient = new FakeHttpClient(jsonResponse(200, { data: [], total: 0 }));
    const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
    await ubik.faxes().list(direction);
    const body = JSON.parse(httpClient.requests[0].body);
    validate("ListFaxRequest", body);
    assert.deepEqual(body.list_query.sort, {
      field_name: "creation_timestamp_milli",
      is_ascending: false,
    });
  }
});

test("the file still says what the JSDoc says: the list's parts and limits, login on list and get only, the link's 5 minutes, the 409", () => {
  const { schemas } = openapi.components;
  assert.deepEqual(Object.keys(schemas.ListFaxRequest.properties), [
    "org_id",
    "direction",
    "list_query",
  ]);
  assert.deepEqual(schemas.Direction.enum, ["SENT", "RECEIVED"]);
  assert.deepEqual(Object.keys(schemas.ListQuery.properties), ["filter", "sort", "limit"]);
  assert.equal(schemas.ListQuery.properties.limit.properties.nb_per_page.maximum, 100);
  assert.match(
    schemas.ListQuery.properties.filter.description,
    /the 31 days before the upper bound/,
  );
  assert.match(schemas.Operation.properties.field_name.description, /at most 93 days/);
  assert.match(
    schemas.ListQuery.properties.sort.description,
    /always sorted by creation_timestamp_milli/,
  );
  assert.match(
    schemas.GetFaxDownloadResponse.properties.download_url.description,
    /valid for 5 minutes/,
  );
  const dl = operations.get("GET /api/v1/fax/{id}/dl").operation;
  assert.deepEqual(dl["x-api-key-scopes"], ["fax:{org_id}:r"]);
  assert.match(dl.responses["409"].description, /The PDF of a sent fax was deleted/);
  for (const key of [LIST, "GET /api/v1/fax/{id}"]) {
    assert.deepEqual(operations.get(key).operation["x-api-key-scopes"], [
      "login:{org_id}:rw",
      "fax:{org_id}:r",
    ]);
  }
  assert.match(
    openapi.components.securitySchemes.ubikToken.flows.clientCredentials.scopes[
      "login:{org_id}:rw"
    ],
    /name who sent each fax \(sent_by_user\)/,
  );
});
