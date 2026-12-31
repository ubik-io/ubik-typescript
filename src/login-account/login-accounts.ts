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

import { base64Encode } from "../internal/base64.js";
import { trimSpace } from "../internal/normalize-text.js";
import { listPages } from "../internal/pages.js";
import type { Transport } from "../internal/transport.js";
import type { ListQuery, PagePromise } from "../list.js";
import type * as Types from "./types.js";
import type { GetUserResponse, GroupFieldName, ListUserResponse, UserFieldName } from "./types.js";

/**
 * What ubik.loginAccounts().list() takes: the filters, the order and the page.
 * Every part is optional: every login account, by email ascending, 100 per page (the
 * most), page 1.
 */
type ListUserQuery = ListQuery<UserFieldName>;

/**
 * What ubik.groups().list() takes: the filters, the order and the page.
 * Every part is optional: every group, by name, 100 per page (the most),
 * page 1.
 */
type ListGroupQuery = ListQuery<GroupFieldName>;

/** The scopes to read login accounts: every API key has them. */
function loginAccountReadScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`];
}

/**
 * The email as the path wants it: the standard base64 of its UTF-8 bytes,
 * as is (the API decodes no percent-encoding). A base64 holding a / would
 * split the path: refused before sending.
 */
function emailSegment(email: string): string {
  if (typeof email !== "string" || email === "") {
    throw new Error("email is required");
  }
  const encoded = base64Encode(new TextEncoder().encode(email));
  if (encoded.includes("/")) {
    throw new Error(`The API can't read the email ${JSON.stringify(email)}: its base64 holds a /`);
  }
  return encoded;
}

/**
 * The organization's login accounts: what people sign in to UBIK with. The
 * people its phones belong to are ubik.users(). Get it with
 * ubik.loginAccounts(). Reading needs no right: every API key can.
 */
export class LoginAccounts {
  readonly #transport: Transport;

  /** Internal: use ubik.loginAccounts(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Searches the login accounts by text, as typed in a search box: the first 100
   * matches, best first, and how many match in all. To go through every
   * one, use list().
   *
   * @param q the text to search for; spaces at both ends are ignored (the
   *   API removes them; a q of only spaces is refused before sending)
   */
  async search(q: string): Promise<ListUserResponse> {
    if (typeof q !== "string" || trimSpace(q) === "") {
      throw new Error("q is required");
    }
    const transport = this.#transport;
    return transport.request<ListUserResponse>({
      method: "POST",
      path: "/api/v1/auth/user/search",
      body: { org_id: transport.orgId, q },
      scopes: loginAccountReadScopes(transport.orgId),
    });
  }

  /**
   * The organization's login accounts, by email ascending unless query.sort
   * says otherwise: every one with a right in the organization, invited people
   * who haven't signed in yet included. Returns the first page; `for await` walks every page.
   */
  list(query: ListUserQuery = {}): PagePromise<GetUserResponse> {
    const transport = this.#transport;
    return listPages<GetUserResponse>(async (list_query) => {
      const answer = await transport.request<ListUserResponse>({
        method: "POST",
        path: "/api/v1/auth/user/list",
        body: { org_id: transport.orgId, list_query },
        scopes: loginAccountReadScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total };
    }, query);
  }

  /**
   * One login account, by email.
   *
   * @param email the login account's email, as is: the library encodes it
   * @throws NotFoundError when no login account of the organization has this email
   * @throws Error before sending, when the email's base64 holds a /, which
   *   the API can't read (only with a ? or a non-ASCII character)
   */
  async get(email: string): Promise<GetUserResponse> {
    const transport = this.#transport;
    return transport.request<GetUserResponse>({
      method: "GET",
      path: `/api/v1/auth/user/${emailSegment(email)}`,
      query: { org_id: transport.orgId },
      scopes: loginAccountReadScopes(transport.orgId),
    });
  }
}

/**
 * The login account types, as LoginAccounts.<type>: what the methods take and give, as the
 * API names them.
 */
export declare namespace LoginAccounts {
  export type { ListGroupQuery, ListUserQuery };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/authentication.yaml: its types,
// as LoginAccounts.<type>. Do not edit: run `npm run generate`.
export declare namespace LoginAccounts {
  export type PictureSource = Types.PictureSource;
  export type MFAMethod = Types.MFAMethod;
  export type GroupFieldName = Types.GroupFieldName;
  export type UserFieldName = Types.UserFieldName;
  export type ListUserResponse = Types.ListUserResponse;
  export type GetUserResponse = Types.GetUserResponse;
  export type UserGroup = Types.UserGroup;
  export type MFAConfig = Types.MFAConfig;
  export type ListGroupResponse = Types.ListGroupResponse;
  export type GroupInList = Types.GroupInList;
  export type GetGroupResponse = Types.GetGroupResponse;
  export type GroupMember = Types.GroupMember;
}
// generate-types:namespace:end
