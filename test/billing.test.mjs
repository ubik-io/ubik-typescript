// ubik.billingAccount(), ubik.invoices(), ubik.payments(), ubik.billingContacts():
// routes, scopes (billing read; read/write for the contacts' replace only),
// list defaults and paging, languages refused before sending, the PDF and
// proof links and their downloads, errors.
import assert from "node:assert/strict";
import { test } from "node:test";
import { NotFoundError, UBIK, UBIKError } from "@ubik-io/ubik";
import { FakeAuthClient, FakeHttpClient, jsonResponse, response } from "./helpers.mjs";

const ORG = "org-1";
const READ = [`billing:${ORG}:r`];
const WRITE = [`billing:${ORG}:rw`];
const LINK = { download_url: "https://storage.test/f.pdf?sig=1", expires_timestamp_milli: 1 };

function client(...handlers) {
  const httpClient = new FakeHttpClient(...handlers);
  const authClient = new FakeAuthClient();
  const ubik = new UBIK({ orgId: ORG, authClient, httpClient, host: "https://api.test" });
  return { ubik, httpClient, authClient };
}

async function readAll(stream) {
  return new TextDecoder().decode(await new Response(stream).arrayBuffer());
}

function methodsOf(module) {
  return Object.getOwnPropertyNames(Object.getPrototypeOf(module)).sort();
}

// Billing account

test("billingAccount().get sends GET /api/v1/billing/account?org_id= with billing read only", async () => {
  const account = { org_id: ORG, balance_cents: 1250, legacy_account_migration: null };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, account));
  assert.deepEqual(await ubik.billingAccount().get(), account);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/billing/account?org_id=org-1");
  assert.equal(request.body, null);
  assert.deepEqual(authClient.calls, [READ]);
});

test("billingAccount().get sends as_of_timestamp_milli when given, 0 included", async () => {
  for (const [value, query] of [
    [1796015160000, "&as_of_timestamp_milli=1796015160000"],
    [0, "&as_of_timestamp_milli=0"],
  ]) {
    const { ubik, httpClient } = client(jsonResponse(200, {}));
    await ubik.billingAccount().get({ as_of_timestamp_milli: value });
    assert.equal(
      httpClient.requests[0].url,
      `https://api.test/api/v1/billing/account?org_id=org-1${query}`,
    );
  }
});

test("listEntries sends { org_id, language, list_query }: the latest first, 100 per page", async () => {
  const entry = { id: "e1", kind: "SOMETHING_NEW", receipt: null };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, { data: [entry], total: 1 }));
  const page = await ubik.billingAccount().listEntries("en");
  assert.deepEqual(page.data, [entry]);
  assert.equal(page.total, 1);
  const [request] = httpClient.requests;
  assert.equal(request.method, "POST");
  assert.equal(request.url, "https://api.test/api/v1/billing/account/entry/list");
  assert.deepEqual(JSON.parse(request.body), {
    org_id: ORG,
    language: "en",
    list_query: {
      filter: { operation_list: [] },
      sort: { field_name: "", is_ascending: false },
      limit: { nb_per_page: 100, page: 1 },
    },
  });
  assert.deepEqual(authClient.calls, [READ]);
});

test("listEntries keeps the caller's filter, sort and limit as given, and the default order with a filter only", async () => {
  const query = {
    filter: {
      operation_list: [
        { field_name: "created_timestamp_milli", operator: "<=", values: ["1796015160000"] },
      ],
    },
    sort: { field_name: "amount_cents", is_ascending: true },
    limit: { nb_per_page: 20, page: 3 },
  };
  const first = client(jsonResponse(200, { data: [], total: 0 }));
  await first.ubik.billingAccount().listEntries("fr", query);
  assert.deepEqual(JSON.parse(first.httpClient.requests[0].body).list_query, query);
  const second = client(jsonResponse(200, { data: [], total: 0 }));
  await second.ubik.billingAccount().listEntries("fr", { filter: query.filter });
  assert.deepEqual(JSON.parse(second.httpClient.requests[0].body).list_query.sort, {
    field_name: "",
    is_ascending: false,
  });
});

test("listEntries and listReceipts: a language other than fr or en rejects before any call, also with for await", async () => {
  const { ubik, httpClient } = client();
  const lists = [
    (language) => ubik.billingAccount().listEntries(language),
    (language) => ubik.payments().listReceipts(language),
  ];
  for (const list of lists) {
    for (const language of [undefined, "", "FR", "es"]) {
      await assert.rejects(list(language), /language must be fr or en/);
      await assert.rejects(async () => {
        for await (const item of list(language)) {
          assert.fail(`no item expected, got ${JSON.stringify(item)}`);
        }
      }, /language must be fr or en/);
    }
  }
  assert.equal(httpClient.requests.length, 0);
});

