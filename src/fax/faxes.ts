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

import { UBIKError } from "../errors.js";
import { listPages } from "../internal/pages.js";
import { segment } from "../internal/segment.js";
import type { Transport } from "../internal/transport.js";
import type { Filter, Limit, PagePromise, Sort } from "../list.js";
import type * as Types from "./types.js";
import type {
  FaxFieldName,
  FaxResponse,
  GetFaxDownloadResponse,
  ListFaxResponse,
} from "./types.js";

/**
 * What ubik.faxes().list() takes after the direction: the filters, the order
 * and the page. Every part is optional. Without a lower bound on
 * creation_timestamp_milli, the API gives the 31 days before the upper bound
 * (or now); a period is at most 93 days.
 */
interface ListFaxQuery {
  filter?: Filter<FaxFieldName>;
  /** Faxes are always sorted by when they were sent or received. Default: newest first. */
  sort?: Sort<"creation_timestamp_milli">;
  /** Default: 100 per page (the most), page 1. */
  limit?: Limit;
}

/** The faxes ubik.faxes().list() gives: SENT or RECEIVED. */
type ListFaxDirection = "SENT" | "RECEIVED";

/**
 * The scopes to read faxes. login names who sent each fax (sent_by_user);
 * every API key has it.
 */
function faxReadScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`, `fax:${orgId}:r`];
}

/**
 * The organization's faxes, sent and received. Get it with ubik.faxes(). The
 * API key needs the right "Fax: Read". An API key can't send a fax.
 */
export class Faxes {
  readonly #transport: Transport;

  /** Internal: use ubik.faxes(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * The organization's sent or received faxes, newest first unless
   * query.sort asks for oldest first. A received fax is listed once fully received.
   * Returns the first page; `for await` walks every page.
   *
   * @param direction SENT or RECEIVED; any other value is refused before
   *   sending (the promise rejects)
   */
  list(direction: ListFaxDirection, query: ListFaxQuery = {}): PagePromise<FaxResponse> {
    const transport = this.#transport;
    const sorted: ListFaxQuery = {
      ...query,
      sort: query.sort ?? { field_name: "creation_timestamp_milli", is_ascending: false },
    };
    return listPages<FaxResponse>(async (list_query) => {
      if (direction !== "SENT" && direction !== "RECEIVED") {
        throw new Error("direction must be SENT or RECEIVED");
      }
      const answer = await transport.request<ListFaxResponse>({
        method: "POST",
        path: "/api/v1/fax/list",
        body: { org_id: transport.orgId, direction, list_query },
        scopes: faxReadScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total };
    }, sorted);
  }

  /**
   * One fax.
   *
   * @throws NotFoundError when the fax isn't in the organization, or is a
   *   received fax not fully received yet
   */
  async get(id: string): Promise<FaxResponse> {
    const transport = this.#transport;
    return transport.request<FaxResponse>({
      method: "GET",
      path: `/api/v1/fax/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: faxReadScopes(transport.orgId),
    });
  }

  /**
   * A link to the fax's PDF, valid 5 minutes: ask for a new one each time.
   *
   * @throws NotFoundError when the fax isn't in the organization, or is a
   *   received fax not fully received yet
   * @throws UBIKError with statusCode 409 when the PDF of a sent fax was deleted
   */
  async getPdfLink(id: string): Promise<GetFaxDownloadResponse> {
    const transport = this.#transport;
    const link = await transport.request<GetFaxDownloadResponse>({
      method: "GET",
      path: `/api/v1/fax/${segment(id, "id")}/dl`,
      query: { org_id: transport.orgId },
      // The link names no one: no login scope.
      scopes: [`fax:${transport.orgId}:r`],
    });
    if (typeof link?.download_url !== "string" || link.download_url === "") {
      throw new UBIKError("The answer has no download_url", 200, "");
    }
    return link;
  }

  /**
   * The fax's PDF, from a new link. In Node, save it with
   * `pipeline(Readable.fromWeb(stream), createWriteStream(path))`.
   */
  async downloadPdf(id: string): Promise<ReadableStream<Uint8Array>> {
    const link = await this.getPdfLink(id);
    return this.#transport.download(link.download_url);
  }
}

/**
 * The fax types, as Faxes.<type>: what the methods take and give, as the API
 * names them.
 */
export declare namespace Faxes {
  export type { ListFaxDirection, ListFaxQuery };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/fax.yaml: its types,
// as Faxes.<type>. Do not edit: run `npm run generate`.
export declare namespace Faxes {
  export type FaxFieldName = Types.FaxFieldName;
  export type Direction = Types.Direction;
  export type Status = Types.Status;
  export type FailureReason = Types.FailureReason;
  export type ListFaxResponse = Types.ListFaxResponse;
  export type FaxResponse = Types.FaxResponse;
  export type SentByUser = Types.SentByUser;
  export type GetFaxDownloadResponse = Types.GetFaxDownloadResponse;
}
// generate-types:namespace:end
