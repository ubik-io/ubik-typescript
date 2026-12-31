// The billing modules against the pinned OpenAPI files (test/openapi/billing-*.yaml):
// every billing route is called with the file's method, path, query, scopes and
// body schema; every request shape the SDK can send (each list with and without
// each filter, sort and limit, each optional parameter set and unset, the
// contacts with 1 and 10 entries) is valid for the file; the files' examples
// come back as they are; what the JSDoc says is still what the files say.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { UBIK } from "@ubik-io/ubik";
import Ajv from "ajv";
import { parse } from "yaml";
import { FakeAuthClient, FakeHttpClient, jsonResponse } from "./helpers.mjs";

const FILES = ["billing-account", "billing-invoices", "billing-payments", "billing-contacts"];
const ajv = new Ajv({ strict: false, validateFormats: false, allErrors: true });
const documents = new Map();
for (const name of FILES) {
  const document = parse(readFileSync(new URL(`openapi/${name}.yaml`, import.meta.url), "utf8"));
  documents.set(name, document);
  ajv.addSchema(withNullables(structuredClone(document)), name);
}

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

function validate(file, schemaName, value) {
  const check = ajv.getSchema(`${file}#/components/schemas/${schemaName}`);
  assert.ok(check(value), `${file} ${schemaName}: ${ajv.errorsText(check.errors)}`);
}

const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";
const ID = "3f6a9c2e-5b8d-4e1a-9c7f-4b2d6e8a0c02";
const ID2 = "9b1e7d3a-6c2f-4a8e-b5d1-2e4f6a8c0b13";

/** Every operation of the four files: "METHOD /path/{param}" → {file, path, operation}. */
const operations = new Map();
for (const [file, document] of documents) {
  for (const [path, item] of Object.entries(document.paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (operation?.responses !== undefined) {
        const key = `${method.toUpperCase()} ${path}`;
        assert.ok(!operations.has(key), `${key} is in two files`);
        operations.set(key, { file, path, item, operation });
      }
    }
  }
}

function resolve(file, node, kind) {
  return node.$ref === undefined
    ? node
    : documents.get(file).components[kind][node.$ref.split("/").pop()];
}

/** The operation's parameters, the path item's first. */
function parameters({ file, item, operation }) {
  return [...(item.parameters ?? []), ...(operation.parameters ?? [])].map((p) =>
    resolve(file, p, "parameters"),
  );
}

/** The operation's success status and its JSON content. */
function success(operation) {
  const status = Object.keys(operation.responses).find((s) => s.startsWith("2"));
  return {
    status: Number(status),
    content: operation.responses[status].content["application/json"],
  };
}

function example(media) {
  return media.example ?? Object.values(media.examples)[0].value;
}

function requestExample(key) {
  return example(operations.get(key).operation.requestBody.content["application/json"]);
}

/** The file's operation a request went to. */
function operationOf(request) {
  const url = new URL(request.url);
  for (const [key, entry] of operations) {
    const [method] = key.split(" ");
    const pattern = new RegExp(`^${entry.path.replace(/\{[^}]+\}/g, "[^/]+")}$`);
    if (method === request.method && pattern.test(url.pathname)) {
      return { key, entry, url };
    }
  }
  assert.fail(`${request.method} ${url.pathname} isn't in a billing OpenAPI file`);
}

/** A query value as the file's schema reads it: integers are numbers. */
function queryValue(schema, value) {
  return schema.type === "integer" ? Number(value) : value;
}

/**
 * The request is one the file accepts: its route, its query (every required
 * parameter, no other, each value valid), its path's org_id, and its body.
 * Returns the operation's key.
 */
