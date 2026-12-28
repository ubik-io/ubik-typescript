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
import { segment } from "../internal/segment.js";
import type { Transport } from "../internal/transport.js";
import type { Filter, Limit, PagePromise, Sort } from "../list.js";
import type * as Types from "./types.js";
import type {
  CDRDetail,
  CDRFieldName,
  CDRItem,
  OutboundTotalsResourceType,
  OutboundTotalsResponse,
  Quality,
  QualityPage,
  TotalsOperation,
  TotalsResourceType,
  TotalsResponse,
  TotalsSortFieldName,
} from "./types.js";

/**
 * What ubik.cdrs().getQualityPage() takes. Every field is optional; a value
 * is sent as given, and the API refuses one out of bounds with a 400.
 */
interface GetCDRQualityPageRequest {
  /** The page, from 0 to the leg's page_count - 1. Absent: 0. */
  page?: number;
  /** The size of a slice, in milliseconds, from 100 to 60000. Absent: 250. */
  bucket_milli?: number;
}

/** What ubik.cdrs().list() takes. Every field is optional. */
interface ListCDRRequest {
  /**
   * Only the CDRs that touched a resource of this type, such as EXTENSION or
   * PHONE. Absent: every CDR of the organization in the time window.
   */
  resource_type?: string;
  /**
   * Filter, order and page. Without a lower bound on start_timestamp_milli,
   * the API gives the 31 days before the upper bound (or now); a window is at
   * most 93 days. A call_conversation_id filter (= only) gives the calls of
   * one conversation, with no window.
   */
  list_query?: ListCDRQuery;
}

