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
import type { Contacts } from "./contacts.js";
import { personalScopes } from "./personal-contacts.js";
import type {
  AddContactViewRequest,
  ContactView,
  ContactViewUpdate,
  ListContactViewResponse,
} from "./types.js";

/**
 * Your contact views: ordered lists of extensions (EXTENSION), organization
 * contacts (CONTACT) and personal contacts (PERSONAL_CONTACT). Get it with
 * ubik.contactViews(). Follow them with ubik.personalContacts().subscribe().
 *
 * You have one favorite view, whose id is "favorite". It is always there:
 * get("favorite") returns it, and list() lists it like the others, empty
 * until members are saved in it.
 * Only its member_list changes, with update("favorite", ...). Its description
 * is empty (your app names it) and its creation_timestamp_milli is 0. It can't
 * be added, renamed or removed, and no other view can be a favorite.
 *
 * They take the signed-in person's token, which UBIK's apps give through
 * their authClient, asked with no scope. Accepted: the token of a person
 * signed in to a UBIK app. For now, only UBIK's apps can get one; your apps
 * will be able to soon. Refused (PermissionDeniedError, 403): an API key or a
 * client, which belongs to the organization, not to a person; an agent
 * impersonating someone is refused too.
 *
 * You see, and may save, your personal contacts and the members of every
 * organization your token is a member of (login:{org_id}:rw). So the
 * authClient adds login:{org_id}:rw for each organization the app shows, and
 * no other: without it, that organization's members aren't shown, and
 * saving member_list removes the members you see and don't send back.
 * Members of organizations your token can't see are kept in the
 * view, after the ones you see, and count toward its 100 members, but are
 * not in member_list. A member that no longer exists has extension and
 * contact both null, and leaves the view soon.
 */
export class ContactViews {
  readonly #transport: Transport;

  /** Internal: use ubik.contactViews(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Your contact views, by creation time from the oldest unless query.sort
   * says otherwise. Returns the first page; `for await` walks every page.
   * Each page has the list's change number (seq): the same number means the
   * same views with the same members, for a token of the same organizations;
   * a member's own name or numbers may have changed.
   *
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  list(query: Contacts.ListContactViewQuery = {}): Contacts.PagePromiseWithSeq<ContactView> {
    const transport = this.#transport;
    return listPages<ContactView, Contacts.PageWithSeq<ContactView>>(async (list_query) => {
      const answer = await transport.request<ListContactViewResponse>({
        method: "POST",
        path: "/api/v1/contact/me/view/list",
        body: { list_query },
        scopes: personalScopes(),
      });
      return { data: answer.data, total: answer.total, seq: answer.seq };
    }, query);
  }

  /**
   * One of your contact views, each member you see with its details.
   *
   * @throws NotFoundError when it isn't one of yours
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async get(id: string): Promise<ContactView> {
    return this.#transport.request<ContactView>({
      method: "GET",
      path: `/api/v1/contact/me/view/${segment(id, "id")}`,
      scopes: personalScopes(),
    });
  }

  /**
   * Adds a contact view. Each member must exist, in an organization your
   * token is a member of (none for a PERSONAL_CONTACT): at most 100, each
   * once. The favorite view is never added: it is always there, and favorite:
   * true is refused.
   *
   * @returns the view, each member with its details
   * @throws UBIKError 400 when a member is refused, or favorite is true
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async add(request: AddContactViewRequest): Promise<ContactView> {
    return this.#transport.request<ContactView>({
      method: "POST",
      path: "/api/v1/contact/me/view",
      body: request,
      scopes: personalScopes(),
    });
  }

  /**
   * Changes some of a view's fields: a field left out stays as it is. A new
   * member_list replaces the members you see, each sent once: read the view
   * just before, so a change made on another device is less likely to be lost; the members of
   * organizations your token can't see are kept, after them (not in
   * member_list). A new member must exist; a stored member sent again that no
   * longer exists is dropped. An update that changes nothing returns the view
   * and sends no notice. In your favorite view (id "favorite"), only
   * member_list changes.
   *
   * @returns the view, as updated
   * @throws UBIKError 400 when a member is refused, favorite isn't the value
   * the view has, or the favorite view gets a description
   * @throws NotFoundError when it isn't one of yours
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async update(id: string, update: ContactViewUpdate): Promise<ContactView> {
    return this.#transport.request<ContactView>({
      method: "PATCH",
      path: `/api/v1/contact/me/view/${segment(id, "id")}`,
      body: { update },
      scopes: personalScopes(),
    });
  }

  /**
   * Removes a contact view. It can't be undone. Your favorite view can't be
   * removed; to remove the members you see, update it with an empty
   * member_list.
   *
   * @throws UBIKError 400 when it is your favorite view
   * @throws NotFoundError when it isn't one of yours
   * @throws PermissionDeniedError when the token isn't a person's own
   */
  async remove(id: string): Promise<void> {
    await this.#transport.request<null>({
      method: "DELETE",
      path: `/api/v1/contact/me/view/${segment(id, "id")}`,
      scopes: personalScopes(),
    });
  }
}