function checkRequest(request) {
  const { key, entry, url } = operationOf(request);
  const params = parameters(entry);
  // X-Flatten-Response is never sent: answers are always filled in.
  assert.ok(Object.keys(request.headers).every((h) => h.toLowerCase() !== "x-flatten-response"));
  const query = params.filter((p) => p.in === "query");
  for (const p of query.filter((p) => p.required)) {
    assert.ok(url.searchParams.has(p.name), `${key}: ${p.name} is required`);
  }
  for (const [name, value] of url.searchParams) {
    const p = query.find((q) => q.name === name);
    assert.ok(p !== undefined, `${key}: ${name} isn't a query parameter of the file`);
    const schema =
      p.schema.$ref === undefined ? p.schema : { $ref: `${entry.file}${p.schema.$ref}` };
    const check = ajv.compile(schema);
    const resolved = resolve(entry.file, p.schema, "schemas");
    assert.ok(
      check(queryValue(resolved, value)),
      `${key}: ${name}=${value}: ${ajv.errorsText(check.errors)}`,
    );
  }
  if (url.searchParams.has("org_id")) {
    assert.equal(url.searchParams.get("org_id"), ORG);
  }
  if (params.some((p) => p.in === "path" && p.name === "org_id")) {
    assert.ok(url.pathname.endsWith(`/${ORG}`), `${key}: org_id in the path`);
  }
  const bodySchema = entry.operation.requestBody?.content?.["application/json"]?.schema;
  if (bodySchema === undefined) {
    assert.equal(request.body, null);
  } else {
    validate(entry.file, bodySchema.$ref.split("/").pop(), JSON.parse(request.body));
  }
  return key;
}

const ACCOUNT_LIST = "POST /api/v1/billing/account/entry/list";
const INVOICE_LIST = "POST /api/v1/billing/invoice/list";
const RECEIPT_LIST = "POST /api/v1/billing/payment/receipt/list";
const METHOD_LIST = "POST /api/v1/billing/payment-method/list";
const PUT_CONTACT = "PUT /api/v1/billing/notification/contact/{org_id}";
const LISTS = [ACCOUNT_LIST, INVOICE_LIST, RECEIPT_LIST, METHOD_LIST];

/** Each SDK call, with every optional parameter set: the answer is the file's example. */
const calls = [
  [
    "GET /api/v1/billing/account",
    (ubik) => ubik.billingAccount().get({ as_of_timestamp_milli: 1796015160000 }),
  ],
  [
    ACCOUNT_LIST,
    (ubik) => {
      const { language, list_query } = requestExample(ACCOUNT_LIST);
      return ubik.billingAccount().listEntries(language, list_query);
    },
  ],
  [
    "GET /api/v1/billing/account/payment/{id}/proof",
    (ubik) => ubik.billingAccount().getPaymentProofLink(ID),
  ],
  [INVOICE_LIST, (ubik) => ubik.invoices().list(requestExample(INVOICE_LIST).list_query)],
  ["GET /api/v1/billing/invoice/{invoice_id}", (ubik) => ubik.invoices().get(ID)],
  [
    "GET /api/v1/billing/invoice/{invoice_id}/document",
    (ubik) => ubik.invoices().getDocument(ID, "fr", ID2),
  ],
  ["GET /api/v1/billing/invoice/{invoice_id}/pdf", (ubik) => ubik.invoices().getPdfLink(ID, "en")],
  [
    "GET /api/v1/billing/invoice/{invoice_id}/credit-note/{credit_note_id}/pdf",
    (ubik) => ubik.invoices().getCreditNotePdfLink(ID, ID2, "fr"),
  ],
  [
    "GET /api/v1/billing/current-period",
    (ubik) => ubik.invoices().getCurrentPeriod("America/Montreal"),
  ],
  ["GET /api/v1/billing/schedule", (ubik) => ubik.invoices().getBillingSchedule()],
  ["GET /api/v1/billing/cost-history", (ubik) => ubik.invoices().getCostHistory({ offset: 12 })],
  ["GET /api/v1/billing/rate/{code}", (ubik) => ubik.invoices().getRate("CALL_RECORDING")],
  ["GET /api/v1/billing/payment/state", (ubik) => ubik.payments().getState()],
  [
    RECEIPT_LIST,
    (ubik) => {
      const { language, list_query } = requestExample(RECEIPT_LIST);
      return ubik.payments().listReceipts(language, list_query);
    },
  ],
  [
    "GET /api/v1/billing/payment/receipt/{id}/pdf",
    (ubik) => ubik.payments().getReceiptPdfLink(ID, "en"),
  ],
  [
    METHOD_LIST,
    (ubik) => ubik.payments().listPaymentMethods(requestExample(METHOD_LIST).list_query),
  ],
  ["GET /api/v1/billing/payment-method/{id}", (ubik) => ubik.payments().getPaymentMethod(ID)],
  ["GET /api/v1/billing/notification/contact/{org_id}", (ubik) => ubik.billingContacts().get()],
  [PUT_CONTACT, (ubik) => ubik.billingContacts().replace(requestExample(PUT_CONTACT))],
];

