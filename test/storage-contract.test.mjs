// The files and audio files modules against the pinned OpenAPI files
// (test/openapi/files.yaml, test/openapi/audio-files.yaml): every route is
// called with the file's method, path, query, headers, scopes and body
// schema; the file's examples come back as they are; the websockets are
// opened with the file's query and never access_token; every status the
// files name ends ubik.audio().upload() as they say.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FileStatusError, FileStorage, UBIK } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { CONTENT, CONVERTED, fakeUBIK } from "./fake-ubik.mjs";
import { FakeAuthClient, FakeHttpClient, jsonResponse, response } from "./helpers.mjs";
import { startServer } from "./websocket-server.mjs";

const files = parse(readFileSync(new URL("openapi/files.yaml", import.meta.url), "utf8"));
const audioFiles = parse(
  readFileSync(new URL("openapi/audio-files.yaml", import.meta.url), "utf8"),
);
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema(withNullables(structuredClone(files)), "files");
ajv.addSchema(withNullables(structuredClone(audioFiles)), "audio-files");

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
  if (out.nullable === true && out.type === undefined && out.enum === undefined) {
    const { nullable, description, ...rest } = out;
    return { description, anyOf: [rest, { type: "null" }] };
  }
  return out;
}

function validate(file, schemaName, value) {
  const check = ajv.getSchema(`${file}#/components/schemas/${schemaName}`);
  assert.ok(check(value), `${schemaName}: ${ajv.errorsText(check.errors)}`);
}

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";
const ID = "4f8a2c6e-9b1d-4e7a-a3c5-8d2f6b9e1a47";

/** A file's operations: "METHOD /path" → { path, operation, document }. */
function operationsOf(document, name) {
  const operations = new Map();
  for (const [path, item] of Object.entries(document.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (operation?.responses !== undefined) {
        operations.set(`${method.toUpperCase()} ${path}`, { path, operation, document, name });
      }
    }
  }
  return operations;
}
const operations = new Map([
  ...operationsOf(files, "files"),
  ...operationsOf(audioFiles, "audio-files"),
]);

function parameters({ operation, document }) {
  return (operation.parameters ?? []).map((p) =>
    p.$ref === undefined ? p : document.components.parameters[p.$ref.split("/").pop()],
  );
}

function scopesOf({ operation }) {
  return operation["x-api-key-scopes"].map((scope) => scope.replace("{org_id}", ORG));
}

function requestExample(key) {
  return operations.get(key).operation.requestBody.content["application/json"].example;
}

function withoutOrg(example) {
  const { org_id, ...rest } = example;
  assert.equal(org_id, ORG);
  return rest;
}

/** The JSON routes: each SDK call, answered with the file's 2xx example. */
const jsonCalls = [
  [
    "POST /api/v1/storage/file/list",
    (ubik) => ubik.storage().list(requestExample("POST /api/v1/storage/file/list").list_query),
  ],
  [
    "POST /api/v1/storage/file",
    (ubik) => ubik.storage().add(withoutOrg(requestExample("POST /api/v1/storage/file"))),
  ],
  ["GET /api/v1/storage/file/{id}", (ubik) => ubik.storage().get(ID)],
  ["DELETE /api/v1/storage/file/{id}", (ubik) => ubik.storage().remove(ID)],
  [
    "POST /api/v1/audio/file",
    (ubik) => ubik.audio().add(withoutOrg(requestExample("POST /api/v1/audio/file"))),
  ],
];
const otherCalls = [
  "POST /api/v1/storage/upload",
  "GET /api/v1/storage/file/{id}/subscribe",
  "GET /api/v1/audio/file/{id}/subscribe",
];

test("the SDK calls every route of the two files, and only those", () => {
  assert.deepEqual(
    [...jsonCalls.map(([key]) => key), ...otherCalls].sort(),
    [...operations.keys()].sort(),
  );
});

