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

import { listPages } from "../internal/pages.js";
import type { Transport } from "../internal/transport.js";
import type { Filter, Limit, PagePromise, Sort } from "../list.js";
import type { CDRDetail, CDRFieldName, CDRItem, Quality, QualityPage } from "./types.js";

/**
 * What ubik.cdrs().getQualityPage() takes. Every field is optional; a value
 * is sent as given, and the API refuses one out of bounds with a 400.
 */
export interface GetCDRQualityPageRequest {
  /** The page, from 0 to the leg's page_count - 1. Absent: 0. */
  page?: number;
  /** The size of a slice, in milliseconds, from 100 to 60000. Absent: 250. */
  bucket_milli?: number;
}

/** What ubik.cdrs().list() takes. Every field is optional. */
export interface ListCDRRequest {
  /**
   * Only the CDRs that touched a resource of this type, such as EXTENSION or
   * PHONE. Absent: every CDR of the organization in the time window.
   */
  resource_type?: string;
  /**
   * Filter, order and page. Without a lower bound on start_timestamp_milli,
   * the API gives the 31 days before the upper bound (or now); a window is at
   * most 93 days.
   */
  list_query?: ListCDRQuery;
}

/** The list_query of ubik.cdrs().list(). */
export interface ListCDRQuery {
  filter?: Filter<CDRFieldName>;
  /** CDRs are always sorted by the call's start time. Default: newest first. */
  sort?: Sort<"start_timestamp_milli">;
  /** Default: 100 per page (the most), page 1. */
  limit?: Limit;
}

interface ListCDRResponse {
  data: CDRItem[] | null;
  total: number;
}

/** The scopes every CDR call needs. */
export function cdrScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`, `cdr:${orgId}:r`];
}

/** A path segment, encoded. "." and ".." would change the path: refused. */
export function segment(value: string, name: string): string {
  if (typeof value !== "string" || value === "") {
    throw new Error(`${name} is required`);
  }
  if (value === "." || value === "..") {
    throw new Error(`${name} can't be "${value}"`);
  }
  return encodeURIComponent(value);
}

/**
 * The call history (CDRs) of the organization. Get it with ubik.cdrs(). The
 * API key needs the right "Call history: Read".
 */
export class Cdrs {
  readonly #transport: Transport;

  /** Internal: use ubik.cdrs(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * One CDR, with the call's steps, links and recordings.
   *
   * @throws NotFoundError when the CDR doesn't exist or isn't in the organization
   */
  async get(id: string): Promise<CDRDetail> {
    const transport = this.#transport;
    return transport.request<CDRDetail>({
      method: "GET",
      path: `/api/v1/cdr/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: cdrScopes(transport.orgId),
    });
  }

  /**
   * The audio quality of a CDR: a summary of each leg of the organization's
   * phones. state EXPIRED (older than 15 days) and NONE come back here, not as
   * errors. Each leg's page_count says how many pages getQualityPage has.
   *
   * @throws NotFoundError when the CDR doesn't exist or isn't in the organization
   * @throws UBIKError with statusCode 502 when the quality data can't be read: try again later
   */
  async getQuality(id: string): Promise<Quality> {
    const transport = this.#transport;
    return transport.request<Quality>({
      method: "GET",
      path: `/api/v1/cdr/${segment(id, "id")}/quality`,
      query: { org_id: transport.orgId },
      scopes: cdrScopes(transport.orgId),
    });
  }

  /**
   * One page of a leg's quality graph, cut into slices of bucket_milli.
   * legId is a QualityLeg.leg_id from getQuality.
   *
   * @throws NotFoundError when the CDR, the leg or the page doesn't exist, or
   *   the quality data has expired
   * @throws UBIKError with statusCode 502 when the quality data can't be read: try again later
   */
  async getQualityPage(
    id: string,
    legId: string,
    request: GetCDRQualityPageRequest = {},
  ): Promise<QualityPage> {
    const transport = this.#transport;
    const query: Record<string, string> = { org_id: transport.orgId };
    if (request.page !== undefined) {
      query.page = String(request.page);
    }
    if (request.bucket_milli !== undefined) {
      query.bucket_milli = String(request.bucket_milli);
    }
    return transport.request<QualityPage>({
      method: "GET",
      path: `/api/v1/cdr/${segment(id, "id")}/quality/${segment(legId, "legId")}`,
      query,
      scopes: cdrScopes(transport.orgId),
    });
  }

  /**
   * The organization's CDRs, newest first unless list_query.sort says
   * otherwise. Returns the first page; `for await` walks every page.
   */
  list(request: ListCDRRequest = {}): PagePromise<CDRItem> {
    const transport = this.#transport;
    const query: ListCDRQuery = {
      ...request.list_query,
      sort: request.list_query?.sort ?? {
        field_name: "start_timestamp_milli",
        is_ascending: false,
      },
    };
    return listPages<CDRItem>(async (list_query) => {
      const body: Record<string, unknown> = { org_id: transport.orgId, list_query };
      if (request.resource_type !== undefined) {
        body.resource_type = request.resource_type;
      }
      const answer = await transport.request<ListCDRResponse>({
        method: "POST",
        path: "/api/v1/cdr/list",
        body,
        scopes: cdrScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total };
    }, query);
  }
}