test("getPaymentProofLink sends GET /api/v1/billing/account/payment/{id}/proof?org_id=", async () => {
  const { ubik, httpClient, authClient } = client(jsonResponse(200, LINK));
  assert.deepEqual(await ubik.billingAccount().getPaymentProofLink("e/1"), LINK);
  assert.equal(
    httpClient.requests[0].url,
    "https://api.test/api/v1/billing/account/payment/e%2F1/proof?org_id=org-1",
  );
  assert.deepEqual(authClient.calls, [READ]);
});

test("downloadPaymentProof gets a new link, then the file without the token", async () => {
  const { ubik, httpClient } = client(jsonResponse(200, LINK), response(200, "JPEG bytes"));
  assert.equal(await readAll(await ubik.billingAccount().downloadPaymentProof("e1")), "JPEG bytes");
  const [, file] = httpClient.requests;
  assert.equal(file.url, LINK.download_url);
  assert.equal(file.headers.Authorization, undefined);
});

test("billingAccount() has get, listEntries and the proof's link and download only", () => {
  const { ubik } = client();
  assert.deepEqual(methodsOf(ubik.billingAccount()), [
    "constructor",
    "downloadPaymentProof",
    "get",
    "getPaymentProofLink",
    "listEntries",
  ]);
});

// Invoices

test("invoices().list sends { org_id, list_query }: the latest issued first, 100 per page", async () => {
  const { ubik, httpClient, authClient } = client(jsonResponse(200, { data: null, total: 0 }));
  const page = await ubik.invoices().list();
  assert.deepEqual(page.data, []);
  const [request] = httpClient.requests;
  assert.equal(request.url, "https://api.test/api/v1/billing/invoice/list");
  assert.deepEqual(JSON.parse(request.body), {
    org_id: ORG,
    list_query: {
      filter: { operation_list: [] },
      sort: { field_name: "", is_ascending: false },
      limit: { nb_per_page: 100, page: 1 },
    },
  });
  assert.deepEqual(authClient.calls, [READ]);
});

test("invoices().list: for await walks every page, then stops", async () => {
  const { ubik, httpClient } = client(
    jsonResponse(200, { data: [{ id: "a" }, { id: "b" }], total: 3 }),
    jsonResponse(200, { data: [{ id: "c" }], total: 3 }),
  );
  const ids = [];
  const query = {
    filter: { operation_list: [{ field_name: "status", operator: "!=", values: ["PAID"] }] },
    limit: { nb_per_page: 2, page: 1 },
  };
  for await (const invoice of ubik.invoices().list(query)) {
    ids.push(invoice.id);
  }
  assert.deepEqual(ids, ["a", "b", "c"]);
  const bodies = httpClient.requests.map((r) => JSON.parse(r.body).list_query);
  assert.deepEqual(
    bodies.map((q) => q.limit.page),
    [1, 2],
  );
  assert.deepEqual(bodies[1].filter, query.filter);
});

test("invoices().get, getDocument: the invoice's routes, encoded ids, billing read", async () => {
  const { ubik, httpClient, authClient } = client(
    jsonResponse(200, { id: "i/1" }),
    jsonResponse(200, { id: "i/1", lang: "en", html: "<html></html>" }),
  );
  assert.deepEqual(await ubik.invoices().get("i/1"), { id: "i/1" });
  assert.equal((await ubik.invoices().getDocument("i/1", "en")).html, "<html></html>");
  assert.deepEqual(
    httpClient.requests.map((r) => `${r.method} ${r.url}`),
    [
      "GET https://api.test/api/v1/billing/invoice/i%2F1?org_id=org-1",
      "GET https://api.test/api/v1/billing/invoice/i%2F1/document?org_id=org-1&lang=en",
    ],
  );
  assert.deepEqual(authClient.calls, [READ, READ]);
});

test("invoices().getDocument: one billing identity's part, the part under none, or the whole invoice", async () => {
  for (const [args, query] of [
    [["identity/1"], "&billing_identity_id=identity%2F1"],
    // Empty asks for the costs under no billing identity: it must be sent.
    [[""], "&billing_identity_id="],
    [[undefined], ""],
    [[], ""],
  ]) {
    const { ubik, httpClient } = client(jsonResponse(200, { html: "" }));
    await ubik.invoices().getDocument("i1", "fr", ...args);
    assert.equal(
      httpClient.requests[0].url,
      `https://api.test/api/v1/billing/invoice/i1/document?org_id=org-1&lang=fr${query}`,
    );
  }
});