for (const [key, call] of jsonCalls) {
  test(`${key}: method, path, query, scopes and body are the file's; the example comes back as is`, async () => {
    const entry = operations.get(key);
    const { operation, name } = entry;
    const status = Object.keys(operation.responses).find((s) => s.startsWith("2"));
    const content = operation.responses[status].content["application/json"];
    const answer = content.example;
    const httpClient = new FakeHttpClient(jsonResponse(Number(status), answer));
    const authClient = new FakeAuthClient();
    const ubik = new UBIK({ orgId: ORG, authClient, httpClient });
    const result = await call(ubik);

    const [request] = httpClient.requests;
    const url = new URL(request.url);
    const [method, path] = key.split(" ");
    assert.equal(request.method, method);
    assert.match(url.pathname, new RegExp(`^${path.replace(/\{[^}]+\}/g, "[^/]+")}$`));
    assert.deepEqual(authClient.calls, [scopesOf(entry)]);
    const query = parameters(entry).filter((p) => p.in === "query");
    assert.deepEqual(
      [...url.searchParams.keys()],
      query.map((p) => p.name),
    );
    if (query.length > 0) {
      assert.equal(url.searchParams.get("org_id"), ORG);
    }
    const bodySchema = operation.requestBody?.content?.["application/json"]?.schema;
    if (bodySchema === undefined) {
      assert.equal(request.body, null);
    } else {
      const body = JSON.parse(request.body);
      validate(name, bodySchema.$ref.split("/").pop(), body);
      assert.deepEqual(body, requestExample(key));
    }
    if (content.schema.$ref === undefined) {
      assert.equal(answer, null);
      assert.equal(result, undefined);
      return;
    }
    validate(name, content.schema.$ref.split("/").pop(), answer);
    if (key.endsWith("/list")) {
      assert.deepEqual(result.data, answer.data);
      assert.equal(result.total, answer.total);
    } else {
      assert.deepEqual(result, answer);
    }
  });
}

test("POST /api/v1/storage/upload: the file's headers, scopes and multipart part", async () => {
  const entry = operations.get("POST /api/v1/storage/upload");
  const httpClient = new FakeHttpClient(response(200, ""));
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient });
  await ubik.storage().upload(ID, CONTENT);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(new URL(request.url).pathname, "/api/v1/storage/upload");
  assert.equal(new URL(request.url).search, "");
  assert.deepEqual(authClient.calls, [scopesOf(entry)]);
  const headers = parameters(entry).filter((p) => p.in === "header");
  assert.deepEqual(
    headers.map((p) => p.name),
    ["FileID", "OrgID"],
  );
  assert.equal(request.headers.FileID, ID);
  assert.equal(request.headers.OrgID, ORG);
  const multipart = entry.operation.requestBody.content["multipart/form-data"];
  const schema = files.components.schemas[multipart.schema.$ref.split("/").pop()];
  assert.deepEqual(Object.keys(schema.properties), ["file"]);
  const form = await new Response(request.body, {
    headers: { "content-type": request.headers["Content-Type"] },
  }).formData();
  assert.deepEqual([...form.keys()], ["file"]);
  // The limit the SDK checks is the file's: 100 MB, 104857600 bytes in the 413's example.
  assert.match(entry.operation.description, /at most 100 MB/);
  assert.match(
    entry.operation.responses["413"].content["text/plain"].example,
    new RegExp(`${FileStorage.UPLOAD_LIMIT_BYTES} bytes`),
  );
});

