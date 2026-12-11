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
  CustomerAccountResponse,
  CustomerListEntriesResponse,
  DocumentDownload,
  EntryFieldName,
  EntryResponse,
  Language,
} from "./types.js";

/** What ubik.billingAccount().get() takes. Every field is optional. */
interface GetAccountRequest {
  /**
   * The moment to show the account at, in milliseconds since 1970-01-01 UTC:
   * only the entries recorded up to it count. Absent or 0: now. Sent as
   * given; the API refuses a negative or fractional value with a 400.
   */
  as_of_timestamp_milli?: number;
}

/**
 * What ubik.billingAccount().listEntries() takes after the language: the
 * filters, the order and the page. Every part is optional.
 */
interface ListEntriesQuery {
  /**
   * occurred_timestamp_milli, created_timestamp_milli and amount_cents take
   * whole numbers, as strings. To see the account as it stood at a moment,
   * filter on created_timestamp_milli <= that moment.
   */
  filter?: Filter<EntryFieldName>;
  /** Default: the latest first (occurred_timestamp_milli, descending). */
  sort?: Sort<EntryFieldName>;
  /** Default: 100 per page (the most), page 1. */
  limit?: Limit;
}

/**
 * Your organization's billing account: its balance, its entries (invoices,
 * payments, credits, credit notes, cancellations) and the proofs of its bank
 * transfers and cheques. Get it with ubik.billingAccount(). The API key needs
 * the right "Billing: Read".
 */
export class BillingAccount {
  readonly #transport: Transport;

  /** Internal: use ubik.billingAccount(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * The account's balance and the overdue part of it, now or at
   * request.as_of_timestamp_milli, and the account of UBIK's former platform
   * that moved to your organization, if any. A positive balance is owed by
   * your organization; a negative one is its credit.
   */
  async get(request: GetAccountRequest = {}): Promise<CustomerAccountResponse> {
    const transport = this.#transport;
    const query: Record<string, string> = { org_id: transport.orgId };
    if (request.as_of_timestamp_milli !== undefined) {
      query.as_of_timestamp_milli = String(request.as_of_timestamp_milli);
    }
    return transport.request<CustomerAccountResponse>({
      method: "GET",
      path: "/api/v1/billing/account",
      query,
      scopes: billingReadScopes(transport.orgId),
    });
  }

  /**
   * The account's entries, each with the balance after it, the latest first
   * unless query.sort says otherwise. Payments come with their receipt and,
   * for a bank transfer or a cheque, their proof. Returns the first page;
   * `for await` walks every page.
   *
   * @param language fr or en; any other value is refused before sending
   *   (the promise rejects)
   */
  listEntries(language: Language, query: ListEntriesQuery = {}): PagePromise<EntryResponse> {
    const transport = this.#transport;
    const sorted: ListEntriesQuery = {
      ...query,
      sort: query.sort ?? { field_name: "", is_ascending: false },
    };
    return listPages<EntryResponse>(async (list_query) => {
      checkBillingLanguage(language, "language");
      const answer = await transport.request<CustomerListEntriesResponse>({
        method: "POST",
        path: "/api/v1/billing/account/entry/list",
        body: { org_id: transport.orgId, language, list_query },
        scopes: billingReadScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total };
    }, sorted);
  }

  /**
   * A link to the proof of a bank transfer or a cheque: the payment notice
   * (PDF), or else the cheque's photo (JPEG). The link is short-lived: ask for
   * a new one each time.
   *
   * @param id the payment's entry id (EntryResponse.id), not the proof's id
   * @throws NotFoundError when the entry isn't one of the organization's, isn't
   *   a bank transfer or a cheque, or has no proof (none received, or cancelled)
   * @throws UBIKError with statusCode 409 when the proof isn't ready yet: try
   *   again later
   */
  async getPaymentProofLink(id: string): Promise<DocumentDownload> {
    const transport = this.#transport;
    return checkDownloadLink(
      await transport.request<DocumentDownload>({
        method: "GET",
        path: `/api/v1/billing/account/payment/${segment(id, "id")}/proof`,
        query: { org_id: transport.orgId },
        scopes: billingReadScopes(transport.orgId),
      }),
    );
  }

  /**
   * The payment's proof (PDF or JPEG), from a new link. In Node, save it with
   * `pipeline(Readable.fromWeb(stream), createWriteStream(path))`.
   */
  async downloadPaymentProof(id: string): Promise<ReadableStream<Uint8Array>> {
    const link = await this.getPaymentProofLink(id);
    return this.#transport.download(link.download_url);
  }
}

/**
 * The billing account types, as BillingAccount.<type>: what the methods take
 * and give, as the API names them.
 */
export declare namespace BillingAccount {
  export type { GetAccountRequest, ListEntriesQuery };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/billing-account.yaml: its types,
// as BillingAccount.<type>. Do not edit: run `npm run generate`.
export declare namespace BillingAccount {
  export type CustomerKind = Types.CustomerKind;
  export type InvoiceKind = Types.InvoiceKind;
  export type CustomerLineType = Types.CustomerLineType;
  export type Language = Types.Language;
  export type ReceiptStatus = Types.ReceiptStatus;
  export type ProofKind = Types.ProofKind;
  export type ProofStatus = Types.ProofStatus;
  export type EntryFieldName = Types.EntryFieldName;
  export type CustomerAccountResponse = Types.CustomerAccountResponse;
  export type CustomerLegacyAccountMigration = Types.CustomerLegacyAccountMigration;
  export type CustomerListEntriesResponse = Types.CustomerListEntriesResponse;
  export type EntryResponse = Types.EntryResponse;
  export type PaymentReceipt = Types.PaymentReceipt;
  export type PaymentProof = Types.PaymentProof;
  export type PaymentCancellation = Types.PaymentCancellation;
  export type CancelledEntry = Types.CancelledEntry;
  export type DocumentDownload = Types.DocumentDownload;
}
// generate-types:namespace:end
