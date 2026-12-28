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
import { subscribe } from "../internal/subscription.js";
import type { Transport } from "../internal/transport.js";
import type { Filter, Limit, PagePromise, Sort } from "../list.js";
import type { SubscribeOptions, Subscription } from "../subscription.js";
import type {
  ChangeNotice,
  MeCDRDetail,
  MeCDRFieldName,
  MissedCallUpdate,
  Recording,
} from "./types.js";

/** What ubik.personalCdrs().list() takes. */
interface ListPersonalCDRRequest {
  /**
   * Which of your CDRs: those that touched a resource of this type, such as
   * EXTENSION or PHONE. USER, with no resource_id filter: all of them.
   * Required, except with a call_conversation_id filter: leave it out to also
   * get the calls of a conversation you are invited to.
   */
  resource_type?: string;
  /**
   * Filter, order and page. Without a lower bound on start_timestamp_milli,
   * the API gives the 31 days before the upper bound (or now); a period is at
   * most 93 days. A call_conversation_id filter (= only) gives the calls of
   * one conversation, with no default period and no limit to it; without a
   * resource_type, those of a conversation you are invited to too. missed_call_state takes = only;
   * it and resource_id need a resource_type.
   */
  list_query?: ListPersonalCDRQuery;
}

/** The list_query of ubik.personalCdrs().list(). */
interface ListPersonalCDRQuery {
  filter?: Filter<MeCDRFieldName>;
  /** CDRs are always sorted by the call's start time. Default: newest first. */
  sort?: Sort<"start_timestamp_milli">;
  /** Default: 100 per page (the most), page 1. */
  limit?: Limit;
}

/** What ubik.personalCdrs().updateAll() takes. */
interface UpdatePersonalCDRsRequest {
  /**
   * Only the calls whose created_timestamp_milli is this one or earlier, in
   * Unix milliseconds. Send the highest created_timestamp_milli among the
   * calls you show: a call that arrives in the meantime stays to open. Above
   * 0: with no call to show, there is nothing to send.
   */
  to_created_timestamp_milli: number;
  /** What to change. */
  update: MissedCallUpdate;
}

interface ListPersonalCDRResponse {
  data: MeCDRDetail[] | null;
  total: number;
}

/**
 * The scopes of the personal CDR routes: the file's security for them. The
 * token must also be a person's own (x-person-token-only).
 */
function personalCdrScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`];
}

/**
 * The CDRs of your own calls: those you made, those sent to one of your
 * phones and, when one of these was the consultation before a transfer, the
 * call that was transferred. Get it with ubik.personalCdrs(). Their types are
 * Cdrs.<type>.
 *
 * They take the signed-in person's token, which UBIK's apps give through
 * their authClient, asked with the scope login:{org_id}:rw. Accepted: the
 * token of a person signed in to a UBIK app. For now, only UBIK's apps can
 * get one; your apps will be able to soon. Refused (PermissionDeniedError,
 * 403): an API key or a client, which belongs to the organization, not to a
 * person. An agent impersonating someone can't open missed calls.
 */
export class PersonalCdrs {
  readonly #transport: Transport;

  /** Internal: use ubik.personalCdrs(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Your CDRs, newest first unless list_query.sort says otherwise, each the
   * same as get() gives. Without argument: every one of the last 31 days.
   * Returns the first page; `for await` walks every page. With resource_type
   * USER and a missed_call_state = "NEW" filter, total is your number of
   * missed calls left to open in the period (the last 31 days by default).
   *
   * @throws UBIKError with statusCode 400 when the request is refused, e.g.
   *   neither a resource_type nor a call_conversation_id filter
   * @throws PermissionDeniedError when the token isn't a person's own
   * @throws NotFoundError when the token's person isn't a user of the
   *   organization
   */
  list(request: ListPersonalCDRRequest = { resource_type: "USER" }): PagePromise<MeCDRDetail> {
    const transport = this.#transport;
    const query: ListPersonalCDRQuery = {
      ...request.list_query,
      sort: request.list_query?.sort ?? {
        field_name: "start_timestamp_milli",
        is_ascending: false,
      },
    };
    return listPages<MeCDRDetail>(async (list_query) => {
      const body: Record<string, unknown> = { org_id: transport.orgId, list_query };
      if (request.resource_type !== undefined) {
        body.resource_type = request.resource_type;
      }
      const answer = await transport.request<ListPersonalCDRResponse>({
        method: "POST",
        path: "/api/v1/cdr/me/list",
        body,
        scopes: personalCdrScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total };
    }, query);
  }

  /**
   * One of your CDRs, or one of a conversation you are invited to, with the
   * call's steps and the recordings you can listen to.
   *
   * @throws NotFoundError when it isn't one of these, or the token's person
   *   isn't a user of the organization
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async get(id: string): Promise<MeCDRDetail> {
    const transport = this.#transport;
    return transport.request<MeCDRDetail>({
      method: "GET",
      path: `/api/v1/cdr/me/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: personalCdrScopes(transport.orgId),
    });
  }

  /**
   * One recording you can listen to, with its current state. When it is
   * PROCESSED, download_url is a link to its mixdown file (MP3), valid 5
   * minutes: call again for a new one. recordingSessionId is a
   * RecordingItem.recording_session_id from get() or list().
   *
   * @throws NotFoundError when the CDR or the recording isn't one you can
   *   listen to, or the token's person isn't a user of the organization
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async getRecording(cdrId: string, recordingSessionId: string): Promise<Recording> {
    const transport = this.#transport;
    return transport.request<Recording>({
      method: "GET",
      path: `/api/v1/cdr/me/${segment(cdrId, "cdrId")}/recording/${segment(recordingSessionId, "recordingSessionId")}`,
      query: { org_id: transport.orgId },
      scopes: personalCdrScopes(transport.orgId),
    });
  }

  /**
   * Marks a call you missed as opened, for you only: a colleague who missed
   * it too still has it to open. It cannot be undone. A call already opened,
   * or that isn't a missed call for you, doesn't change.
   *
   * @returns the CDR, as updated
   * @throws NotFoundError when it is neither one of your CDRs nor one of a
   *   conversation you are invited to, or the token's person isn't a user of
   *   the organization
   * @throws PermissionDeniedError when the token isn't a person's own, or is
   *   an impersonating agent's
   */
  async update(id: string, update: MissedCallUpdate): Promise<MeCDRDetail> {
    const transport = this.#transport;
    return transport.request<MeCDRDetail>({
      method: "PATCH",
      path: `/api/v1/cdr/me/${segment(id, "id")}`,
      body: { org_id: transport.orgId, update },
      scopes: personalCdrScopes(transport.orgId),
    });
  }

  /**
   * Marks every call you missed as opened, those older than the period you
   * list included, for you only. It cannot be undone. If it fails, some may
   * already be opened: call it again.
   *
   * @throws UBIKError with statusCode 400 when to_created_timestamp_milli is
   *   0 or less
   * @throws PermissionDeniedError when the token isn't a person's own, or is
   *   an impersonating agent's
   * @throws NotFoundError when the token's person isn't a user of the
   *   organization
   */
  async updateAll(request: UpdatePersonalCDRsRequest): Promise<void> {
    const transport = this.#transport;
    await transport.request<null>({
      method: "PATCH",
      path: "/api/v1/cdr/me",
      body: {
        org_id: transport.orgId,
        to_created_timestamp_milli: request.to_created_timestamp_milli,
        update: request.update,
      },
      scopes: personalCdrScopes(transport.orgId),
    });
  }

  /**
   * Follows your calls: onUpdate gets a notice when one has ended and its CDR
   * is ready (ADD), and when that CDR changes (UPDATE: its recordings are
   * ready, failed or deleted, a transfer connected the call to another one,
   * or you opened it as a missed call). A notice holds the id, never the CDR:
   * read it again with get(). An empty id says several of your CDRs changed
   * at once: read your list again. A call you are only invited to, through
   * its conversation, sends no notice. The subscription reconnects on its own
   * (onReconnect: notices sent while it was down are lost, read your list
   * again) until you close it.
   *
   * @returns once the websocket is open
   * @throws PermissionDeniedError when the token isn't a person's own
   * @throws NotFoundError when the token's person isn't a user of the
   *   organization
   */
  async subscribe(options: SubscribeOptions<ChangeNotice>): Promise<Subscription> {
    const transport = this.#transport;
    return subscribe<ChangeNotice>(
      transport,
      {
        path: "/api/v1/cdr/me/subscribe",
        query: { org_id: transport.orgId },
        scopes: personalCdrScopes(transport.orgId),
      },
      options,
    );
  }
}

/**
 * What the methods take, as PersonalCdrs.<type>. What they give is typed with
 * the call history's types, Cdrs.<type>.
 */
export declare namespace PersonalCdrs {
  export type { ListPersonalCDRQuery, ListPersonalCDRRequest, UpdatePersonalCDRsRequest };
}