/** The list_query of ubik.cdrs().list(). */
interface ListCDRQuery {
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

/**
 * The totals' list_query: the period and the resource of resource_type, in a
 * standard list query. Its sort and limit are accepted, checked as the call
 * list's, and change nothing: the totals are neither sorted nor paged.
 */
interface TotalsListQuery {
  /**
   * Each filter once.
   * - start_timestamp_milli >=: the period's start, in Unix milliseconds. Required.
   * - start_timestamp_milli <: the period's end, in Unix milliseconds, at most 366 days after its start. Required.
   * - resource_id =: the id of the resource of resource_type. Only with resource_type. An empty value is the same as no resource_id filter.
   */
  filter: { operation_list: TotalsOperation[] };
  /** Empty, or by start_timestamp_milli. It changes nothing. */
  sort?: Sort<TotalsSortFieldName>;
  /** Optional: nb_per_page from 1 to 100, page from 1. It changes nothing. */
  limit?: Limit;
}

/**
 * What ubik.cdrs().getTotals() takes: the file's TotalsRequest, without the
 * org_id the client sends.
 */
interface TotalsRequest {
  /**
   * Which calls. With a type, add a resource_id filter with its id.
   * - Absent: every incoming call of the organization.
   * - PHONE_NUMBER: the calls to one of your organization's phone numbers.
   * - EXTENSION: the calls that reached an extension.
   * - USER: the calls that reached a user's phones: one of them rang, or the
   *   call reached an extension whose phones include one of them, even if it
   *   didn't ring.
   */
  resource_type?: TotalsResourceType;
  /**
   * The period (start_timestamp_milli >= and <, both required, at most 366
   * days), and the resource of resource_type (resource_id =).
   */
  list_query: TotalsListQuery;
}

/**
 * What ubik.cdrs().getOutboundTotals() takes: the file's
 * OutboundTotalsRequest, without the org_id the client sends.
 */
interface OutboundTotalsRequest {
  /**
   * Which calls. With a type, add a resource_id filter with its id.
   * - Absent: every call of the organization to an outside number.
   * - USER: the calls a user placed.
   * - PHONE: the calls a phone placed.
   */
  resource_type?: OutboundTotalsResourceType;
  /**
   * The period (start_timestamp_milli >= and <, both required, at most 366
   * days), and the resource of resource_type (resource_id =).
   */
  list_query: TotalsListQuery;
}

/**
 * The scopes of every call history call (CDRs, quality, recordings, totals):
 * the login scope every API key has, and reading the call history.
 */
export function cdrScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`, `cdr:${orgId}:r`];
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

  /**
   * The totals of the organization's incoming calls from outside numbers, per
   * half-hour (UTC), over a period of at most 366 days: how many calls, how
   * each one ended, how long callers waited for a person to answer, the calls
   * put on hold, and whether the missed calls were called back. Internal calls
   * are not counted. Every call, or only those of one phone number, extension
   * or user (resource_type and a resource_id filter). Add the half-hours up in
   * your own time zone. The API key needs the right "Call history: Read"; the
   * call also asks login:{org_id}:rw, which every API key has.
   *
   * @throws UBIKError with statusCode 400 when the request is refused, e.g. a
   *   missing start_timestamp_milli >= or < filter, a period longer than 366
   *   days, or resource_type without a resource_id filter (or the reverse)
   */
  async getTotals(request: TotalsRequest): Promise<TotalsResponse> {
    const transport = this.#transport;
    const body: Record<string, unknown> = { org_id: transport.orgId };
    if (request.resource_type !== undefined) {
      body.resource_type = request.resource_type;
    }
    body.list_query = request.list_query;
    return transport.request<TotalsResponse>({
      method: "POST",
      path: "/api/v1/cdr/totals",
      body,
      scopes: cdrScopes(transport.orgId),
    });
  }

  /**
   * The totals of the organization's calls to outside numbers, per half-hour
   * (UTC), over a period of at most 366 days: how many calls, how many were
   * answered, and how long the answered calls lasted; the same calls are also
   * added up per user and per phone that placed them. Calls to numbers of
   * other organizations on UBIK are counted; internal and emergency calls are
   * not. Every call, or only those one user or one phone placed (resource_type
   * and a resource_id filter). Add the half-hours up in your own time zone.
   * Each user and phone row's resource is looked up and described as it is
   * now. The API key needs the right "Call history: Read"; the call also asks
   * login:{org_id}:rw, which every API key has.
   *
   * @throws UBIKError with statusCode 400 when the request is refused, e.g. a
   *   missing start_timestamp_milli >= or < filter, a period longer than 366
   *   days, or resource_type without a resource_id filter (or the reverse)
   */
  async getOutboundTotals(request: OutboundTotalsRequest): Promise<OutboundTotalsResponse> {
    const transport = this.#transport;
    const body: Record<string, unknown> = { org_id: transport.orgId };
    if (request.resource_type !== undefined) {
      body.resource_type = request.resource_type;
    }
    body.list_query = request.list_query;
    return transport.request<OutboundTotalsResponse>({
      method: "POST",
      path: "/api/v1/cdr/outbound/totals",
      body,
      scopes: cdrScopes(transport.orgId),
    });
  }
}

/**
 * The call history types, as Cdrs.<type>: what the CDR and recording methods
 * take and give, as the API names them.
 */
export declare namespace Cdrs {
  export type {
    GetCDRQualityPageRequest,
    ListCDRQuery,
    ListCDRRequest,
    OutboundTotalsRequest,
    TotalsListQuery,
    TotalsRequest,
  };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/call-history.yaml: its types,
// as Cdrs.<type>. Do not edit: run `npm run generate`.
export declare namespace Cdrs {
  export type CDRFieldName = Types.CDRFieldName;
  export type MeCDRFieldName = Types.MeCDRFieldName;
  export type TotalsResourceType = Types.TotalsResourceType;
  export type OutboundTotalsResourceType = Types.OutboundTotalsResourceType;
  export type TotalsSortFieldName = Types.TotalsSortFieldName;
  export type TotalsFieldName = Types.TotalsFieldName;
  export type TotalsOperator = Types.TotalsOperator;
  export type OutboundResourceType = Types.OutboundResourceType;
  export type ChangeNoticeResourceType = Types.ChangeNoticeResourceType;
  export type Action = Types.Action;
  export type MissedCallUpdateState = Types.MissedCallUpdateState;
  export type Direction = Types.Direction;
  export type AnsweredBy = Types.AnsweredBy;
  export type HangupBy = Types.HangupBy;
  export type MissedCallState = Types.MissedCallState;
  export type LinkKind = Types.LinkKind;
  export type LinkRelation = Types.LinkRelation;
  export type ResourceType = Types.ResourceType;
  export type RecordingState = Types.RecordingState;
  export type Side = Types.Side;
  export type QualityState = Types.QualityState;
  export type QualityLegSide = Types.QualityLegSide;
  export type TotalsOperation = Types.TotalsOperation;
  export type TotalsResponse = Types.TotalsResponse;
  export type TotalRow = Types.TotalRow;
  export type OutboundTotalsResponse = Types.OutboundTotalsResponse;
  export type OutboundTotalRow = Types.OutboundTotalRow;
  export type OutboundResourceRow = Types.OutboundResourceRow;
  export type OutboundResourceRef = Types.OutboundResourceRef;
  export type ChangeNotice = Types.ChangeNotice;
  export type MissedCallUpdate = Types.MissedCallUpdate;
  export type CDRItem = Types.CDRItem;
  export type CDRDetail = Types.CDRDetail;
  export type MeCDRDetail = Types.MeCDRDetail;
  export type Disposition = Types.Disposition;
  export type TimelineEntry = Types.TimelineEntry;
  export type TimelineResource = Types.TimelineResource;
  export type LinkItem = Types.LinkItem;
  export type ResourceRef = Types.ResourceRef;
  export type ExtensionView = Types.ExtensionView;
  export type PhoneView = Types.PhoneView;
  export type UserView = Types.UserView;
  export type IVRView = Types.IVRView;
  export type PhoneNumberView = Types.PhoneNumberView;
  export type QualityInfo = Types.QualityInfo;
  export type RecordingItem = Types.RecordingItem;
  export type RecordingPhone = Types.RecordingPhone;
  export type RecordingChannel = Types.RecordingChannel;
  export type SessionCallerID = Types.SessionCallerID;
  export type CallerID = Types.CallerID;
  export type RecordingChannelPhone = Types.RecordingChannelPhone;
  export type RecordingChannelUser = Types.RecordingChannelUser;
  export type RecordingDownload = Types.RecordingDownload;
  export type Quality = Types.Quality;
  export type QualityLeg = Types.QualityLeg;
  export type LegTarget = Types.LegTarget;
  export type QualityPage = Types.QualityPage;
  export type QualityBucket = Types.QualityBucket;
  export type Recording = Types.Recording;
  export type PhoneSnapshot = Types.PhoneSnapshot;
  export type PhoneNumberSnapshot = Types.PhoneNumberSnapshot;
  export type ExtensionSnapshot = Types.ExtensionSnapshot;
  export type IVRSnapshot = Types.IVRSnapshot;
  export type SnapshotAddress = Types.SnapshotAddress;
  export type SnapshotCallerID = Types.SnapshotCallerID;
  export type SnapshotTimeRange = Types.SnapshotTimeRange;
  export type SnapshotBusinessHours = Types.SnapshotBusinessHours;
  export type SnapshotHolidayPeriod = Types.SnapshotHolidayPeriod;
  export type SnapshotPhoneNumberRoute = Types.SnapshotPhoneNumberRoute;
  export type SnapshotTransfer = Types.SnapshotTransfer;
  export type SnapshotExtensionCalls = Types.SnapshotExtensionCalls;
  export type SnapshotIVROption = Types.SnapshotIVROption;
}
// generate-types:namespace:end
