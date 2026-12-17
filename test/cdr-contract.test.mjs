// The CDR module against the pinned OpenAPI file (test/openapi/call-history.yaml):
// every route is called with the file's method, path, org_id and scopes; the
// list body, every totals body and the file's examples match its schemas; the snapshot helpers
// read the shape the file gives for each resource type.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  extensionSnapshot,
  ivrSnapshot,
  phoneNumberSnapshot,
  phoneSnapshot,
  UBIK,
} from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { FakeAuthClient, FakeHttpClient, jsonResponse } from "./helpers.mjs";

const FILE = new URL("openapi/call-history.yaml", import.meta.url);
const openapi = parse(readFileSync(FILE, "utf8"));
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema(withNullables(structuredClone(openapi)), "call-history");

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
  const check = ajv.getSchema(`call-history#/components/schemas/${schemaName}`);
  assert.ok(check(value), `${schemaName}: ${ajv.errorsText(check.errors)}`);
}

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";

/** The file's operations: "METHOD /path/{param}" → operation. */
const operations = new Map();
for (const [path, item] of Object.entries(openapi.paths)) {
  for (const [method, operation] of Object.entries(item)) {
    if (operation?.responses !== undefined) {
      operations.set(`${method.toUpperCase()} ${path}`, { path, operation });
    }
  }
}

function example(key) {
  const content = operations.get(key).operation.responses["200"].content;
  return Object.values(content)[0].example;
}

/** The file's request example of an operation, without the org_id the client sends. */
function requestExample(key) {
  const { org_id, ...request } =
    operations.get(key).operation.requestBody.content["application/json"].example;
  assert.equal(org_id, ORG);
  return request;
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
  ["POST /api/v1/cdr/list", (ubik) => ubik.cdrs().list()],
  ["GET /api/v1/cdr/{id}", (ubik) => ubik.cdrs().get("cdr-1")],
  ["GET /api/v1/cdr/{id}/quality", (ubik) => ubik.cdrs().getQuality("cdr-1")],
  [
    "GET /api/v1/cdr/{id}/quality/{leg_id}",
    (ubik) => ubik.cdrs().getQualityPage("cdr-1", "leg-1", { page: 1, bucket_milli: 1000 }),
  ],
  [
    "GET /api/v1/cdr/{id}/recording/{recording_session_id}",
    (ubik) => ubik.recordings().get("cdr-1", "rec-1"),
  ],
  [
    "GET /api/v1/cdr/{id}/recording/dl/mixdown/{file_id}",
    (ubik) => ubik.recordings().getMixdownFileLink("cdr-1", "file-1"),
  ],
  [
    "GET /api/v1/cdr/{id}/recording/dl/channel/{file_id}",
    (ubik) => ubik.recordings().getChannelFileLink("cdr-1", "file-1"),
  ],
  [
    "POST /api/v1/cdr/totals",
    (ubik) => ubik.cdrs().getTotals(requestExample("POST /api/v1/cdr/totals")),
  ],
  [
    "POST /api/v1/cdr/outbound/totals",
    (ubik) => ubik.cdrs().getOutboundTotals(requestExample("POST /api/v1/cdr/outbound/totals")),
  ],
];

test("the SDK calls every route of the file, and only those", () => {
  assert.deepEqual(calls.map(([key]) => key).sort(), [...operations.keys()].sort());
});

/**
 * The login scope the SDK already asks for on a route whose file doesn't list
 * it yet: ringo-cdr adds the login check to the incoming totals only after an
 * SDK that asks for it is published. Remove the entry once the file lists it
 * (the test below then fails, as a reminder).
 */
const LOGIN_BEFORE_FILE = new Set(["POST /api/v1/cdr/totals"]);