function client(answer) {
  const httpClient = new FakeHttpClient(jsonResponse(200, answer));
  const authClient = new FakeAuthClient();
  return { ubik: new UBIK({ orgId: ORG, authClient, httpClient }), httpClient, authClient };
}

test("the SDK calls every route of the four files, and no other", () => {
  assert.equal(operations.size, 19);
  assert.deepEqual(calls.map(([key]) => key).sort(), [...operations.keys()].sort());
});

for (const [key, call] of calls) {
  test(`${key}: method, path, query, scopes and body are the file's; the example comes back as is`, async () => {
    const { file, operation } = operations.get(key);
    const { status, content } = success(operation);
    const answer = example(content);
    const httpClient = new FakeHttpClient(jsonResponse(status, answer));
    const authClient = new FakeAuthClient();
    const ubik = new UBIK({ orgId: ORG, authClient, httpClient });
    const result = await call(ubik);

    const [request] = httpClient.requests;
    assert.equal(httpClient.requests.length, 1);
    assert.equal(checkRequest(request), key);
    assert.deepEqual(authClient.calls, [
      operation["x-api-key-scopes"].map((scope) => scope.replace("{org_id}", ORG)),
    ]);
    const url = new URL(request.url);
    const query = parameters(operations.get(key)).filter((p) => p.in === "query");
    // Every optional parameter is set here: the query has exactly the file's.
    assert.deepEqual([...url.searchParams.keys()].sort(), query.map((p) => p.name).sort());
    if (operation.requestBody !== undefined) {
      const expected = requestExample(key);
      assert.deepEqual(
        JSON.parse(request.body),
        expected.org_id === undefined ? expected : { ...expected, org_id: ORG },
      );
    }

    validate(file, content.schema.$ref.split("/").pop(), answer);
    if (LISTS.includes(key)) {
      assert.deepEqual(result.data, answer.data);
      assert.equal(result.total, answer.total);
    } else {
      assert.deepEqual(result, answer);
    }
  });
}

/** The list_query of a list's request schema. */
function listQuerySchema(key) {
  const { file, operation } = operations.get(key);
  const name = operation.requestBody.content["application/json"].schema.$ref.split("/").pop();
  return documents.get(file).components.schemas[name].properties.list_query.properties;
}

/** A value of the right kind for a field: whole numbers for numbers and times. */
function sampleValue(field) {
  if (/_timestamp_milli$|_cents$|^org_sequence$/.test(field)) {
    return "1796015160000";
  }
  if (field === "status") {
    return "OVERDUE";
  }
  if (field === "kind") {
    return "MONTHLY";
  }
  return ID;
}

/** The operators the file takes for a list's filter (a $ref or inline enum). */
function operators(key) {
  const { file } = operations.get(key);
  const operator = listQuerySchema(key).filter.properties.operation_list.items.properties.operator;
  return resolve(file, operator, "schemas").enum;
}

/**
 * Every list_query shape a list can send: none; each filter field with each
 * operator the file takes (status with = and != only, as its description
 * says); each sort field, ascending and descending; the limits' bounds.
 */
function listQueries(key) {
  const schema = listQuerySchema(key);
  const fields = schema.filter.properties.operation_list.items.properties.field_name.enum;
  const queries = [undefined, {}];
  for (const field of fields) {
    for (const operator of operators(key)) {
      if (field === "status" && !["=", "!="].includes(operator)) {
        continue;
      }
      const values =
        operator === "=" ? [sampleValue(field), sampleValue(field)] : [sampleValue(field)];
      queries.push({ filter: { operation_list: [{ field_name: field, operator, values }] } });
    }
  }
  for (const field_name of schema.sort.properties.field_name.enum) {
    for (const is_ascending of [true, false]) {
      queries.push({ sort: { field_name, is_ascending } });
    }
  }
  queries.push({ limit: { nb_per_page: 1, page: 1 } }, { limit: { nb_per_page: 100, page: 7 } });
  queries.push({
    filter: {
      operation_list: fields.slice(0, 2).map((field_name) => ({
        field_name,
        operator: "=",
        values: [sampleValue(field_name)],
      })),
    },
    sort: { field_name: schema.sort.properties.field_name.enum.at(-1), is_ascending: true },
    limit: { nb_per_page: 50, page: 2 },
  });
  return queries;
}

