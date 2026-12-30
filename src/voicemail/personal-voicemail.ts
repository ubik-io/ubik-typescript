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
import { FILE_TIMEOUT_MS, type Transport } from "../internal/transport.js";
import type { Limit, Page, Sort } from "../list.js";
import type { SubscribeOptions, Subscription } from "../subscription.js";
import type * as Types from "./types.js";
import type {
  ChangeNotice,
  DstExtension,
  GetMeMessageResponse,
  GetMeMessageWithTranscriptionResponse,
  ListMeVoicemailResponse,
  MailboxSeq,
  MeDescriptorUpdate,
  MeOperation,
  VoicemailSortFieldName,
} from "./types.js";

/**
 * What ubik.personalVoicemail().list() takes: the filters, the order and the
 * page. Every part is optional: every message of your mailboxes, newest
 * first, 100 per page (the most), page 1.
 */
interface ListPersonalVoicemailQuery {
  /**
   * Each field at most once, all must match.
   * - is_archived =: "true" or "false".
   * - dst_extension_id =: one or more of your mailboxes; any of them matches.
   * - creation_timestamp_milli <, <=, > or >=: one whole number, in Unix milliseconds.
   */
  filter?: { operation_list: MeOperation[] };
  /** Empty (newest first, whatever is_ascending says), or by creation_timestamp_milli. */
  sort?: Sort<VoicemailSortFieldName>;
  /** Default: 100 per page (the most), page 1. */
  limit?: Limit;
}

/** One page of your messages, with your mailboxes. */
interface PersonalVoicemailPage extends Page<GetMeMessageResponse> {
  /**
   * All your mailboxes, sorted by number, whatever the filter and the page.
   * Empty when you have none.
   */
  readonly dst_extension_list: DstExtension[];
  /**
   * The change number of each of your mailboxes, in the order of
   * dst_extension_list, whatever the filter and the page. The same mailboxes
   * with the same numbers mean the same messages: pages that give different
   * ones are not pages of the same list.
   */
  readonly seq_list: MailboxSeq[];
  /** The next page, from a new request; null when this is the last one. */
  getNextPage(): Promise<PersonalVoicemailPage | null>;
}

/**
 * The first page of your messages. Used with `for await`, it gives every
 * message, requesting each further page as the loop reaches it: a message
 * added or archived during the loop can shift the pages.
 */
interface PersonalVoicemailPagePromise
  extends Promise<PersonalVoicemailPage>,
    AsyncIterable<GetMeMessageResponse> {}

/** Your mailboxes and the change number of each, as a page of list() gives them. */
interface SeqList {
  /** Your mailboxes, sorted by number. Empty when you have none. */
  dst_extension_list: DstExtension[];
  /** The change number of each, in the same order. */
  seq_list: MailboxSeq[];
}

/** What subscribe() takes. */
interface VoicemailSubscribeOptions extends SubscribeOptions<ChangeNotice> {
  /**
   * Your mailboxes and their change numbers, once per websocket: after
   * subscribe(), after a reconnection, and when a websocket is replaced
   * (about every 10 minutes). It lets an app that keeps a copy of the
   * messages read them only when they changed:
   * - the dst_extension_list and the seq_list you hold: nothing changed, keep
   *   your copy;
   * - another one of either: read the list again, and keep both only if every
   *   page gave the same ones.
   * A notice has no number: after one, read what it names, and the list again
   * when you want its new numbers. Notices can come before onSeq.
   * The callbacks aren't awaited: do these reads one at a time, in the order
   * the calls come, so a late answer never replaces a newer one.
   * When the numbers can't be read, onSeq isn't called: read the list if it
   * hasn't come a few seconds after subscribe() or onReconnect. (When a
   * websocket is replaced, it can come before onReconnect.)
   */
  onSeq?: (list: SeqList) => void | Promise<void>;
}

/** The SEQ message's data to onSeq. */
function seqMessage(
  options: VoicemailSubscribeOptions | undefined,
): Record<string, (data: unknown) => unknown> {
  return {
    SEQ: (data) => {
      const list = data as SeqList | null;
      return Array.isArray(list?.dst_extension_list) && Array.isArray(list.seq_list)
        ? options?.onSeq?.(list)
        : undefined;
    },
  };
}

/**
 * The scopes of the voicemail routes: the file's security for them. The
 * token must also be a person's own (x-person-token-only).
 */
function voicemailScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`];
}

/**
 * The messages of your mailboxes: the extensions whose voicemail notifies one
 * of your phones. Owning an extension, or having a phone that it rings, does
 * not give access to its voicemail. Get it with ubik.personalVoicemail().
 *
 * They take the signed-in person's token, which UBIK's apps give through
 * their authClient, asked with the scope login:{org_id}:rw. Accepted: the
 * token of a person signed in to a UBIK app. For now, only UBIK's apps can
 * get one; your apps will be able to soon. Refused (PermissionDeniedError,
 * 403): an API key or a client, which belongs to the organization, not to a
 * person; an agent impersonating someone is refused too.
 */
export class PersonalVoicemail {
  readonly #transport: Transport;

  /** Internal: use ubik.personalVoicemail(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * The messages of your mailboxes, newest first unless query.sort says
   * otherwise. Returns the first page; `for await` walks every page. A
   * message stays listed after its audio is deleted (voicemail_state
   * EXPIRED). With an is_archived = "false" filter alone, total is your
   * number of new messages. Every page has your mailboxes too
   * (dst_extension_list) and their change numbers (seq_list), even when no
   * message matches.
   *
   * @throws PermissionDeniedError when the token isn't a person's own, or a
   *   dst_extension_id isn't one of your mailboxes
   * @throws NotFoundError when the token's person isn't a user of the
   *   organization
   */
  list(query: ListPersonalVoicemailQuery = {}): PersonalVoicemailPagePromise {
    const transport = this.#transport;
    return listPages<GetMeMessageResponse, PersonalVoicemailPage>(async (list_query) => {
      const answer = await transport.request<ListMeVoicemailResponse>({
        method: "POST",
        path: "/api/v1/voicemail/me/list",
        body: { org_id: transport.orgId, list_query },
        scopes: voicemailScopes(transport.orgId),
      });
      return {
        data: answer.data,
        total: answer.total,
        dst_extension_list: answer.dst_extension_list,
        seq_list: answer.seq_list,
      };
    }, query);
  }

  /**
   * One message, with its transcription.
   *
   * @throws NotFoundError when it isn't in one of your mailboxes, or the
   *   token's person isn't a user of the organization
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async get(id: string): Promise<GetMeMessageWithTranscriptionResponse> {
    const transport = this.#transport;
    return transport.request<GetMeMessageWithTranscriptionResponse>({
      method: "GET",
      path: `/api/v1/voicemail/me/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: voicemailScopes(transport.orgId),
    });
  }

  /**
   * Archives or unarchives a message, for everyone with the mailbox.
   *
   * @returns the message, as updated
   * @throws NotFoundError when it isn't in one of your mailboxes, or the
   *   token's person isn't a user of the organization
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async update(id: string, update: MeDescriptorUpdate): Promise<GetMeMessageResponse> {
    const transport = this.#transport;
    return transport.request<GetMeMessageResponse>({
      method: "PATCH",
      path: `/api/v1/voicemail/me/${segment(id, "id")}`,
      body: { org_id: transport.orgId, update },
      scopes: voicemailScopes(transport.orgId),
    });
  }

  /**
   * A message's audio, an MP3. In Node, save it with
   * `pipeline(Readable.fromWeb(stream), createWriteStream(path))`. If the
   * connection drops while you read it, the stream fails with the
   * connection's error, not a UBIKError.
   *
   * @throws UBIKError with statusCode 409 when the audio was deleted at the
   *   end of its retention (voicemail_state EXPIRED): don't retry
   * @throws NotFoundError when it isn't in one of your mailboxes, or the
   *   token's person isn't a user of the organization
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async downloadAudio(id: string): Promise<ReadableStream<Uint8Array>> {
    const transport = this.#transport;
    return transport.requestFile({
      method: "GET",
      path: `/api/v1/voicemail/me/${segment(id, "id")}/audio`,
      query: { org_id: transport.orgId },
      headers: { Accept: "audio/mpeg" },
      scopes: voicemailScopes(transport.orgId),
      timeoutMs: FILE_TIMEOUT_MS,
    });
  }

  /**
   * Follows your mailboxes: onUpdate gets a notice each time a message is
   * added (ADD) or archived, unarchived or its audio deleted (UPDATE), and
   * each time your mailboxes change. Check the notice's resource_type first:
   * for VOICEMAIL_MESSAGE, read the message again with get(), the notice holds
   * its id only; for DST_EXTENSION_LIST (its id is empty), read the first page
   * and the count of new messages again, they can change with your mailboxes.
   * The subscription reconnects on its own (onReconnect: notices sent while it
   * was down are lost, read both again too, or only when they changed with
   * onSeq) until you close it.
   *
   * @returns once the websocket is open
   * @throws PermissionDeniedError when the token isn't a person's own
   * @throws NotFoundError when the token's person isn't a user of the
   *   organization
   */
  async subscribe(options: VoicemailSubscribeOptions): Promise<Subscription> {
    const transport = this.#transport;
    return subscribe<ChangeNotice>(
      transport,
      {
        path: "/api/v1/voicemail/me/subscribe",
        query: { org_id: transport.orgId },
        scopes: voicemailScopes(transport.orgId),
        onMessage: seqMessage(options),
      },
      options,
    );
  }
}

/**
 * The voicemail types, as PersonalVoicemail.<type>: what the methods take and
 * give, as the API names them.
 */
export declare namespace PersonalVoicemail {
  export type {
    ListPersonalVoicemailQuery,
    PersonalVoicemailPage,
    PersonalVoicemailPagePromise,
    SeqList,
    VoicemailSubscribeOptions,
  };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/voicemail.yaml: its types,
// as PersonalVoicemail.<type>. Do not edit: run `npm run generate`.
export declare namespace PersonalVoicemail {
  export type VoicemailFieldName = Types.VoicemailFieldName;
  export type VoicemailOperator = Types.VoicemailOperator;
  export type VoicemailSortFieldName = Types.VoicemailSortFieldName;
  export type MailboxSeqResourceType = Types.MailboxSeqResourceType;
  export type VoicemailState = Types.VoicemailState;
  export type ChangeNoticeResourceType = Types.ChangeNoticeResourceType;
  export type Action = Types.Action;
  export type CallerID = Types.CallerID;
  export type MeOperation = Types.MeOperation;
  export type ListMeVoicemailResponse = Types.ListMeVoicemailResponse;
  export type MailboxSeq = Types.MailboxSeq;
  export type GetMeMessageResponse = Types.GetMeMessageResponse;
  export type GetMeMessageWithTranscriptionResponse = Types.GetMeMessageWithTranscriptionResponse;
  export type DstExtension = Types.DstExtension;
  export type Transcription = Types.Transcription;
  export type MeDescriptorUpdate = Types.MeDescriptorUpdate;
  export type ChangeNotice = Types.ChangeNotice;
}
// generate-types:namespace:end