/** The scopes the SDK asks for on a route: the file's, and login ahead of it. */
function expectedScopes(key, operation) {
  const scopes = operation["x-api-key-scopes"].map((scope) => scope.replace("{org_id}", ORG));
  if (!LOGIN_BEFORE_FILE.has(key)) {
    return scopes;
  }
  const login = `login:${ORG}:rw`;
  assert.ok(
    !scopes.includes(login),
    `${key}: the file lists ${login}; remove it from LOGIN_BEFORE_FILE`,
  );
  return [login, ...scopes];
}

for (const [key, call] of calls) {
  test(`${key}: method, path, org_id and scopes are the file's; the example comes back as is`, async () => {
    const answer = example(key);
    const httpClient = new FakeHttpClient(jsonResponse(200, answer));
    const authClient = new FakeAuthClient();
    const ubik = new UBIK({ orgId: ORG, authClient, httpClient });
    const result = await call(ubik);

    const [request] = httpClient.requests;
    const { key: called, operation, url } = operationOf(request);
    assert.equal(called, key);
    assert.deepEqual(authClient.calls, [expectedScopes(key, operation)]);
    const query = parameters(operation).filter((p) => p.in === "query");
    assert.deepEqual(
      [...url.searchParams.keys()],
      query.map((p) => p.name),
    );
    if (query.some((p) => p.name === "org_id")) {
      assert.equal(url.searchParams.get("org_id"), ORG);
    }
    // The file's headers (X-Flatten-Response) are optional, and never sent:
    // answers always come looked up and described.
    const sent = Object.keys(request.headers).map((name) => name.toLowerCase());
    for (const header of parameters(operation).filter((p) => p.in === "header")) {
      assert.equal(header.required, false, `${header.name} is optional`);
      assert.ok(!sent.includes(header.name.toLowerCase()), `${header.name} isn't sent`);
    }
    const bodySchema = operation.requestBody?.content?.["application/json"]?.schema;
    if (bodySchema === undefined) {
      assert.equal(request.body, null);
    } else {
      validate(bodySchema.$ref.split("/").pop(), JSON.parse(request.body));
    }

    const responseSchema = Object.values(operation.responses["200"].content)[0].schema;
    validate(responseSchema.$ref.split("/").pop(), answer);
    if (key === "POST /api/v1/cdr/list") {
      assert.deepEqual(result.data, answer.data);
      assert.equal(result.total, answer.total);
    } else {
      assert.deepEqual(result, answer);
    }
  });
}

test("GetCDRQualityPageRequest's docs give the file's query parameters, bounds and defaults", () => {
  const { operation } = operations.get("GET /api/v1/cdr/{id}/quality/{leg_id}");
  const query = parameters(operation).filter((p) => p.in === "query" && p.name !== "org_id");
  assert.deepEqual(
    query.map((p) => p.name),
    ["page", "bucket_milli"],
  );
  assert.deepEqual(query[0].schema, { type: "integer", minimum: 0 });
  assert.match(query[0].description, /from 0 to page_count - 1\. Default: 0\./);
  assert.deepEqual(query[1].schema, { type: "integer", minimum: 100, maximum: 60000 });
  assert.match(query[1].description, /from 100 to 60000\. Default: 250\./);
  // Written by hand in src/cdr/cdrs.ts: its fields and their docs say the same.
  const source = readFileSync(new URL("../src/cdr/cdrs.ts", import.meta.url), "utf8");
  const type = source.match(/(?:export )?interface GetCDRQualityPageRequest \{([^}]*)\}/)[1];
  assert.deepEqual(
    [...type.matchAll(/^\s*(\w+)\?: number;/gm)].map((m) => m[1]),
    ["page", "bucket_milli"],
  );
  assert.match(type, /from 0 to the leg's page_count - 1\. Absent: 0\./);
  assert.match(type, /from 100 to 60000\. Absent: 250\./);
});

