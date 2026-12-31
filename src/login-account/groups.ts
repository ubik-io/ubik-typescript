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
import type { PagePromise } from "../list.js";
import type { LoginAccounts } from "./login-accounts.js";
import type { GetGroupResponse, GroupInList, ListGroupResponse } from "./types.js";

/**
 * The organization's groups. A group is a set of login accounts that can own
 * users, phones, extensions and so on: its members may change what it owns. Get it with ubik.groups(). Reading them needs no right: every API key
 * can. Only an administrator adds, changes or removes one, in UBIK.
 */
export class Groups {
  readonly #transport: Transport;

  /** Internal: use ubik.groups(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * The groups, by name unless query.sort says otherwise, each with how many
   * members it has: get() names them. Returns the first page; `for await`
   * walks every page.
   */
  list(query: LoginAccounts.ListGroupQuery = {}): PagePromise<GroupInList> {
    const transport = this.#transport;
    const sorted: LoginAccounts.ListGroupQuery = {
      ...query,
      sort: query.sort ?? { field_name: "name", is_ascending: true },
    };
    return listPages<GroupInList>(async (list_query) => {
      const answer = await transport.request<ListGroupResponse>({
        method: "POST",
        path: "/api/v1/auth/group/list",
        body: { org_id: transport.orgId, list_query },
        scopes: [`login:${transport.orgId}:rw`],
      });
      return { data: answer.data, total: answer.total };
    }, sorted);
  }

  /**
   * One group, with its members.
   *
   * @throws NotFoundError when the group doesn't exist in the organization
   */
  async get(id: string): Promise<GetGroupResponse> {
    const transport = this.#transport;
    return transport.request<GetGroupResponse>({
      method: "GET",
      path: `/api/v1/auth/group/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: [`login:${transport.orgId}:rw`],
    });
  }
}
