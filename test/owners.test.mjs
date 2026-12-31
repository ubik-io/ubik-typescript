// The owners of a resource: the group sent when it is added, and the people and
// groups sent when it is updated, each body checked against the pinned OpenAPI file.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { UBIK } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { FakeAuthClient, FakeHttpClient, jsonResponse } from "./helpers.mjs";

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";
const ID = "5b8e2f4a-9c1d-4e7f-a3b6-2d8c4f1e9a70";
const GROUP = "c4a1d9e2-7b3f-4c58-9a60-1f2e3d4c5b6a";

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

/** The body of the only request `call` sends, valid for the file's operation. */
async function sent(file, method, path, call) {
  const openapi = parse(readFileSync(new URL(`openapi/${file}`, import.meta.url), "utf8"));
  const httpClient = new FakeHttpClient(jsonResponse(method === "POST" ? 201 : 200, {}));
  await call(new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient }));
  assert.equal(httpClient.requests.length, 1);
  const [request] = httpClient.requests;
  assert.equal(request.method, method);
  assert.equal(new URL(request.url).pathname, path.replace("{id}", ID));
  const operation = Object.entries(openapi.paths).find(
    ([p, item]) =>
      p.replace(/\{\w+\}/, "{id}") === path && item[method.toLowerCase()] !== undefined,
  )[1][method.toLowerCase()];
  const name = operation.requestBody.content["application/json"].schema.$ref.split("/").pop();
  const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
  ajv.addSchema(withNullables(openapi), "file");
  const check = ajv.getSchema(`file#/components/schemas/${name}`);
  const body = JSON.parse(request.body);
  assert.ok(check(body), `${name}: ${ajv.errorsText(check.errors)}`);
  return body;
}

for (const [file, path, call, fields] of [
  [
    "extensions.yaml",
    "/api/v1/extension",
    (ubik, request) => ubik.extensions().add(request),
    { description: "Reception", voicemail_password: "4711", timezone: "America/Montreal" },
  ],
  [
    "virtual-receptionists.yaml",
    "/api/v1/ivr",
    (ubik, request) => ubik.ivr().add(request),
    { description: "Main menu", audio_file_id: ID, language: "en" },
  ],
  [
    "music-on-hold.yaml",
    "/api/v1/moh/class",
    (ubik, request) => ubik.moh().add(request),
    { description: "Jazz" },
  ],
  [
    "phones.yaml",
    "/api/v1/phone/profile",
    (ubik, request) => ubik.phones().add(request),
    { description: "Desk" },
  ],
]) {
  test(`POST ${path} sends the group that will own it`, async () => {
    const request = { ...fields, auth_group_id: GROUP };
    const body = await sent(file, "POST", path, (ubik) => call(ubik, request));
    assert.deepEqual(body, { org_id: ORG, ...request });
  });
}

const OWNERS = {
  owner_email_list: { value: ["amelie@example.com"] },
  owner_auth_group_id_list: { value: [GROUP] },
};
const NONE = { owner_email_list: { value: [] }, owner_auth_group_id_list: { value: [] } };

for (const [file, path, call, wrap] of [
  [
    "extensions.yaml",
    "/api/v1/extension/{id}",
    (ubik, update) => ubik.extensions().update(ID, update),
    (owners) => ({ general_settings: owners }),
  ],
  [
    "virtual-receptionists.yaml",
    "/api/v1/ivr/{id}",
    (ubik, update) => ubik.ivr().update(ID, update),
    (owners) => ({ general_settings: owners }),
  ],
  [
    "phone-numbers.yaml",
    "/api/v1/phone-number/{id}",
    (ubik, update) => ubik.phoneNumbers().update(ID, update),
    (owners) => ({ general_settings: owners }),
  ],
  [
    "music-on-hold.yaml",
    "/api/v1/moh/class/{id}",
    (ubik, update) => ubik.moh().update(ID, update),
    (owners) => owners,
  ],
  [
    "phones.yaml",
    "/api/v1/phone/profile/{id}",
    (ubik, update) => ubik.phones().update(ID, update),
    (owners) => owners,
  ],
]) {
  test(`PATCH ${path} sends the people and groups that own it, or none`, async () => {
    for (const owners of [OWNERS, NONE]) {
      const update = wrap(owners);
      const body = await sent(file, "PATCH", path, (ubik) => call(ubik, update));
      const { org_id, ...sentUpdate } = body.update === undefined ? body : body.update;
      assert.equal(body.org_id, ORG);
      assert.deepEqual(sentUpdate, update);
    }
  });
}