test("the list body with every option matches ListCDRRequest", async () => {
  const httpClient = new FakeHttpClient(jsonResponse(200, { data: [], total: 0 }));
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await ubik.cdrs().list({
    resource_type: "EXTENSION",
    list_query: {
      filter: {
        operation_list: [{ field_name: "direction", operator: "=", values: ["INBOUND_PSTN"] }],
      },
      sort: { field_name: "start_timestamp_milli", is_ascending: true },
      limit: { nb_per_page: 20, page: 2 },
    },
  });
  validate("ListCDRRequest", JSON.parse(httpClient.requests[0].body));
});

/** The totals' period filters, which every request has. */
const PERIOD = [
  { field_name: "start_timestamp_milli", operator: ">=", values: ["1790827200000"] },
  { field_name: "start_timestamp_milli", operator: "<", values: ["1790913600000"] },
];
const RESOURCE = { field_name: "resource_id", operator: "=", values: ["r-1"] };

/** The body the SDK sends for a request, validated strictly against the file's schema. */
async function checkTotalsBody(method, schemaName, request) {
  const httpClient = new FakeHttpClient(jsonResponse(200, {}));
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await ubik.cdrs()[method](request);
  const body = JSON.parse(httpClient.requests[0].body);
  assert.deepEqual(body, { org_id: ORG, ...request });
  validate(schemaName, body);
}

test("every incoming totals body the SDK can send matches TotalsRequest", async () => {
  const types = openapi.components.schemas.TotalsRequest.properties.resource_type.enum;
  assert.deepEqual(types, ["", "PHONE_NUMBER", "EXTENSION", "USER"]);
  // The organization's calls: no resource_type.
  await checkTotalsBody("getTotals", "TotalsRequest", {
    list_query: { filter: { operation_list: PERIOD } },
  });
  // One resource of each type, with its resource_id filter.
  for (const resource_type of types.filter((type) => type !== "")) {
    await checkTotalsBody("getTotals", "TotalsRequest", {
      resource_type,
      list_query: { filter: { operation_list: [...PERIOD, RESOURCE] } },
    });
  }
});

test("a totals list_query with sort and limit is sent as is and matches the file", async () => {
  // The API takes a standard list query: sort and limit change nothing, and
  // the webapps send NewListQuery()'s defaults (empty sort, 100 per page).
  for (const extra of [
    { sort: { field_name: "", is_ascending: true }, limit: { nb_per_page: 100, page: 1 } },
    { sort: { field_name: "start_timestamp_milli", is_ascending: false } },
    { limit: { nb_per_page: 1, page: 7 } },
  ]) {
    const list_query = { filter: { operation_list: PERIOD }, ...extra };
    await checkTotalsBody("getTotals", "TotalsRequest", { list_query });
    await checkTotalsBody("getOutboundTotals", "OutboundTotalsRequest", { list_query });
  }
});

test("every outgoing totals body the SDK can send matches OutboundTotalsRequest", async () => {
  const types = openapi.components.schemas.OutboundTotalsRequest.properties.resource_type.enum;
  assert.deepEqual(types, ["", "USER", "PHONE"]);
  await checkTotalsBody("getOutboundTotals", "OutboundTotalsRequest", {
    list_query: { filter: { operation_list: PERIOD } },
  });
  for (const resource_type of types.filter((type) => type !== "")) {
    // With its resource_id filter, and without (the schema takes it; the API
    // then answers 400, as the file says).
    for (const operation_list of [[...PERIOD, RESOURCE], PERIOD]) {
      await checkTotalsBody("getOutboundTotals", "OutboundTotalsRequest", {
        resource_type,
        list_query: { filter: { operation_list } },
      });
    }
  }
});

test("the totals schemas are strict: a misspelled field is refused", () => {
  for (const schemaName of ["TotalsRequest", "OutboundTotalsRequest"]) {
    const check = ajv.getSchema(`call-history#/components/schemas/${schemaName}`);
    assert.equal(
      check({ org_id: ORG, list_query: { filter: { operation_list: PERIOD } }, resource: "USER" }),
      false,
    );
    assert.equal(
      check({ org_id: ORG, list_query: { filters: { operation_list: PERIOD } } }),
      false,
    );
  }
});

