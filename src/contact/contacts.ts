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

import { normalizeText } from "../internal/normalize-text.js";
import { listPages } from "../internal/pages.js";
import { segment } from "../internal/segment.js";
import { subscribe } from "../internal/subscription.js";
import type { Transport } from "../internal/transport.js";
import type { ListQuery, Page } from "../list.js";
import type { SubscribeOptions, Subscription } from "../subscription.js";
import type * as Types from "./types.js";
import type {
  ChangeNotice,
  ChangeNoticeResourceType,
  Contact,
  ContactFieldName,
  ContactUpdate,
  ContactViewFieldName,
  PhoneNumberList,
  SearchContactResponse,
  SearchPersonalContactResponse,
} from "./types.js";

/** What ubik.contacts().add() takes. */
interface AddContactRequest {
  /** The person's full name, 1 to 320 characters. */
  fullname: string;
  /** The person's company, at most 320 characters. Left out, empty. */
  company_name?: string;
  /** 1 to 10 numbers in E.164 format (+15145550123), each once. */
  phone_number_list: PhoneNumberList;
}

/**
 * What ubik.contacts().list() takes: the filters, the order and the page.
 * Every part is optional: every contact, by creation time from the oldest,
 * 100 per page (the most), page 1.
 */
type ListContactQuery = ListQuery<ContactFieldName>;

/**
 * What ubik.personalContacts().list() takes: the filters, the order and the
 * page. Every part is optional: every personal contact, by creation time from
 * the oldest, 100 per page (the most), page 1.
 */
type ListPersonalContactQuery = ListQuery<ContactFieldName>;

/**
 * What ubik.contactViews().list() takes: the filters, the order and the page.
 * Every part is optional: every contact view, by creation time from the
 * oldest, 100 per page (the most), page 1. A favorite filter takes "true" or
 * "false".
 */
type ListContactViewQuery = ListQuery<ContactViewFieldName>;

/** One page of a contact list, with the list's change number. */
interface PageWithSeq<T> extends Page<T> {
  /**
   * The list's change number: one more each time one of its items is added,
   * changed or removed. The same number means the same items. It counts the
   * whole list, whatever the filter or the page: pages that give different
   * numbers are not pages of the same list.
   */
  readonly seq: number;
  /** The next page, from a new request; null when this is the last one. */
  getNextPage(): Promise<PageWithSeq<T> | null>;
}

/**
 * The first page of a contact list. Used with `for await`, it gives every
 * item, requesting each further page as the loop reaches it: an item added or
 * removed during the loop can shift the pages.
 */
interface PagePromiseWithSeq<T> extends Promise<PageWithSeq<T>>, AsyncIterable<T> {}

/** The change number of one list. */
interface ListSeq {
  /** CONTACT, the organization's contacts; PERSONAL_CONTACT, yours; CONTACT_VIEW, your views. */
  resource_type: ChangeNoticeResourceType;
  /** The contacts' organization; empty for your personal contacts and views. */
  org_id: string;
  /** Its change number, the seq its list() gives. */
  seq: number;
}

/** What the contacts' subscribe calls take. */
interface ContactSubscribeOptions extends SubscribeOptions<ChangeNotice> {
  /**
   * The change number of each list followed, once per websocket: after
   * subscribe(), after a reconnection, and when a websocket is replaced
   * (about every 10 minutes). It lets an app that keeps a copy of a list
   * read it only when it changed:
   * - the number you hold: nothing changed, keep your copy (a view's number
   *   doesn't cover its members' own names and numbers);
   * - another number: read the list again, and keep the number only if every
   *   page gave the same seq.
   * A notice's seq becomes your number only when it is yours plus one and
   * you have read again what changed; otherwise keep yours, and the next
   * onSeq tells you to read the list. Notices can come before onSeq, and out
   * of order.
   * The callbacks aren't awaited: do these reads one at a time, in the order
   * the calls come, so a late answer never replaces a newer one.
   * When the numbers can't be read, onSeq isn't called: read your lists if it
   * hasn't come a few seconds after subscribe() or onReconnect. (When a
   * websocket is replaced, it can come before onReconnect.)
   */
  onSeq?: (seqList: ListSeq[]) => void | Promise<void>;
}

