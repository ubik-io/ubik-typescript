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
import type { Subscription } from "../subscription.js";
import {
  type Contacts,
  checkQ,
  contactReadScopes,
  type ListAnswerWithSeq,
  seqMessage,
} from "./contacts.js";
import type {
  AddPersonalContactRequest,
  ChangeNotice,
  ContactUpdate,
  PersonalContact,
  SearchPersonalContactResponse,
} from "./types.js";

/**
 * The scopes of the personal contacts and contact views routes: the file's
 * security for them (ubikToken: [], no x-api-key-scopes), so none. They take
 * the token of a person signed in to a UBIK app, whatever its scopes:
 * getAccessToken() gets an empty list (a new one each call: an AuthClient
 * may keep or change it).
 */
export function personalScopes(): string[] {
  return [];
}

/**
 * Your personal contacts: only you see them, in every organization you
 * belong to. Get it with ubik.personalContacts().
 *
 * They take the signed-in person's token, which UBIK's apps give through
 * their authClient, asked with no scope (the contact views need more: see
 * AuthClient.getAccessToken). Accepted: the token of a person
 * signed in to a UBIK app. For now, only UBIK's apps can get one; your apps
 * will be able to soon. Refused (PermissionDeniedError, 403): an API key or a
 * client, which belongs to the organization, not to a person; an agent
 * impersonating someone is refused too.
 */
export class PersonalContacts {
  readonly #transport: Transport;

  /** Internal: use ubik.personalContacts(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Searches your personal contacts by name, company or phone number, as
   * typed in a search box: the first matches, and how many match in all. To
   * go through every one, use list().
   *
   * @param q the text to search for; spaces at both ends and control
   *   characters are ignored
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async search(q: string): Promise<SearchPersonalContactResponse> {
    checkQ(q);
    return this.#transport.request<SearchPersonalContactResponse>({
      method: "GET",
      path: "/api/v1/contact/me/search",
      query: { q },
      scopes: personalScopes(),
    });
  }

  /**
   * Your personal contacts, by creation time from the oldest unless
   * query.sort says otherwise. Returns the first page; `for await` walks
   * every page. Each page has the list's change number (seq).
   *
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  list(
    query: Contacts.ListPersonalContactQuery = {},
  ): Contacts.PagePromiseWithSeq<PersonalContact> {
    const transport = this.#transport;
    return listPages<PersonalContact, Contacts.PageWithSeq<PersonalContact>>(async (list_query) => {
      const answer = await transport.request<ListAnswerWithSeq<PersonalContact>>({
        method: "POST",
        path: "/api/v1/contact/me/list",
        body: { list_query },
        scopes: personalScopes(),
      });
      return { data: answer.data, total: answer.total, seq: answer.seq };
    }, query);
  }

  /**
   * One of your personal contacts.
   *
   * @throws NotFoundError when it isn't one of yours
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async get(id: string): Promise<PersonalContact> {
    return this.#transport.request<PersonalContact>({
      method: "GET",
      path: `/api/v1/contact/me/${segment(id, "id")}`,
      scopes: personalScopes(),
    });
  }

  /**
   * Adds a personal contact.
   *
   * @returns the contact, as added
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async add(request: AddPersonalContactRequest): Promise<PersonalContact> {
    return this.#transport.request<PersonalContact>({
      method: "POST",
      path: "/api/v1/contact/me",
      body: request,
      scopes: personalScopes(),
    });
  }

  /**
   * Changes some of a personal contact's fields: a field left out stays as
   * it is. A new phone_number_list replaces every number. An update that
   * changes nothing returns the contact and sends no notice.
   *
   * @returns the contact, as updated
   * @throws NotFoundError when it isn't one of yours
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async update(id: string, update: ContactUpdate): Promise<PersonalContact> {
    return this.#transport.request<PersonalContact>({
      method: "PATCH",
      path: `/api/v1/contact/me/${segment(id, "id")}`,
      body: { update },
      scopes: personalScopes(),
    });
  }

  /**
   * Removes a personal contact. It can't be undone. It leaves every contact
   * view that held it.
   *
   * @throws NotFoundError when it isn't one of yours
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async remove(id: string): Promise<void> {
    await this.#transport.request<null>({
      method: "DELETE",
      path: `/api/v1/contact/me/${segment(id, "id")}`,
      scopes: personalScopes(),
    });
  }

  /**
   * Follows your personal contacts and your contact views: onUpdate gets a
   * notice each time one is added, changed or removed (resource_type
   * PERSONAL_CONTACT or CONTACT_VIEW; org_id is empty). A notice holds the
   * id, never the item: read it again with get() or
   * ubik.contactViews().get(), where a NotFoundError means it was removed.
   * With organizationContacts, the same websocket also follows the
   * organization's contacts (resource_type CONTACT, its org_id; read them with
   * ubik.contacts().get()).
   * The subscription reconnects on its own until you close it; notices sent
   * while it was down are lost: read your lists again in onReconnect, or only
   * those that changed with onSeq.
   *
   * @returns once the websocket is open
   * @throws PermissionDeniedError when the token isn't a person's own, or,
   *   with organizationContacts, isn't a member's of the organization
   */
  async subscribe(options: Contacts.PersonalContactSubscribeOptions): Promise<Subscription> {
    const transport = this.#transport;
    const organizationContacts = options?.organizationContacts === true;
    return subscribe<ChangeNotice>(
      transport,
      {
        path: "/api/v1/contact/me/subscribe",
        query: organizationContacts ? { org_id: transport.orgId } : {},
        scopes: organizationContacts ? contactReadScopes(transport.orgId) : personalScopes(),
        onMessage: seqMessage(options),
      },
      options,
    );
  }
}