test("TotalsRequest and OutboundTotalsRequest, typed by hand, have the file's fields but org_id", () => {
  const source = readFileSync(new URL("../src/cdr/cdrs.ts", import.meta.url), "utf8");
  for (const name of ["TotalsRequest", "OutboundTotalsRequest"]) {
    const type = source.match(new RegExp(`\\ninterface ${name} \\{([\\s\\S]*?)\\n\\}`))[1];
    const fields = [...type.matchAll(/^ {2}(\w+)(\??):/gm)].map((m) => `${m[1]}${m[2]}`);
    const schema = openapi.components.schemas[name];
    const expected = Object.keys(schema.properties)
      .filter((field) => field !== "org_id")
      .map((field) => (schema.required.includes(field) ? field : `${field}?`));
    assert.deepEqual(fields, expected);
  }
});

const helpers = {
  PHONE: phoneSnapshot,
  PHONE_NUMBER: phoneNumberSnapshot,
  EXTENSION: extensionSnapshot,
  IVR: ivrSnapshot,
};
const shapes = {
  PHONE: "PhoneSnapshot",
  PHONE_NUMBER: "PhoneNumberSnapshot",
  EXTENSION: "ExtensionSnapshot",
  IVR: "IVRSnapshot",
};

/** Every object in value that has a type, an id and a snapshot. */
function snapshotsIn(value, found = []) {
  if (Array.isArray(value)) {
    for (const item of value) snapshotsIn(item, found);
  } else if (typeof value === "object" && value !== null) {
    if (typeof value.type === "string" && "id" in value && "snapshot" in value) {
      found.push(value);
    }
    for (const item of Object.values(value)) snapshotsIn(item, found);
  }
  return found;
}

function checkHelpers(resource) {
  for (const [type, helper] of Object.entries(helpers)) {
    assert.equal(
      helper(resource),
      type === resource.type ? resource.snapshot : undefined,
      `${type} helper on a ${resource.type} resource`,
    );
  }
}

test("the file's example snapshots: each matches its type's shape, and only its helper reads it", () => {
  const resources = snapshotsIn(example("GET /api/v1/cdr/{id}"));
  assert.ok(
    resources.some((r) => r.type === "PHONE"),
    "the example has a PHONE snapshot",
  );
  for (const resource of resources) {
    assert.ok(shapes[resource.type], `no shape for ${resource.type}`);
    validate(shapes[resource.type], resource.snapshot);
    checkHelpers(resource);
  }
});

test("the shapes the file has no example of: fixtures match the shape, and only its helper reads them", () => {
  const fixtures = JSON.parse(readFileSync(new URL("fixtures/snapshots.json", import.meta.url)));
  assert.deepEqual(Object.keys(fixtures).sort(), ["EXTENSION", "IVR", "PHONE_NUMBER"]);
  for (const [type, snapshot] of Object.entries(fixtures)) {
    validate(shapes[type], snapshot);
    checkHelpers({ type, id: "r-1", snapshot });
  }
});

test("a helper gives undefined for a missing or non-object snapshot, and for an unknown type", () => {
  for (const snapshot of [undefined, null, "x", 1, []]) {
    assert.equal(phoneSnapshot({ type: "PHONE", id: "r", snapshot }), undefined);
  }
  for (const helper of Object.values(helpers)) {
    assert.equal(helper({ type: "SOMETHING_NEW", id: "r", snapshot: {} }), undefined);
  }
});

test("ListCDRQuery.sort is typed from the file's prose: the prose is still the same", () => {
  // Written by hand in src/cdr/cdrs.ts: Sort<"start_timestamp_milli">.
  const sort = openapi.components.schemas.ListQuery.properties.sort;
  assert.equal(sort.properties.field_name.description, "Empty, or start_timestamp_milli.");
  assert.equal(sort.properties.field_name.enum, undefined);
  assert.deepEqual(Object.keys(sort.properties).sort(), ["field_name", "is_ascending"]);
});