test("the subscribe routes: opened with the file's query (org_id), the token only in the header", async (t) => {
  const server = await startServer({
    onRequest: () => ({ status: 400 }),
    onUpgrade: () => "open",
    onSocket: () => {},
  });
  t.after(() => server.close());
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), host: server.host });
  (await ubik.storage().subscribe(ID, { onUpdate() {} })).close();
  (await ubik.audio().subscribe(ID, { onUpdate() {} })).close();
  const openings = server.requests.filter((r) => r.kind === "websocket");
  for (const [key, opening] of [
    ["GET /api/v1/storage/file/{id}/subscribe", openings[0]],
    ["GET /api/v1/audio/file/{id}/subscribe", openings[1]],
  ]) {
    const entry = operations.get(key);
    const url = new URL(opening.url, server.host);
    assert.match(url.pathname, new RegExp(`^${entry.path.replace(/\{[^}]+\}/g, "[^/]+")}$`));
    const query = parameters(entry).filter((p) => p.in === "query");
    // The file's query names org_id and, for browsers only, access_token: the SDK sends org_id only.
    assert.deepEqual(
      query.map((p) => p.name),
      ["org_id", "access_token"],
    );
    assert.deepEqual([...url.searchParams.keys()], ["org_id"]);
    assert.equal(url.searchParams.get("org_id"), ORG);
    assert.match(opening.headers.authorization, /^Bearer token-\d+$/);
    assert.match(entry.operation.description, /Authorization/);
    assert.deepEqual(Object.keys(entry.operation.responses).sort(), [
      "101",
      "400",
      "401",
      "403",
      "404",
      "410",
      "500",
      "503",
    ]);
  }
});

test("the files' websocket messages are the shape the SDK reads", () => {
  const storageMessage =
    files.paths["/api/v1/storage/file/{id}/subscribe"].get.responses["101"].content[
      "application/json"
    ];
  validate("files", "SubscribeMessage", storageMessage.example);
  // The route sends DATA and PING; the SDK's answer, PONG with the same data_base64, is in the
  // description.
  assert.deepEqual(files.components.schemas.SubscribeMessage.properties.type.enum, [
    "DATA",
    "PING",
  ]);
  for (const doc of [files, audioFiles]) {
    const path = Object.keys(doc.paths).find((p) => p.endsWith("/subscribe"));
    assert.match(
      doc.paths[path].get.description,
      /answer it\s+with a PONG message holding the same data_base64/,
    );
  }
  const update = JSON.parse(Buffer.from(storageMessage.example.data_base64, "base64").toString());
  assert.deepEqual(Object.keys(update), ["request_id", "issuer_email", "file"]);
  // ubik.storage().subscribe() gives the file's FileUpdate schema (FileStorage.FileUpdate).
  validate("files", "FileUpdate", update);

  const audioSchema = audioFiles.components.schemas.SubscribeMessage;
  assert.match(audioSchema.properties.data_base64.description, /DATA: a step of the conversion/);
  // ubik.audio().subscribe() gives the file's ConversionUpdate (AudioFiles.ConversionUpdate).
  const audioMessage =
    audioFiles.paths["/api/v1/audio/file/{id}/subscribe"].get.responses["101"].content[
      "application/json"
    ].example;
  validate(
    "audio-files",
    "ConversionUpdate",
    JSON.parse(Buffer.from(audioMessage.data_base64, "base64").toString()),
  );
  assert.deepEqual(audioSchema.properties.type.enum, ["DATA", "PING"]);
  assert.ok(audioFiles.components.schemas.ConversionUpdate.required.includes("status"));
});

/** The statuses a description lists after `label`, up to the next period. */
function listed(text, label) {
  const start = text.indexOf(label);
  assert.notEqual(start, -1, `no "${label}" in the description`);
  const part = text.slice(start + label.length).split(/\.\s/)[0];
  return part.match(/\b[A-Z][A-Z_]{2,}\b/g);
}

const fileStatuses = files.components.schemas.Status.enum;
const fileSubscribe = files.paths["/api/v1/storage/file/{id}/subscribe"].get.description;
const fileInProgress = listed(fileSubscribe, "opens only for a file that isn't final yet:");
const conversionStatuses = audioFiles.components.schemas.ConversionUpdate.properties.status.enum;
const conversionSubscribe = audioFiles.paths["/api/v1/audio/file/{id}/subscribe"].get.description;
const conversionInProgress = listed(conversionSubscribe, "The steps, in order:").filter(
  (s) => s !== "DONE",
);

test("the statuses the files name: in progress, DONE, the rest failures", () => {
  assert.deepEqual(fileInProgress, [
    "WAITING_FOR_UPLOAD",
    "UPLOADING",
    "SCANNING",
    "TRANSFERRING_TO_STORAGE",
  ]);
  assert.deepEqual(conversionInProgress, [
    "NEW",
    "DOWNLOADING_ORIGINAL",
    "CONVERTING_AUDIO",
    "UPLOADING_CONVERTED",
  ]);
  assert.ok(fileStatuses.includes("DONE") && conversionStatuses.includes("DONE"));
});

