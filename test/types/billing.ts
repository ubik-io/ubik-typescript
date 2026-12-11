// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the billing types. A line marked @ts-expect-error must fail.
import type { BillingAccount, BillingContacts, Invoices, Payments, UBIK } from "@ubik-io/ubik";

export async function app(ubik: UBIK): Promise<number> {
  const account = ubik.billingAccount();
  const balance: BillingAccount.CustomerAccountResponse = await account.get({
    as_of_timestamp_milli: 1796015160000,
  });
  const migration: BillingAccount.CustomerLegacyAccountMigration | null =
    balance.legacy_account_migration;
  const entries: BillingAccount.ListEntriesQuery = {
    filter: {
      operation_list: [
        { field_name: "created_timestamp_milli", operator: "<=", values: ["1796015160000"] },
      ],
    },
    sort: { field_name: "occurred_timestamp_milli", is_ascending: false },
  };
  const badEntries: BillingAccount.ListEntriesQuery = {
    // @ts-expect-error: the entry list filters on the API's fields only
    filter: { operation_list: [{ field_name: "balance_after_cents", operator: "=", values: [] }] },
  };
  // @ts-expect-error: the language is fr or en
  void account.listEntries("es");
  let cents = 0;
  for await (const entry of account.listEntries("fr", entries)) {
    cents += entry.amount_cents;
    // A response enum is open: a new kind reads as a string.
    const kind: BillingAccount.CustomerKind = entry.kind;
    const known: string = kind;
    const proof: BillingAccount.PaymentProof | null = entry.proof;
    void [known, proof];
  }
  const proofLink: BillingAccount.DocumentDownload = await account.getPaymentProofLink("e1");
  const proofFile: ReadableStream<Uint8Array> = await account.downloadPaymentProof("e1");

  const invoices = ubik.invoices();
  const invoiceQuery: Invoices.ListInvoiceQuery = {
    filter: { operation_list: [{ field_name: "status", operator: "!=", values: ["PAID"] }] },
    sort: { field_name: "issued_timestamp_milli", is_ascending: true },
    limit: { nb_per_page: 100, page: 1 },
  };
  const badSort: Invoices.ListInvoiceQuery = {
    // @ts-expect-error: the invoice list doesn't sort on status
    sort: { field_name: "status", is_ascending: true },
  };
  for await (const summary of invoices.list(invoiceQuery)) {
    const status: Invoices.InvoiceStatus = summary.status;
    void status;
  }
  const invoice: Invoices.InvoiceResponse = await invoices.get("i1");
  const lines: Invoices.CustomerLineItemResponse[] = invoice.line_items;
  const page: Invoices.DocumentResponse = await invoices.getDocument(invoice.id, "en");
  const pdfLink: Invoices.DocumentDownload = await invoices.getPdfLink(invoice.id, "fr");
  const pdf: ReadableStream<Uint8Array> = await invoices.downloadPdf(invoice.id, "fr");
  const noteLink = await invoices.getCreditNotePdfLink(invoice.id, "c1", "en");
  const note: ReadableStream<Uint8Array> = await invoices.downloadCreditNotePdf("i1", "c1", "en");
  // @ts-expect-error: the PDF's language is fr or en
  await invoices.getPdfLink(invoice.id, "de");
  const period: Invoices.CurrentPeriod = await invoices.getCurrentPeriod("America/Montreal");
  const schedule: Invoices.BillingSchedule = await invoices.getBillingSchedule();
  const history: Invoices.CostHistoryResponse = await invoices.getCostHistory({ offset: 12 });
  const rate: Invoices.Rate = await invoices.getRate("CALL_RECORDING");

  const payments = ubik.payments();
  const state: Payments.PaymentState = await payments.getPaymentState();
  const declined: Payments.DeclinedCharge | null = state.declined_charge;
  const receipts: Payments.ListReceiptQuery = {
    filter: { operation_list: [{ field_name: "entry_id", operator: "=", values: ["e1"] }] },
  };
  const badReceipts: Payments.ListReceiptQuery = {
    // @ts-expect-error: the receipt list's filters take = only
    filter: { operation_list: [{ field_name: "entry_id", operator: "!=", values: ["e1"] }] },
  };
  for await (const receipt of payments.listReceipts("en", receipts)) {
    const ready: boolean = receipt.status === "DONE";
    void ready;
  }
  const receiptLink: Payments.DocumentDownload = await payments.getReceiptPdfLink("e1", "en");
  const receiptPdf: ReadableStream<Uint8Array> = await payments.downloadReceiptPdf("e1", "en");
  for await (const method of payments.listPaymentMethods({
    sort: { field_name: "creation_timestamp_milli", is_ascending: true },
  })) {
    const card: Payments.CreditCardInfo | null = method.credit_card_info;
    void card;
  }
  const method: Payments.PaymentMethodResponse = await payments.getPaymentMethod("pm1");

  const contacts = ubik.billingContacts();
  const current: BillingContacts.ContactResponse = await contacts.get();
  const request: BillingContacts.PutContactRequest = {
    contact_list: [...current.contact_list, { email: "billing@example.com", language: "fr" }],
  };
  const saved: BillingContacts.ContactResponse = await contacts.replace(request);
  // @ts-expect-error: a contact's language is en or fr
  await contacts.replace({ contact_list: [{ email: "billing@example.com", language: "es" }] });
  // @ts-expect-error: replace takes { contact_list }, not the list itself
  await contacts.replace(request.contact_list);

  void [migration, badEntries, proofLink, proofFile, badSort, lines, page, pdfLink, pdf];
  void [noteLink, note, period, schedule, history, rate, declined, badReceipts];
  void [receiptLink, receiptPdf, method, saved];
  return cents;
}