/** A contact list route's answer, turned into a page. */
export interface ListAnswerWithSeq<T> {
  data: T[];
  total: number;
  seq: number;
}

/** What ubik.contacts().search() answers. */
type ListContactResponse = SearchContactResponse;

/** What ubik.personalContacts().search() answers. */
type ListPersonalContactResponse = SearchPersonalContactResponse;

/** What ubik.personalContacts().subscribe() takes. */
interface PersonalContactSubscribeOptions extends ContactSubscribeOptions {
  /**
   * true: the organization's contacts too, on the same websocket (notices
   * with resource_type CONTACT and the org_id), instead of a second one with
   * ubik.contacts().subscribe(). The token must hold login:{org_id}:rw.
   */
  organizationContacts?: boolean;
}

/** The SEQ message's data to onSeq. */
export function seqMessage(
  options: ContactSubscribeOptions | undefined,
): Record<string, (data: unknown) => unknown> {
  return {
    SEQ: (data) => {
      const seqList = (data as { seq_list?: ListSeq[] } | null)?.seq_list;
      return Array.isArray(seqList) ? options?.onSeq?.(seqList) : undefined;
    },
  };
}

/** The scopes to read the organization's contacts, or follow them. */
export function contactReadScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`];
}

/** The scopes to add, update or remove an organization contact. */
function contactWriteScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`, `contact:${orgId}:rw`];
}

/**
 * The organization's contacts, which every member sees. Get it with
 * ubik.contacts(). Reading and following need no right: every API key can.
 * Adding, updating and removing need the right "Organization contacts: Read /
 * Write". A person's own contacts are ubik.personalContacts().
 */
export class Contacts {
  readonly #transport: Transport;

  /** Internal: use ubik.contacts(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Searches the contacts by name, company or phone number, as typed in a
   * search box: the first matches, and how many match in all. To go through
   * every contact, use list().
   *
   * @param q the text to search for; spaces at both ends and control
   *   characters are ignored
   */
  async search(q: string): Promise<SearchContactResponse> {
    checkQ(q);
    const transport = this.#transport;
    return transport.request<SearchContactResponse>({
      method: "GET",
      path: "/api/v1/contact/search",
      query: { org_id: transport.orgId, q },
      scopes: contactReadScopes(transport.orgId),
    });
  }

