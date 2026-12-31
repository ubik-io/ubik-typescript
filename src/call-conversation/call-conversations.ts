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

import { segment } from "../internal/segment.js";
import { subscribe } from "../internal/subscription.js";
import type { Transport } from "../internal/transport.js";
import type { SubscribeOptions, Subscription } from "../subscription.js";
import type * as Types from "./types.js";
import type { CallConversation, ChangeNotice, Message, MessageList } from "./types.js";

/** What ubik.callConversations().addMessage() takes. */
interface AddMessageRequest {
  message_type: "MARKDOWN";
  /** The text, in Markdown; not empty. */
  payload: { markdown: string };
  /** The emails of the people the message names, 50 at most. */
  mention_user_id_list?: string[];
  /** The id of the message this one answers. */
  reply_to_message_id?: string;
}

/**
 * One page of messages, as the API gives it. Used with `for await`, it gives
 * every message, newest first, requesting each further page as the loop
 * reaches it.
 */
interface MessageListPromise extends Promise<MessageList>, AsyncIterable<Message> {}

/**
 * The scopes of the routes that read. An API key opens a conversation only
 * with the call history right. A person opens the ones they were on, that
 * called their phone, they were invited to or have the voicemail of without
 * it, and asking a scope they don't have refuses the whole token: the app adds
 * it when they have it.
 */
function readScopes(transport: Transport): string[] {
  const login = `login:${transport.orgId}:rw`;
  return transport.usesApiKey ? [login, `cdr:${transport.orgId}:r`] : [login];
}

/** The scopes of the routes that write: the token must also be a person's own. */
function writeScopes(transport: Transport): string[] {
  return [`login:${transport.orgId}:rw`];
}

/**
 * The conversations of the organization's calls: each call's steps,
 * voicemail and recordings as they happen, and the messages people write
 * about it. Get it with ubik.callConversations(). An id is the conversation
 * id of a voicemail (conversation_id) or of a call of the call history
 * (call_conversation_id).
 *
 * Reading (get, listMessages, subscribe): an API key needs the right "Call
 * history: Read". With your own authClient, they ask for login:{org_id}:rw
 * only, which opens the conversations of the calls the signed-in person was
 * on, was invited to or has the voicemail of, and of the calls that called
 * their phone (when it was offline, once the call is in their call
 * history); any other is a NotFoundError. When the person has the call
 * history right, have your authClient add cdr:{org_id}:r to the scopes it
 * asks for: every conversation then opens. Don't add it for a person without
 * the right: the token is refused.
 *
 * Writing (addMessage, markRead, react, addInvitation) takes the token of a
 * person signed in to a UBIK app. For now, only UBIK's apps can get one;
 * your apps will be able to soon. An API key or a client is refused
 * (PermissionDeniedError, 403), and so is an agent impersonating someone.
 */
export class CallConversations {
  readonly #transport: Transport;

  /** Internal: use ubik.callConversations(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * A conversation and the people invited to it. Before the call's first
   * step is stored, call_id is empty, creation_timestamp_milli is 0 and
   * invitation_list is empty: ask again.
   *
   * @throws NotFoundError when it doesn't exist, or you can't open it
   * @throws PermissionDeniedError when the token isn't from a member of the
   *   organization, or is a client's without the call history right
   */
  async get(id: string): Promise<CallConversation> {
    return this.#transport.request<CallConversation>({
      method: "GET",
      path: route(id),
      query: { org_id: this.#transport.orgId },
      scopes: readScopes(this.#transport),
    });
  }

  /**
   * The messages, newest first, up to 50 per page, and how far each reader
   * has read. Returns one page; `for await` walks every message from there.
   * The order is the change's: a call's step can arrive late and take its
   * place among older messages. Show one message per payload.message_key.
   *
   * @param cursor the next_cursor of the previous page. Default, or empty: the
   *   first page. An empty next_cursor means no page follows: stop there.
   * @throws NotFoundError when the conversation doesn't exist, or you can't
   *   open it
   * @throws PermissionDeniedError when the token isn't from a member of the
   *   organization, or is a client's without the call history right
   */
  listMessages(id: string, cursor = ""): MessageListPromise {
    const load = async (from: string): Promise<MessageList> =>
      this.#transport.request<MessageList>({
        method: "GET",
        path: `${route(id)}/messages/list`,
        query: { org_id: this.#transport.orgId, ...(from === "" ? {} : { cursor: from }) },
        scopes: readScopes(this.#transport),
      });
    const first = load(cursor);
    return Object.assign(first, {
      async *[Symbol.asyncIterator](): AsyncIterator<Message> {
        let page = await first;
        yield* page.messages;
        while (page.next_cursor !== "") {
          page = await load(page.next_cursor);
          yield* page.messages;
        }
      },
    });
  }