test("invoices().get: a 404 is a NotFoundError", async () => {
  const { ubik } = client(response(404, ""));
  const error = await ubik
    .invoices()
    .get("i1")
    .catch((e) => e);
  assert.ok(error instanceof NotFoundError);
});

test("the PDF links: invoice, credit note and receipt, with their language", async () => {
  const { ubik, httpClient, authClient } = client(
    jsonResponse(200, LINK),
    jsonResponse(200, LINK),
    jsonResponse(200, LINK),
  );
  assert.deepEqual(await ubik.invoices().getPdfLink("i1", "fr"), LINK);
  assert.deepEqual(await ubik.invoices().getCreditNotePdfLink("i1", "c 1", "en"), LINK);
  assert.deepEqual(await ubik.payments().getReceiptPdfLink("e1", "fr"), LINK);
  assert.deepEqual(
    httpClient.requests.map((r) => r.url),
    [
      "https://api.test/api/v1/billing/invoice/i1/pdf?org_id=org-1&language=fr",
      "https://api.test/api/v1/billing/invoice/i1/credit-note/c%201/pdf?org_id=org-1&language=en",
      "https://api.test/api/v1/billing/payment/receipt/e1/pdf?org_id=org-1&language=fr",
    ],
  );
  assert.deepEqual(authClient.calls, [READ, READ, READ]);
});

test("the links and getDocument: a language other than fr or en rejects before any call", async () => {
  const { ubik, httpClient } = client();
  for (const language of [undefined, "", "EN", "de"]) {
    await assert.rejects(ubik.invoices().getDocument("i1", language), /lang must be fr or en/);
    await assert.rejects(ubik.invoices().getPdfLink("i1", language), /language must be fr or en/);
    await assert.rejects(ubik.invoices().downloadPdf("i1", language), /language must be fr or en/);
    await assert.rejects(
      ubik.invoices().getCreditNotePdfLink("i1", "c1", language),
      /language must be fr or en/,
    );
    await assert.rejects(
      ubik.payments().getReceiptPdfLink("e1", language),
      /language must be fr or en/,
    );
  }
  assert.equal(httpClient.requests.length, 0);
});