  /**
   * The organization's contacts, by creation time from the oldest unless
   * query.sort says otherwise. Returns the first page; `for await` walks
   * every page. Each page has the list's change number (seq).
   */
  list(query: ListContactQuery = {}): PagePromiseWithSeq<Contact> {
    const transport = this.#transport;
    return listPages<Contact, PageWithSeq<Contact>>(async (list_query) => {
      const answer = await transport.request<ListAnswerWithSeq<Contact>>({
        method: "POST",
        path: "/api/v1/contact/list",
        body: { org_id: transport.orgId, list_query },
        scopes: contactReadScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total, seq: answer.seq };
    }, query);
  }

  /**
   * One contact.
   *
   * @throws NotFoundError when the contact doesn't exist in the organization
   */
  async get(id: string): Promise<Contact> {
    const transport = this.#transport;
    return transport.request<Contact>({
      method: "GET",
      path: `/api/v1/contact/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: contactReadScopes(transport.orgId),
    });
  }

  /**
   * Adds a contact every member of the organization sees.
   *
   * @returns the contact, as added
   */
  async add(request: AddContactRequest): Promise<Contact> {
    const transport = this.#transport;
    return transport.request<Contact>({
      method: "POST",
      path: "/api/v1/contact",
      body: { ...request, org_id: transport.orgId },
      scopes: contactWriteScopes(transport.orgId),
    });
  }

  /**
   * Changes some of a contact's fields: a field left out stays as it is. A
   * new phone_number_list replaces every number. An update that changes
   * nothing returns the contact and sends no notice.
   *
   * @returns the contact, as updated
   * @throws NotFoundError when the contact doesn't exist in the organization
   */
  async update(id: string, update: ContactUpdate): Promise<Contact> {
    const transport = this.#transport;
    return transport.request<Contact>({
      method: "PATCH",
      path: `/api/v1/contact/${segment(id, "id")}`,
      body: { org_id: transport.orgId, update },
      scopes: contactWriteScopes(transport.orgId),
    });
  }

  /**
   * Removes a contact. It can't be undone. It leaves every contact view that
   * held it.
   *
   * @throws NotFoundError when the contact doesn't exist in the organization
   */
  async remove(id: string): Promise<void> {
    const transport = this.#transport;
    await transport.request<null>({
      method: "DELETE",
      path: `/api/v1/contact/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: contactWriteScopes(transport.orgId),
    });
  }

  /**
   * Follows the organization's contacts: onUpdate gets a notice each time
   * one is added, changed or removed. A notice holds the contact's id, never
   * the contact: read it again with get(), where a NotFoundError means it was
   * removed. The subscription reconnects on its own until you close it;
   * notices sent while it was down are lost: read the list again in
   * onReconnect, or only when it changed with onSeq. A signed-in person's
   * app follows them on the websocket of their own contacts instead:
   * ubik.personalContacts().subscribe() with organizationContacts.
   *
   * @returns once the websocket is open
   * @throws PermissionDeniedError when the token isn't a member of the
   *   organization
   */
  async subscribe(options: ContactSubscribeOptions): Promise<Subscription> {
    const transport = this.#transport;
    return subscribe<ChangeNotice>(
      transport,
      {
        path: "/api/v1/contact/list/subscribe",
        query: { org_id: transport.orgId },
        scopes: contactReadScopes(transport.orgId),
        onMessage: seqMessage(options),
      },
      options,
    );
  }
}

/** Refuses an empty search text before any call, as the API would (400). */
export function checkQ(q: string): void {
  if (typeof q !== "string" || normalizeText(q) === "") {
    throw new Error("q is required");
  }
}

/**
 * The contact types, as Contacts.<type>: what the methods of ubik.contacts(),
 * ubik.personalContacts() and ubik.contactViews() take and give, as the API
 * names them.
 */
export declare namespace Contacts {
  export type {
    AddContactRequest,
    ContactSubscribeOptions,
    ListContactQuery,
    ListContactResponse,
    ListContactViewQuery,
    ListPersonalContactQuery,
    ListPersonalContactResponse,
    ListSeq,
    PagePromiseWithSeq,
    PageWithSeq,
    PersonalContactSubscribeOptions,
  };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/contacts.yaml: its types,
// as Contacts.<type>. Do not edit: run `npm run generate`.
export declare namespace Contacts {
  export type ContactFieldName = Types.ContactFieldName;
  export type ContactViewFieldName = Types.ContactViewFieldName;
  export type MemberResourceType = Types.MemberResourceType;
  export type ChangeNoticeResourceType = Types.ChangeNoticeResourceType;
  export type Action = Types.Action;
  export type PhoneNumber = Types.PhoneNumber;
  export type PhoneNumberList = Types.PhoneNumberList;
  export type Contact = Types.Contact;
  export type PersonalContact = Types.PersonalContact;
  export type SearchContactResponse = Types.SearchContactResponse;
  export type SearchPersonalContactResponse = Types.SearchPersonalContactResponse;
  export type AddPersonalContactRequest = Types.AddPersonalContactRequest;
  export type StringValue = Types.StringValue;
  export type BoolValue = Types.BoolValue;
  export type PhoneNumberListValue = Types.PhoneNumberListValue;
  export type ContactUpdate = Types.ContactUpdate;
  export type Member = Types.Member;
  export type MemberList = Types.MemberList;
  export type AddContactViewRequest = Types.AddContactViewRequest;
  export type MemberListValue = Types.MemberListValue;
  export type ContactViewUpdate = Types.ContactViewUpdate;
  export type ContactView = Types.ContactView;
  export type ViewMember = Types.ViewMember;
  export type ViewMemberExtension = Types.ViewMemberExtension;
  export type ViewMemberContact = Types.ViewMemberContact;
  export type ListContactViewResponse = Types.ListContactViewResponse;
  export type ChangeNotice = Types.ChangeNotice;
}
// generate-types:namespace:end
