/*
 * Copyright 2026 UBIK inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { billingReadScopes, checkBillingLanguage, checkDownloadLink } from "../internal/billing.js";
import { listPages } from "../internal/pages.js";
import { segment } from "../internal/segment.js";
import type { Transport } from "../internal/transport.js";
import type { Filter, Limit, PagePromise, Sort } from "../list.js";
import type * as Types from "./types.js";
import type {
  BillingSchedule,
  CostHistoryResponse,
  CurrentPeriod,
  CustomerListInvoiceResponse,
  DocumentDownload,
  DocumentResponse,
  InvoiceFieldName,
  InvoiceResponse,
  InvoiceSortFieldName,
  InvoiceSummary,
  Language,
  Rate,
} from "./types.js";

/**
 * What ubik.invoices().list() takes: the filters, the order and the page.
 * Every part is optional.
 */
interface ListInvoiceQuery {
  /**
   * status (an InvoiceStatus) takes = or != only. Numbers and times are whole
   * numbers, as strings.
   */
  filter?: Filter<InvoiceFieldName>;
  /**
   * Any field of the filter but status. Default: the latest issued first
   * (an empty field_name, which ignores is_ascending).
   */
  sort?: Sort<InvoiceSortFieldName>;
  /** Default: 100 per page (the most), page 1. */
  limit?: Limit;
}

/** What ubik.invoices().getCostHistory() takes. Every field is optional. */
interface GetCostHistoryRequest {
  /**
   * How many billing periods to go back from the latest invoice's. Absent or
   * 0: the latest 12. Sent as given; the API refuses a negative or fractional
   * value with a 400.
   */
  offset?: number;
}

/**
 * Your organization's invoices, their PDFs and credit notes, and what its
 * billing costs: the current period, the billing schedule, the cost history
 * and its rates. Get it with ubik.invoices(). The API key needs the right
 * "Billing: Read".
 */
export class Invoices {
  readonly #transport: Transport;

