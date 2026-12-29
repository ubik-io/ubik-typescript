// The org module against the pinned OpenAPI file (test/openapi/organization.yaml):
// every route is called with the file's method, path and scopes, and the
// file's example comes back as it is.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { UBIK } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { FakeAuthClient, FakeHttpClient, jsonResponse } from "./helpers.mjs";

const FILE = new URL("openapi/organization.yaml", import.meta.url);
const openapi = parse(readFileSync(FILE, "utf8"));
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
ajv.addSchema(openapi, "organization");

function validate(schemaName, value) {
  const check = ajv.getSchema(`organization#/components/schemas/${schemaName}`);
  assert.ok(check(value), `${schemaName}: ${ajv.errorsText(check.errors)}`);
}

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";

/** The file's operations: "METHOD /path/{param}" → operation. */
const operations = new Map();
for (const [path, item] of Object.entries(openapi.paths)) {
  for (const [method, operation] of Object.entries(item)) {
    if (operation?.responses !== undefined) {
      operations.set(`${method.toUpperCase()} ${path}`, operation);
    }
  }
}

test("the SDK calls every route of the file, and only those", () => {
  assert.deepEqual(
    [...operations.keys()],
    [
      "GET /api/v1/org/{org_id}",
      "POST /api/v1/org/{org_id}/billing-identity/list",
      "GET /api/v1/org/{org_id}/billing-identity/{billing_identity_id}",
    ],
  );
});

test("GET /api/v1/org/{org_id}: method, path, scopes and no query or body are the file's; the example comes back as is", async () => {
  const operation = operations.get("GET /api/v1/org/{org_id}");
  const content = operation.responses["200"].content["application/json"];
  const answer = content.example;
  assert.equal(answer.id, ORG);
  const httpClient = new FakeHttpClient(jsonResponse(200, answer));
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient });
  const result = await ubik.org().get();

  const [request] = httpClient.requests;
  const url = new URL(request.url);
  assert.equal(request.method, "GET");
  assert.equal(url.pathname, `/api/v1/org/${ORG}`);
  assert.equal(url.search, "");
  assert.equal(request.body, null);
  assert.deepEqual(operation.parameters.length, 1);
  assert.deepEqual(authClient.calls, [
    operation["x-api-key-scopes"].map((scope) => scope.replace("{org_id}", ORG)),
  ]);
  validate(content.schema.$ref.split("/").pop(), answer);
  assert.deepEqual(result, answer);
});

test("the billing identity routes: method, path, scopes and body are the file's; the examples come back as is", async () => {
  const list = operations.get("POST /api/v1/org/{org_id}/billing-identity/list");
  const get = operations.get("GET /api/v1/org/{org_id}/billing-identity/{billing_identity_id}");
  const page = list.responses["200"].content["application/json"].example;
  const identity = get.responses["200"].content["application/json"].example;
  const sent = list.requestBody.content["application/json"].example;
  const httpClient = new FakeHttpClient(jsonResponse(200, page), jsonResponse(200, identity));
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient });
  const listed = await ubik.billingIdentities().list(sent.list_query);
  assert.deepEqual({ data: listed.data, total: listed.total }, page);
  assert.deepEqual(await ubik.billingIdentities().get(identity.id), identity);

  const [listRequest, getRequest] = httpClient.requests;
  assert.equal(listRequest.method, "POST");
  assert.equal(new URL(listRequest.url).pathname, `/api/v1/org/${ORG}/billing-identity/list`);
  assert.equal(new URL(listRequest.url).search, "");
  assert.deepEqual(JSON.parse(listRequest.body), sent);
  validate("ListBillingIdentityRequest", JSON.parse(listRequest.body));
  assert.equal(getRequest.method, "GET");
  assert.equal(
    new URL(getRequest.url).pathname,
    `/api/v1/org/${ORG}/billing-identity/${identity.id}`,
  );
  assert.equal(new URL(getRequest.url).search, "");
  assert.equal(getRequest.body, null);
  assert.deepEqual(
    authClient.calls,
    [list, get].map((o) => o["x-api-key-scopes"].map((scope) => scope.replace("{org_id}", ORG))),
  );
  validate("ListBillingIdentityResponse", page);
  validate("BillingIdentity", identity);
});

test("billingIdentities().list() without arguments sends a body the file accepts", async () => {
  const httpClient = new FakeHttpClient(jsonResponse(200, { data: [], total: 0 }));
  const ubik = new UBIK({ orgId: ORG, authClient: new FakeAuthClient(), httpClient });
  await ubik.billingIdentities().list();
  validate("ListBillingIdentityRequest", JSON.parse(httpClient.requests[0].body));
});

test("the file's activations are the ones Org.Activation names", () => {
  const types = readFileSync(new URL("../src/org/types.ts", import.meta.url), "utf8");
  for (const value of openapi.components.schemas.Activation.enum) {
    assert.match(types, new RegExp(`\\| "${value}"`));
  }
});