const LIST_CALLS = {
  [ACCOUNT_LIST]: (ubik, query, language) => ubik.billingAccount().listEntries(language, query),
  [INVOICE_LIST]: (ubik, query) => ubik.invoices().list(query),
  [RECEIPT_LIST]: (ubik, query, language) => ubik.payments().listReceipts(language, query),
  [METHOD_LIST]: (ubik, query) => ubik.payments().listPaymentMethods(query),
};

for (const key of LISTS) {
  test(`${key}: every list_query shape the SDK sends (each filter, sort and limit, with and without), in fr and en, is valid for the file`, async () => {
    let shapes = 0;
    for (const query of listQueries(key)) {
      for (const language of ["fr", "en"]) {
        const { ubik, httpClient } = client({ data: [], total: 0 });
        await LIST_CALLS[key](ubik, query, language);
        assert.equal(checkRequest(httpClient.requests[0]), key);
        const body = JSON.parse(httpClient.requests[0].body);
        if (query?.filter !== undefined) {
          assert.deepEqual(body.list_query.filter, query.filter);
        }
        shapes++;
      }
    }
    assert.ok(shapes > 10);
  });
}

test("the lists' default order is the order the files give as the default", async () => {
  // The order each list's description calls its default; the files' examples send it.
  const expected = {
    [ACCOUNT_LIST]: { field_name: "", is_ascending: false },
    [INVOICE_LIST]: { field_name: "", is_ascending: false },
    [RECEIPT_LIST]: { field_name: "", is_ascending: true },
    [METHOD_LIST]: { field_name: "creation_timestamp_milli", is_ascending: false },
  };
  for (const key of LISTS) {
    const { ubik, httpClient } = client({ data: [], total: 0 });
    await LIST_CALLS[key](ubik, undefined, "fr");
    const { list_query } = JSON.parse(httpClient.requests[0].body);
    assert.deepEqual(list_query.sort, expected[key], key);
    assert.deepEqual(list_query.sort, requestExample(key).list_query.sort, key);
    assert.deepEqual(list_query.limit, { nb_per_page: 100, page: 1 });
    assert.equal(listQuerySchema(key).limit.properties.nb_per_page.maximum, 100);
  }
  const s = (key) => listQuerySchema(key).sort.properties;
  assert.match(s(ACCOUNT_LIST).field_name.description, /empty sorts on occurred_timestamp_milli/);
  assert.match(
    s(ACCOUNT_LIST).is_ascending.description,
    /false or left out for descending \(the latest first\)/,
  );
  assert.match(
    s(INVOICE_LIST).field_name.description,
    /empty for issued_timestamp_milli, the latest first/,
  );
  assert.match(
    s(RECEIPT_LIST).field_name.description,
    /empty sorts by when the receipt was made, oldest first/,
  );
  assert.match(s(METHOD_LIST).is_ascending.description, /false or left out for newest first/);
});

test("each optional query parameter, set and unset, and each language, is valid for the file", async () => {
  const shapes = [
    (ubik) => ubik.billingAccount().get(),
    (ubik) => ubik.billingAccount().get({}),
    (ubik) => ubik.billingAccount().get({ as_of_timestamp_milli: 0 }),
    (ubik) => ubik.billingAccount().get({ as_of_timestamp_milli: 1796015160000 }),
    (ubik) => ubik.invoices().getCostHistory(),
    (ubik) => ubik.invoices().getCostHistory({ offset: 0 }),
    (ubik) => ubik.invoices().getCostHistory({ offset: 3 }),
    (ubik) => ubik.invoices().getCurrentPeriod("America/Vancouver"),
  ];
  for (const language of ["fr", "en"]) {
    shapes.push(
      (ubik) => ubik.invoices().getDocument(ID, language),
      (ubik) => ubik.invoices().getPdfLink(ID, language),
      (ubik) => ubik.invoices().getCreditNotePdfLink(ID, ID2, language),
      (ubik) => ubik.payments().getReceiptPdfLink(ID, language),
    );
  }
  for (const shape of shapes) {
    const { ubik, httpClient } = client({
      download_url: "https://storage.test/x",
      expires_timestamp_milli: 1,
    });
    await shape(ubik);
    checkRequest(httpClient.requests[0]);
  }
  const unset = client({});
  await unset.ubik.billingAccount().get();
  assert.equal(new URL(unset.httpClient.requests[0].url).search, `?org_id=${ORG}`);
});