test("the links: a 409 (not ready yet) is a UBIKError with the API's message", async () => {
  const calls = [
    (ubik) => ubik.invoices().getPdfLink("i1", "fr"),
    (ubik) => ubik.invoices().getCreditNotePdfLink("i1", "c1", "fr"),
    (ubik) => ubik.payments().getReceiptPdfLink("e1", "fr"),
    (ubik) => ubik.billingAccount().getPaymentProofLink("e1"),
  ];
  for (const call of calls) {
    const { ubik } = client(response(409, "the PDF isn't ready"));
    const error = await call(ubik).catch((e) => e);
    assert.ok(error instanceof UBIKError);
    assert.equal(error.statusCode, 409);
    assert.match(error.message, /the PDF isn't ready/);
  }
});

test("the links: an answer without a download_url is an error, not an empty link", async () => {
  const calls = [
    (ubik) => ubik.invoices().getPdfLink("i1", "fr"),
    (ubik) => ubik.invoices().getCreditNotePdfLink("i1", "c1", "fr"),
    (ubik) => ubik.payments().getReceiptPdfLink("e1", "fr"),
    (ubik) => ubik.billingAccount().getPaymentProofLink("e1"),
  ];
  for (const call of calls) {
    for (const answer of [{}, { download_url: "" }, { download_url: 1 }]) {
      const { ubik } = client(jsonResponse(200, answer));
      await assert.rejects(call(ubik), /The answer has no download_url/);
    }
  }
});

test("the downloads ask for a new link on every call, then get the file without the token", async () => {
  const downloads = [
    [
      (ubik) => ubik.invoices().downloadPdf("i1", "en"),
      "/api/v1/billing/invoice/i1/pdf?org_id=org-1&language=en",
    ],
    [
      (ubik) => ubik.invoices().downloadCreditNotePdf("i1", "c1", "fr"),
      "/api/v1/billing/invoice/i1/credit-note/c1/pdf?org_id=org-1&language=fr",
    ],
    [
      (ubik) => ubik.payments().downloadReceiptPdf("e1", "en"),
      "/api/v1/billing/payment/receipt/e1/pdf?org_id=org-1&language=en",
    ],
    [
      (ubik) => ubik.billingAccount().downloadPaymentProof("e1"),
      "/api/v1/billing/account/payment/e1/proof?org_id=org-1",
    ],
  ];
  for (const [download, path] of downloads) {
    const { ubik, httpClient } = client(
      jsonResponse(200, { download_url: "https://storage.test/1.pdf" }),
      response(200, "one"),
      jsonResponse(200, { download_url: "https://storage.test/2.pdf" }),
      response(200, "two"),
    );
    assert.equal(await readAll(await download(ubik)), "one");
    assert.equal(await readAll(await download(ubik)), "two");
    assert.deepEqual(
      httpClient.requests.map((r) => r.url),
      [
        `https://api.test${path}`,
        "https://storage.test/1.pdf",
        `https://api.test${path}`,
        "https://storage.test/2.pdf",
      ],
    );
    for (const file of [httpClient.requests[1], httpClient.requests[3]]) {
      assert.equal(file.headers.Authorization, undefined);
      assert.equal(file.headers["UBIK-Req-Id"], undefined);
    }
  }
});

test("getCurrentPeriod sends the timezone; an empty one rejects before any call; a 422 is a UBIKError", async () => {
  const { ubik, httpClient, authClient } = client(
    jsonResponse(200, { currency: "CAD", days: [] }),
    response(422, "the billing address is missing"),
  );
  assert.equal((await ubik.invoices().getCurrentPeriod("America/Montreal")).currency, "CAD");
  assert.equal(
    httpClient.requests[0].url,
    "https://api.test/api/v1/billing/current-period?org_id=org-1&timezone=America%2FMontreal",
  );
  const error = await ubik
    .invoices()
    .getCurrentPeriod("America/Toronto")
    .catch((e) => e);
  assert.equal(error.statusCode, 422);
  for (const timezone of [undefined, ""]) {
    await assert.rejects(ubik.invoices().getCurrentPeriod(timezone), /timezone is required/);
  }
  assert.equal(httpClient.requests.length, 2);
  assert.deepEqual(authClient.calls, [READ, READ]);
});

test("getBillingSchedule, getCostHistory and getRate: their routes, offset only when given", async () => {
  const { ubik, httpClient, authClient } = client(
    jsonResponse(200, { billing_period_days: 30 }),
    jsonResponse(200, { periods: [] }),
    jsonResponse(200, { periods: [] }),
    jsonResponse(200, { periods: [] }),
    jsonResponse(200, { recurring: [] }),
  );
  await ubik.invoices().getBillingSchedule();
  await ubik.invoices().getCostHistory();
  await ubik.invoices().getCostHistory({ offset: 0 });
  await ubik.invoices().getCostHistory({ offset: 12 });
  await ubik.invoices().getRate("CALL_RECORDING");
  assert.deepEqual(
    httpClient.requests.map((r) => `${r.method} ${r.url}`),
    [
      "GET https://api.test/api/v1/billing/schedule?org_id=org-1",
      "GET https://api.test/api/v1/billing/cost-history?org_id=org-1",
      "GET https://api.test/api/v1/billing/cost-history?org_id=org-1&offset=0",
      "GET https://api.test/api/v1/billing/cost-history?org_id=org-1&offset=12",
      "GET https://api.test/api/v1/billing/rate/CALL_RECORDING?org_id=org-1",
    ],
  );
  assert.deepEqual(authClient.calls, [READ, READ, READ, READ, READ]);
  await assert.rejects(ubik.invoices().getRate(""), /code is required/);
});

test("invoices() has its list, get, document, PDF links and downloads, period, schedule, cost history and rate only", () => {
  const { ubik } = client();
  assert.deepEqual(methodsOf(ubik.invoices()), [
    "constructor",
    "downloadCreditNotePdf",
    "downloadPdf",
    "get",
    "getBillingSchedule",
    "getCostHistory",
    "getCreditNotePdfLink",
    "getCurrentPeriod",
    "getDocument",
    "getPdfLink",
    "getRate",
    "list",
  ]);
});

// Payments

test("payments().getState sends GET /api/v1/billing/payment/state?org_id=", async () => {
  const state = { declined_charge: null, processing_charge: null };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, state));
  assert.deepEqual(await ubik.payments().getState(), state);
  assert.equal(
    httpClient.requests[0].url,
    "https://api.test/api/v1/billing/payment/state?org_id=org-1",
  );
  assert.deepEqual(authClient.calls, [READ]);
});

