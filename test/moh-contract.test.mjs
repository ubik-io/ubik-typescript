// The music on hold module against the pinned OpenAPI file
// (test/openapi/music-on-hold.yaml):
// every route is called with the file's method, path, query, scopes and body
// schema; the file's examples come back as they are; the types written by
// hand say what the file says.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { UBIK } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { FakeAuthClient, FakeHttpClient, jsonResponse, response } from "./helpers.mjs";

const FILE = new URL("openapi/music-on-hold.yaml", import.meta.url);
const openapi = parse(readFileSync(FILE, "utf8"));
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema(withNullables(structuredClone(openapi)), "music-on-hold");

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
  const check = ajv.getSchema(`music-on-hold#/components/schemas/${schemaName}`);
  assert.ok(check(value), `${schemaName}: ${ajv.errorsText(check.errors)}`);
}

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";
const ID = "c2a8e5f1-7b3d-4e9c-9a6f-4d1b8e2c7f93";
const FILE_ID = "JAZZ";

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
  ["GET /api/v1/moh/class/search", (ubik) => ubik.moh().search("Hold")],
  [
    "POST /api/v1/moh/class/list",
    (ubik) => ubik.moh().list(requestExample("POST /api/v1/moh/class/list").list_query),
  ],
  ["GET /api/v1/moh/class/{moh_id}", (ubik) => ubik.moh().get(ID)],
  [
    "POST /api/v1/moh/class",
    (ubik) => ubik.moh().add(withoutOrg(requestExample("POST /api/v1/moh/class"))),
  ],
  [
    "PATCH /api/v1/moh/class/{moh_id}",
    (ubik) => ubik.moh().update(ID, requestExample("PATCH /api/v1/moh/class/{moh_id}").update),
  ],
  ["DELETE /api/v1/moh/class/{moh_id}", (ubik) => ubik.moh().remove(ID)],
  ["GET /api/v1/moh/system-audio", (ubik) => ubik.moh().listSystemAudio()],
  ["GET /api/v1/moh/system-audio/{file_id}", (ubik) => ubik.moh().downloadSystemAudio(FILE_ID)],
];

test("the SDK calls every route of the file, and only those", () => {
  assert.deepEqual(calls.map(([key]) => key).sort(), [...operations.keys()].sort());
});

for (const [key, call] of calls) {
  test(`${key}: method, path, query, scopes and body are the file's; the example comes back as is`, async () => {
    const { operation } = operations.get(key);
    const { status, content } = success(operation);
    // The download's answer is the file, not JSON: no example.
    const isFile = content === undefined;
    const answer = isFile ? undefined : content.example;
    const httpClient = new FakeHttpClient(
      isFile ? response(status, "RIFF") : jsonResponse(status, answer),
    );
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

    if (isFile) {
      assert.deepEqual(Object.keys(operation.responses[status].content), [request.headers.Accept]);
      assert.equal(await new Response(result).text(), "RIFF");
      return;
    }
    if (content.schema.type === "array") {
      for (const item of answer) {
        validate(content.schema.items.$ref.split("/").pop(), item);
      }
      assert.deepEqual(result, answer);
      return;
    }
    if (content.schema.$ref === undefined) {
      assert.equal(answer, null);
      assert.equal(result, undefined);
      return;
    }
    validate(content.schema.$ref.split("/").pop(), answer);
    if (key === "POST /api/v1/moh/class/list") {
      assert.deepEqual(result.data, answer.data);
      assert.equal(result.total, answer.total);
    } else {
      assert.deepEqual(result, answer);
    }
  });
}

test("the list body without arguments matches ListMohRequest", async () => {
  const httpClient = new FakeHttpClient(jsonResponse(200, { data: [], total: 0 }));
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await ubik.moh().list();
  validate("ListMohRequest", JSON.parse(httpClient.requests[0].body));
});

test("an update that sets every part, empties the files, or clears parts with null, matches UpdateMohRequest", async () => {
  const updates = [
    {
      description: { value: "Support line" },
      audio_file_list: {
        value: [
          { audio_file: { file_type: "CUSTOM", id: ID }, order: 1 },
          { audio_file: { file_type: "SYSTEM", id: FILE_ID }, order: 2 },
        ],
      },
    },
    { audio_file_list: { value: [] } },
    { description: null, audio_file_list: null },
  ];
  for (const update of updates) {
    const httpClient = new FakeHttpClient(jsonResponse(200, {}));
    const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
    await ubik.moh().update(ID, update);
    validate("UpdateMohRequest", JSON.parse(httpClient.requests[0].body));
  }
});

/** The fields of an interface written by hand in a source file. */
function handFields(file, name) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  const body = source.match(new RegExp(`(?:export )?interface ${name} \\{([\\s\\S]*?)\\n\\}`))[1];
  return [...body.matchAll(/^\s*(\w+)(\??): /gm)].map((m) => `${m[1]}${m[2]}`);
}

test("AddMohRequest is the file's, without org_id (the SDK fills it in)", () => {
  const schema = openapi.components.schemas.AddMohRequest;
  const required = new Set(schema.required);
  const fromFile = Object.keys(schema.properties)
    .filter((field) => field !== "org_id")
    .map((field) => (required.has(field) ? field : `${field}?`));
  assert.deepEqual(handFields("moh/moh.ts", "AddMohRequest"), fromFile);
  assert.ok(required.has("org_id"));
});

test("ListMohQuery: the file's ListQuery parts, and the default order the docs give", () => {
  const { schemas } = openapi.components;
  assert.deepEqual(Object.keys(schemas.ListMohRequest.properties), ["org_id", "list_query"]);
  assert.deepEqual(Object.keys(schemas.ListQuery.properties), ["filter", "sort", "limit"]);
  // The SDK sends sort "" ascending when none is given: by description.
  assert.equal(
    schemas.Sort.properties.field_name.description,
    "The field to sort by. Empty sorts by description.",
  );
  assert.match(schemas.Sort.properties.is_ascending.description, /^true sorts ascending/);
  assert.equal(schemas.Limit.properties.nb_per_page.maximum, 100);
});
