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
  DocumentDownload,
  Language,
  ListedReceipt,
  ListPaymentMethodResponse,
  ListReceiptResponse,
  Operator,
  PaymentMethodFieldName,
  PaymentMethodResponse,
  PaymentState,
  ReceiptFieldName,
} from "./types.js";

/**
 * What ubik.payments().listReceipts() takes after the language: the filters,
 * the order and the page. Every part is optional.
 */
interface ListReceiptQuery {
  /** Only the receipts of these payments (entry_id) or card charges (charge_id). */
  filter?: {
    operation_list: {
      field_name: ReceiptFieldName;
      /** = only: a receipt matches one of the values. */
      operator: Operator;
      /** The ids, 1 to 100. */
      values: string[];
    }[];
  };
  /** Default: an empty field_name, by when the receipt was made, oldest first. */
  sort?: Sort<ReceiptFieldName>;
  /** Default: 100 per page (the most), page 1. */
  limit?: Limit;
}

/**
 * What ubik.payments().listPaymentMethods() takes: the filters, the order and
 * the page. Every part is optional.
 */
interface ListPaymentMethodQuery {
  /** Times in milliseconds since 1970-01-01 UTC, as strings. */
  filter?: Filter<PaymentMethodFieldName>;
  /** Default: newest first. */
  sort?: Sort<PaymentMethodFieldName>;
  /** Default: 100 per page (the most), page 1. */
  limit?: Limit;
}

/**
 * Your organization's payments: whether its card payments need attention,
 * the receipts of its payments, and its payment methods. Get it with
 * ubik.payments(). The API key needs the right "Billing: Read".
 */
export class Payments {
  readonly #transport: Transport;

  /** Internal: use ubik.payments(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Whether the organization's card payments need attention: its latest card
   * charge when it was declined (declined_charge), and a card charge the bank
   * is still processing (processing_charge). Each is null when there is none.
   */
  async getPaymentState(): Promise<PaymentState> {
    const transport = this.#transport;
    return transport.request<PaymentState>({
      method: "GET",
      path: "/api/v1/billing/payment/state",
      query: { org_id: transport.orgId },
      scopes: billingReadScopes(transport.orgId),
    });
  }

  /**
   * The receipts of the organization's payments (card payments, bank
   * transfers and cheques), each with whether its PDF in this language is
   * ready (status). Returns the first page; `for await` walks every page.
   *
   * @param language fr or en; any other value is refused before sending
   *   (the promise rejects)
   */
  listReceipts(language: Language, query: ListReceiptQuery = {}): PagePromise<ListedReceipt> {
    const transport = this.#transport;
    return listPages<ListedReceipt>(async (list_query) => {
      checkBillingLanguage(language, "language");
      const answer = await transport.request<ListReceiptResponse>({
        method: "POST",
        path: "/api/v1/billing/payment/receipt/list",
        body: { org_id: transport.orgId, language, list_query },
        scopes: billingReadScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total };
    }, query);
  }

  /**
   * A link to the PDF of a payment's receipt; a cancelled receipt's PDF is its
   * cancelled version. The link is short-lived: ask for a new one each time.
   *
   * @param id the payment's id (ListedReceipt.entry_id)
   * @param language fr or en; any other value is refused before sending
   * @throws NotFoundError when the organization has no receipt for this payment
   * @throws UBIKError with statusCode 409 when the PDF in this language is
   *   still being made (status PROCESSING): try again in a few moments
   */
  async getReceiptPdfLink(id: string, language: Language): Promise<DocumentDownload> {
    const transport = this.#transport;
    const path = `/api/v1/billing/payment/receipt/${segment(id, "id")}/pdf`;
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

  /**
   * The receipt's PDF, from a new link. In Node, save it with
   * `pipeline(Readable.fromWeb(stream), createWriteStream(path))`.
   */
  async downloadReceiptPdf(id: string, language: Language): Promise<ReadableStream<Uint8Array>> {
    const link = await this.getReceiptPdfLink(id, language);
    return this.#transport.download(link.download_url);
  }

  /**
   * The organization's payment methods, newest first unless query.sort says
   * otherwise. A card gives its brand, last 4 digits and expiry date, never
   * its number. Returns the first page; `for await` walks every page.
   */
  listPaymentMethods(query: ListPaymentMethodQuery = {}): PagePromise<PaymentMethodResponse> {
    const transport = this.#transport;
    const sorted: ListPaymentMethodQuery = {
      ...query,
      sort: query.sort ?? { field_name: "creation_timestamp_milli", is_ascending: false },
    };
    return listPages<PaymentMethodResponse>(async (list_query) => {
      const answer = await transport.request<ListPaymentMethodResponse>({
        method: "POST",
        path: "/api/v1/billing/payment-method/list",
        body: { org_id: transport.orgId, list_query },
        scopes: billingReadScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total };
    }, sorted);
  }

  /**
   * One payment method.
   *
   * @throws NotFoundError when the organization has no payment method with this id
   */
  async getPaymentMethod(id: string): Promise<PaymentMethodResponse> {
    const transport = this.#transport;
    return transport.request<PaymentMethodResponse>({
      method: "GET",
      path: `/api/v1/billing/payment-method/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: billingReadScopes(transport.orgId),
    });
  }
}

/**
 * The payment types, as Payments.<type>: what the methods take and give, as
 * the API names them.
 */
export declare namespace Payments {
  export type { ListPaymentMethodQuery, ListReceiptQuery };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/billing-payments.yaml: its types,
// as Payments.<type>. Do not edit: run `npm run generate`.
export declare namespace Payments {
  export type TriggerKind = Types.TriggerKind;
  export type Language = Types.Language;
  export type ReceiptStatus = Types.ReceiptStatus;
  export type Operator = Types.Operator;
  export type PaymentMethodFieldName = Types.PaymentMethodFieldName;
  export type PaymentMethodType = Types.PaymentMethodType;
  export type ReceiptFieldName = Types.ReceiptFieldName;
  export type Currency = Types.Currency;
  export type CardBrand = Types.CardBrand;
  export type CardLast4 = Types.CardLast4;
  export type PaymentState = Types.PaymentState;
  export type DeclinedCharge = Types.DeclinedCharge;
  export type ProcessingCharge = Types.ProcessingCharge;
  export type ListPaymentMethodResponse = Types.ListPaymentMethodResponse;
  export type PaymentMethodResponse = Types.PaymentMethodResponse;
  export type CreditCardInfo = Types.CreditCardInfo;
  export type DocumentDownload = Types.DocumentDownload;
  export type ListReceiptResponse = Types.ListReceiptResponse;
  export type ListedReceipt = Types.ListedReceipt;
}
// generate-types:namespace:end