  /**
   * Writes a message. Everyone following the conversation is told.
   *
   * @returns the message, as added
   * @throws NotFoundError when the conversation doesn't exist, you can't open
   *   it, or the call's first step isn't stored yet
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async addMessage(id: string, message: AddMessageRequest): Promise<Message> {
    return this.#write<Message>(`${route(id)}/message`, message);
  }

  /**
   * Marks the messages read, up to this one.
   *
   * @param sequenceId the sequence_id of the last message read
   * @throws NotFoundError when the conversation doesn't exist, or you can't
   *   open it
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async markRead(id: string, sequenceId: number): Promise<void> {
    await this.#write(`${route(id)}/read`, { sequence_id: sequenceId });
  }

  /**
   * Adds your reaction to a message, or removes it if you already gave it.
   * Everyone following the conversation is told.
   *
   * @param emoji one emoji
   * @throws NotFoundError when the conversation doesn't exist, you can't open
   *   it, or the call's first step isn't stored yet
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async react(id: string, messageId: string, emoji: string): Promise<void> {
    await this.#write(`${route(id)}/reaction`, { message_id: messageId, emoji });
  }

  /**
   * Invites a user of the organization: they can then open the conversation.
   * Inviting someone already invited changes nothing.
   *
   * @param userId the id of the user, such as a phone's user_id
   *   (ubik.phones()); not their email
   * @returns the conversation, with its invitations
   * @throws NotFoundError when the conversation doesn't exist, you can't open
   *   it, or the call's first step isn't stored yet
   * @throws UBIKError with statusCode 400 when userId isn't a user of the
   *   organization
   * @throws PermissionDeniedError when the token isn't a person's own, or the
   *   signed-in person isn't a user of the organization
   */
  async addInvitation(id: string, userId: string): Promise<CallConversation> {
    return this.#write<CallConversation>(`${route(id)}/invitation`, { user_id: userId });
  }

  /**
   * Follows a conversation: onUpdate gets a notice each time a message is
   * added, or a reaction added or removed. A notice holds the conversation's id, never the
   * message: list the messages again. It can open before the call's first
   * step is stored. The subscription reconnects on its own (onReconnect:
   * notices sent while it was down are lost, list the messages again) until
   * you close it.
   *
   * @returns once the websocket is open
   * @throws NotFoundError when the conversation doesn't exist, or you can't
   *   open it
   * @throws PermissionDeniedError when the token isn't from a member of the
   *   organization, or is a client's without the call history right
   */
  async subscribe(id: string, options: SubscribeOptions<ChangeNotice>): Promise<Subscription> {
    return subscribe<ChangeNotice>(
      this.#transport,
      {
        path: `${route(id)}/subscribe`,
        query: { org_id: this.#transport.orgId },
        scopes: readScopes(this.#transport),
      },
      options,
    );
  }

  /** The routes that write take org_id in the query, not in the body. */
  #write<T>(path: string, body: unknown): Promise<T> {
    return this.#transport.request<T>({
      method: "POST",
      path,
      query: { org_id: this.#transport.orgId },
      body,
      scopes: writeScopes(this.#transport),
    });
  }
}

function route(id: string): string {
  return `/api/v1/call-conversation/${segment(id, "id")}`;
}

/**
 * The call conversation types, as CallConversations.<type>: what the methods
 * take and give, as the API names them. The _timestamp_nano fields are too
 * large for a JavaScript number to hold exactly: good for a time, not for
 * telling two messages apart (use id or sequence_id).
 */
export declare namespace CallConversations {
  export type { AddMessageRequest, MessageListPromise };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/call-conversations.yaml: its types,
// as CallConversations.<type>. Do not edit: run `npm run generate`.
export declare namespace CallConversations {
  export type ResourceType = Types.ResourceType;
  export type ChangeNoticeResourceType = Types.ChangeNoticeResourceType;
  export type Action = Types.Action;
  export type CallConversation = Types.CallConversation;
  export type Invitation = Types.Invitation;
  export type User = Types.User;
  export type Author = Types.Author;
  export type MessageList = Types.MessageList;
  export type ReadStatus = Types.ReadStatus;
  export type Message = Types.Message;
  export type Reaction = Types.Reaction;
  export type MessageReply = Types.MessageReply;
  export type ResourceRef = Types.ResourceRef;
  export type UserView = Types.UserView;
  export type ChangeNotice = Types.ChangeNotice;
}
// generate-types:namespace:end