  /** Internal: use ubik.invoices(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * The organization's invoices, each with its payment status and what has
   * been settled on it, the latest issued first unless query.sort says
   * otherwise. An invoice is listed once issued. Returns the first page;
   * `for await` walks every page.
   */
  list(query: ListInvoiceQuery = {}): PagePromise<InvoiceSummary> {
    const transport = this.#transport;
    const sorted: ListInvoiceQuery = {
      ...query,
      sort: query.sort ?? { field_name: "", is_ascending: false },
    };
    return listPages<InvoiceSummary>(async (list_query) => {
      const answer = await transport.request<CustomerListInvoiceResponse>({
        method: "POST",
        path: "/api/v1/billing/invoice/list",
        body: { org_id: transport.orgId, list_query },
        scopes: billingReadScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total };
    }, sorted);
  }

  /**
   * One invoice in full: its amounts, taxes, lines, payment status and what
   * has been settled on it.
   *
   * @param id the invoice's id (InvoiceSummary.id); the PDF and web page
   *   methods take the same id
   * @throws NotFoundError when the organization has no invoice with this id,
   *   or it isn't issued yet
   */
  async get(id: string): Promise<InvoiceResponse> {
    const transport = this.#transport;
    return transport.request<InvoiceResponse>({
      method: "GET",
      path: `/api/v1/billing/invoice/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: billingReadScopes(transport.orgId),
    });
  }

  /**
   * The invoice as a web page (html), made when asked from the invoice as
   * issued.
   *
   * @param lang fr or en; any other value is refused before sending
   * @param billingIdentityId the id of one of the invoice's
   *   billing_identities, for its part alone; "" for the costs under no
   *   billing identity; left out, the whole invoice
   * @throws NotFoundError when the organization has no invoice with this id,
   *   it isn't issued yet, or it has no part under billingIdentityId
   */
  async getDocument(
    id: string,
    lang: Language,
    billingIdentityId?: string,
  ): Promise<DocumentResponse> {
    const transport = this.#transport;
    const path = `/api/v1/billing/invoice/${segment(id, "id")}/document`;
    checkBillingLanguage(lang, "lang");
    return transport.request<DocumentResponse>({
      method: "GET",
      path,
      query: {
        org_id: transport.orgId,
        lang,
        ...(billingIdentityId === undefined ? {} : { billing_identity_id: billingIdentityId }),
      },
      scopes: billingReadScopes(transport.orgId),
    });
  }

  /**
   * A link to the invoice's PDF. The link is short-lived: ask for a new one
   * each time.
   *
   * @param language fr or en; any other value is refused before sending
   * @throws NotFoundError when the organization has no invoice with this id,
   *   or it isn't issued yet
   * @throws UBIKError with statusCode 409 when the PDF in this language is
   *   still being made: try again in a few moments
   */
  async getPdfLink(id: string, language: Language): Promise<DocumentDownload> {
    const path = `/api/v1/billing/invoice/${segment(id, "id")}/pdf`;
    return this.#getLink(path, language);
  }

  /**
   * The invoice's PDF, from a new link. In Node, save it with
   * `pipeline(Readable.fromWeb(stream), createWriteStream(path))`.
   */
  async downloadPdf(id: string, language: Language): Promise<ReadableStream<Uint8Array>> {
    const link = await this.getPdfLink(id, language);
    return this.#transport.download(link.download_url);
  }

  /**
   * A link to the PDF of a credit note on an invoice. The link is
   * short-lived: ask for a new one each time. invoiceId and creditNoteId are
   * the invoice_id and credit_note_id of the credit note's entry in
   * ubik.billingAccount().listEntries().
   *
   * @param language fr or en; any other value is refused before sending
   * @throws NotFoundError when the credit note isn't the organization's, or
   *   isn't on that invoice
   * @throws UBIKError with statusCode 409 when the PDF in this language is
   *   still being made: try again in a few moments
   */
  async getCreditNotePdfLink(
    invoiceId: string,
    creditNoteId: string,
    language: Language,
  ): Promise<DocumentDownload> {
    const path = `/api/v1/billing/invoice/${segment(invoiceId, "invoiceId")}/credit-note/${segment(creditNoteId, "creditNoteId")}/pdf`;
    return this.#getLink(path, language);
  }

  /** The credit note's PDF, from a new link. */
  async downloadCreditNotePdf(
    invoiceId: string,
    creditNoteId: string,
    language: Language,
  ): Promise<ReadableStream<Uint8Array>> {
    const link = await this.getCreditNotePdfLink(invoiceId, creditNoteId, language);
    return this.#transport.download(link.download_url);
  }

  /**
   * What the current billing period costs so far, day by day, before taxes:
   * the days gone by, today and the days ahead forecast, the changes during
   * the period, and the fax pages so far. An organization not billed yet, or
   * no longer billed, gets an empty period.
   *
   * @param timezone the time zone the days are cut in, as a time zone
   *   database name such as America/Toronto
   * @throws UBIKError with statusCode 422 when the period can't be priced: the
   *   billing address or a phone number's 9-1-1 address is missing or outside
   *   Canada's provinces and territories
   */
  async getCurrentPeriod(timezone: string): Promise<CurrentPeriod> {
    const transport = this.#transport;
    if (typeof timezone !== "string" || timezone === "") {
      throw new Error("timezone is required");
    }
    return transport.request<CurrentPeriod>({
      method: "GET",
      path: "/api/v1/billing/current-period",
      query: { org_id: transport.orgId, timezone },
      scopes: billingReadScopes(transport.orgId),
    });
  }

  /**
   * When the organization's billing started, how long its billing periods
   * are, the current period, and when its next invoice is made. An
   * organization not billed yet gets zeros.
   */
  async getBillingSchedule(): Promise<BillingSchedule> {
    const transport = this.#transport;
    return transport.request<BillingSchedule>({
      method: "GET",
      path: "/api/v1/billing/schedule",
      query: { org_id: transport.orgId },
      scopes: billingReadScopes(transport.orgId),
    });
  }

  /**
   * The organization's cost over 12 billing periods, oldest first, by kind of
   * charge; request.offset goes back in time.
   */
  async getCostHistory(request: GetCostHistoryRequest = {}): Promise<CostHistoryResponse> {
    const transport = this.#transport;
    const query: Record<string, string> = { org_id: transport.orgId };
    if (request.offset !== undefined) {
      query.offset = String(request.offset);
    }
    return transport.request<CostHistoryResponse>({
      method: "GET",
      path: "/api/v1/billing/cost-history",
      query,
      scopes: billingReadScopes(transport.orgId),
    });
  }

  /**
   * The organization's rate for one charge, in its billing currency, taxes
   * not included: the rate is in the list of its kind (recurring, per_unit or
   * metered); the other two are empty.
   *
   * @param code the charge's code, in capitals: BASE_FEE, USER, PHONE_NUMBER,
   *   CALL_RECORDING, FAX; other codes can appear
   * @throws NotFoundError when no rate has this code
   */
  async getRate(code: string): Promise<Rate> {
    const transport = this.#transport;
    return transport.request<Rate>({
      method: "GET",
      path: `/api/v1/billing/rate/${segment(code, "code")}`,
      query: { org_id: transport.orgId },
      scopes: billingReadScopes(transport.orgId),
    });
  }

  async #getLink(path: string, language: Language): Promise<DocumentDownload> {
    const transport = this.#transport;
    checkBillingLanguage(language, "language");
    return checkDownloadLink(
      await transport.request<DocumentDownload>({
        method: "GET",
        path,
        query: { org_id: transport.orgId, language },
        scopes: billingReadScopes(transport.orgId),
      }),
    );
  }
}

/**
 * The invoice types, as Invoices.<type>: what the methods take and give, as
 * the API names them.
 */
export declare namespace Invoices {
  export type { GetCostHistoryRequest, ListInvoiceQuery };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/billing-invoices.yaml: its types,
// as Invoices.<type>. Do not edit: run `npm run generate`.
export declare namespace Invoices {
  export type Language = Types.Language;
  export type InvoiceStatus = Types.InvoiceStatus;
  export type InvoiceFieldName = Types.InvoiceFieldName;
  export type InvoiceSortFieldName = Types.InvoiceSortFieldName;
  export type InvoiceLineKind = Types.InvoiceLineKind;
  export type InvoiceTaxBasis = Types.InvoiceTaxBasis;
  export type PeriodDayKind = Types.PeriodDayKind;
  export type SubjectType = Types.SubjectType;
  export type Change = Types.Change;
  export type CostPeriodKind = Types.CostPeriodKind;
  export type Currency = Types.Currency;
  export type CustomerListInvoiceResponse = Types.CustomerListInvoiceResponse;
  export type InvoiceSummary = Types.InvoiceSummary;
  export type InvoiceResponse = Types.InvoiceResponse;
  export type InvoiceBillingIdentityResponse = Types.InvoiceBillingIdentityResponse;
  export type CustomerLineItemResponse = Types.CustomerLineItemResponse;
  export type CustomerTaxResponse = Types.CustomerTaxResponse;
  export type DocumentResponse = Types.DocumentResponse;
  export type DocumentDownload = Types.DocumentDownload;
  export type CurrentPeriod = Types.CurrentPeriod;
  export type PeriodDay = Types.PeriodDay;
  export type PeriodChange = Types.PeriodChange;
  export type PeriodFax = Types.PeriodFax;
  export type BillingSchedule = Types.BillingSchedule;
  export type CostHistoryResponse = Types.CostHistoryResponse;
  export type CostPeriod = Types.CostPeriod;
  export type Rate = Types.Rate;
  export type RecurringRate = Types.RecurringRate;
  export type PerUnitRate = Types.PerUnitRate;
  export type MeteredRate = Types.MeteredRate;
}
// generate-types:namespace:end