for (const status of fileStatuses.filter((s) => s !== "DONE" && !fileInProgress.includes(s))) {
  test(`upload: a file ending in ${status} is a FileStatusError naming it`, async (t) => {
    const { ubik, server } = await fakeUBIK({ fileStatuses: ["SCANNING", status] });
    t.after(() => server.close());
    await assert.rejects(
      ubik.audio().upload(CONTENT, { filename: "x.mp3" }),
      (e) => e instanceof FileStatusError && e.status === status,
    );
  });
}

for (const status of conversionStatuses.filter(
  (s) => s !== "DONE" && !conversionInProgress.includes(s),
)) {
  test(`upload: a conversion ending in ${status} is a FileStatusError naming it`, async (t) => {
    const { ubik, server } = await fakeUBIK({ conversionStatuses: ["NEW", status] });
    t.after(() => server.close());
    await assert.rejects(
      ubik.audio().upload(CONTENT, { filename: "x.mp3" }),
      (e) => e instanceof FileStatusError && e.status === status,
    );
  });
}

test("upload: every in-progress status and step is waited through", async (t) => {
  const { ubik, server } = await fakeUBIK({
    fileStatuses: [...fileInProgress, "DONE"],
    conversionStatuses: [...conversionInProgress, "DONE"],
  });
  t.after(() => server.close());
  assert.deepEqual(await ubik.audio().upload(CONTENT, { filename: "x.mp3" }), CONVERTED);
});

test("the subscribe routes' 410 and 500 say what upload() reads from them", () => {
  const storageResponses = files.paths["/api/v1/storage/file/{id}/subscribe"].get.responses;
  assert.match(storageResponses["410"].description, /already DONE or DELETED/);
  assert.match(storageResponses["500"].description, /already failed/);
  const audioResponses = audioFiles.paths["/api/v1/audio/file/{id}/subscribe"].get.responses;
  assert.match(audioResponses["410"].description, /already DONE/);
  assert.match(audioResponses["500"].description, /conversion failed, or a server error/);
  // The answer to add: the converted audio file's id is the audio_file_id to use.
  assert.match(
    audioFiles.components.schemas.AddAudioFileResponse.properties.id.description,
    /the audio_file_id to use/,
  );
});

/** The fields of an interface written by hand in a source file. */
function handFields(file, name) {
  const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
  const body = source.match(new RegExp(`(?:export )?interface ${name} \\{([\\s\\S]*?)\\n\\}`))[1];
  return [...body.matchAll(/^\s*(\w+)(\??): /gm)].map((m) => `${m[1]}${m[2]}`);
}

function fieldsWithoutOrg(schema) {
  const required = new Set(schema.required);
  assert.ok(required.has("org_id"));
  return Object.keys(schema.properties)
    .filter((field) => field !== "org_id")
    .map((field) => (required.has(field) ? field : `${field}?`));
}

test("AddFileRequest and AddAudioFileRequest are the files', without org_id (the SDK fills it in)", () => {
  assert.deepEqual(
    handFields("storage/storage.ts", "AddFileRequest"),
    fieldsWithoutOrg(files.components.schemas.PublicAddFileRequest),
  );
  assert.deepEqual(
    handFields("audio/audio.ts", "AddAudioFileRequest"),
    fieldsWithoutOrg(audioFiles.components.schemas.AddAudioFileRequest),
  );
});

test("ListFileQuery: the file's ListQuery parts", () => {
  const { schemas } = files.components;
  assert.deepEqual(Object.keys(schemas.PublicListFileRequest.properties), ["org_id", "list_query"]);
  assert.deepEqual(Object.keys(schemas.ListQuery.properties), ["filter", "sort", "limit"]);
  assert.equal(
    schemas.Sort.properties.field_name.description,
    "The field to sort by. Empty sorts by id.",
  );
  assert.equal(schemas.Limit.properties.nb_per_page.maximum, 100);
});