test("listReceipts sends { org_id, language, list_query }, the list's own order, and the caller's filter as given", async () => {
  const { ubik, httpClient, authClient } = client(
    jsonResponse(200, { data: [{ entry_id: "e1", status: "PROCESSING" }], total: 1 }),
    jsonResponse(200, { data: [], total: 0 }),
  );
  const page = await ubik.payments().listReceipts("fr");
  assert.equal(page.data[0].status, "PROCESSING");
  assert.equal(httpClient.requests[0].url, "https://api.test/api/v1/billing/payment/receipt/list");
  assert.deepEqual(JSON.parse(httpClient.requests[0].body), {
    org_id: ORG,
    language: "fr",
    list_query: {
      filter: { operation_list: [] },
      sort: { field_name: "", is_ascending: true },
      limit: { nb_per_page: 100, page: 1 },
    },
  });
  const filter = {
    operation_list: [{ field_name: "entry_id", operator: "=", values: ["e1", "e2"] }],
  };
  await ubik.payments().listReceipts("en", { filter });
  assert.deepEqual(JSON.parse(httpClient.requests[1].body).list_query.filter, filter);
  assert.deepEqual(authClient.calls, [READ, READ]);
});

test("listPaymentMethods sends { org_id, list_query }: newest first; getPaymentMethod its route", async () => {
  const { ubik, httpClient, authClient } = client(
    jsonResponse(200, { data: [{ id: "pm1", type: "AUTOMATIC_CREDIT_CARD" }], total: 1 }),
    jsonResponse(200, { id: "pm 1", credit_card_info: null }),
  );
  const page = await ubik.payments().listPaymentMethods();
  assert.equal(page.data[0].id, "pm1");
  assert.equal(httpClient.requests[0].url, "https://api.test/api/v1/billing/payment-method/list");
  assert.deepEqual(JSON.parse(httpClient.requests[0].body), {
    org_id: ORG,
    list_query: {
      filter: { operation_list: [] },
      sort: { field_name: "creation_timestamp_milli", is_ascending: false },
      limit: { nb_per_page: 100, page: 1 },
    },
  });
  assert.equal((await ubik.payments().getPaymentMethod("pm 1")).credit_card_info, null);
  assert.equal(
    httpClient.requests[1].url,
    "https://api.test/api/v1/billing/payment-method/pm%201?org_id=org-1",
  );
  assert.deepEqual(authClient.calls, [READ, READ]);
});

test("payments() has the payment state, receipts and payment methods only", () => {
  const { ubik } = client();
  assert.deepEqual(methodsOf(ubik.payments()), [
    "constructor",
    "downloadReceiptPdf",
    "getPaymentMethod",
    "getReceiptPdfLink",
    "getState",
    "listPaymentMethods",
    "listReceipts",
  ]);
});

// Billing contacts

test("billingContacts().get sends GET /api/v1/billing/notification/contact/{org_id} with billing read", async () => {
  const contacts = {
    org_id: ORG,
    contact_list: [],
    source: "",
    updated_by: "",
    updated_timestamp_milli: 0,
  };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, contacts));
  assert.deepEqual(await ubik.billingContacts().get(), contacts);
  const [request] = httpClient.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.url, "https://api.test/api/v1/billing/notification/contact/org-1");
  assert.deepEqual(authClient.calls, [READ]);
});

test("billingContacts().replace sends PUT with the whole list as given, billing read/write, and returns the list as saved", async () => {
  const saved = {
    org_id: ORG,
    contact_list: [{ email: "billing@example.com", language: "fr" }],
    source: "CUSTOMER",
    updated_by: "sa-1",
    updated_timestamp_milli: 1,
  };
  const { ubik, httpClient, authClient } = client(jsonResponse(200, saved));
  const request = { contact_list: [{ email: " Billing@Example.com ", language: "fr" }] };
  assert.deepEqual(await ubik.billingContacts().replace(request), saved);
  const [sent] = httpClient.requests;
  assert.equal(sent.method, "PUT");
  assert.equal(sent.url, "https://api.test/api/v1/billing/notification/contact/org-1");
  assert.deepEqual(JSON.parse(sent.body), request);
  assert.deepEqual(authClient.calls, [WRITE]);
});

test("billingContacts().replace: a 400 (nothing saved) is a UBIKError with the API's message", async () => {
  const { ubik } = client(response(400, "contact_list[1]: invalid email"));
  const error = await ubik
    .billingContacts()
    .replace({ contact_list: [] })
    .catch((e) => e);
  assert.ok(error instanceof UBIKError);
  assert.equal(error.statusCode, 400);
  assert.match(error.message, /contact_list\[1\]: invalid email/);
});

test("billingContacts() has get and replace only", () => {
  const { ubik } = client();
  assert.deepEqual(methodsOf(ubik.billingContacts()), ["constructor", "get", "replace"]);
});