test("the contacts with 1 and 10 entries, in each language, are a PutContactRequest", async () => {
  for (const count of [1, 10]) {
    const contact_list = Array.from({ length: count }, (_, i) => ({
      email: `billing${i}@example.com`,
      language: i % 2 === 0 ? "fr" : "en",
    }));
    const { ubik, httpClient } = client({});
    await ubik.billingContacts().replace({ contact_list });
    assert.equal(checkRequest(httpClient.requests[0]), PUT_CONTACT);
    assert.deepEqual(JSON.parse(httpClient.requests[0].body), { contact_list });
  }
  const { contact_list } =
    documents.get("billing-contacts").components.schemas.PutContactRequest.properties;
  assert.equal(contact_list.minItems, 1);
  assert.match(contact_list.description, /1 to 10 different emails/);
});

test("the files still say what the JSDoc says: scopes, short-lived links, 409s, the PUT replaces the whole list", () => {
  for (const [key, { operation }] of operations) {
    assert.deepEqual(
      operation["x-api-key-scopes"],
      key === PUT_CONTACT ? ["billing:{org_id}:rw"] : ["billing:{org_id}:r"],
      key,
    );
  }
  const links = [
    "GET /api/v1/billing/account/payment/{id}/proof",
    "GET /api/v1/billing/invoice/{invoice_id}/pdf",
    "GET /api/v1/billing/invoice/{invoice_id}/credit-note/{credit_note_id}/pdf",
    "GET /api/v1/billing/payment/receipt/{id}/pdf",
  ];
  for (const key of links) {
    const { operation } = operations.get(key);
    assert.match(
      operation.description.replace(/\s+/g, " "),
      /The link is short-lived: ask for a new one each time/,
      key,
    );
    assert.ok(operation.responses["404"] !== undefined, key);
    assert.ok(operation.responses["409"] !== undefined, key);
    assert.equal(success(operation).content.schema.$ref, "#/components/schemas/DocumentDownload");
  }
  const put = operations.get(PUT_CONTACT).operation.description.replace(/\s+/g, " ");
  assert.match(put, /The list replaces the whole current one: a contact you don't send is removed/);
  assert.match(put, /an email sent twice is kept once, with its first language/);
  assert.match(put, /administrators receive an email/);
  const payments = documents.get("billing-payments").components.schemas;
  assert.deepEqual(payments.Operator.enum, ["="]);
  assert.equal(
    payments.ListReceiptRequest.properties.list_query.properties.filter.properties.operation_list
      .items.properties.values.maxItems,
    100,
  );
  const invoices = documents.get("billing-invoices").components.schemas;
  const invoiceQuery = invoices.CustomerListInvoiceRequest.properties.list_query.properties;
  assert.deepEqual(invoiceQuery.sort.properties.field_name.enum, [
    "",
    ...invoiceQuery.filter.properties.operation_list.items.properties.field_name.enum.filter(
      (f) => f !== "status",
    ),
  ]);
  const period = parameters(operations.get("GET /api/v1/billing/current-period"));
  assert.equal(period.find((p) => p.name === "timezone").required, true);
  assert.match(
    operations.get("GET /api/v1/billing/current-period").operation.responses["422"].description,
    /can't be priced/,
  );
  assert.match(
    parameters(operations.get("GET /api/v1/billing/account/payment/{id}/proof")).find(
      (p) => p.name === "id",
    ).description,
    /id of its entry in the entry list \(not the proof's id\)/,
  );
});
