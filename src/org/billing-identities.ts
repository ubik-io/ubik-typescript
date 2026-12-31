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
import type { Org } from "./org.js";
import type { BillingIdentity, ListBillingIdentityResponse } from "./types.js";

/**
 * The organization's billing identities. An organization made of several
 * businesses has one per business: its invoice is split between them. Get it
 * with ubik.billingIdentities(). Reading them needs no right: every API key
 * can. Only an administrator adds, renames or removes one, in UBIK.
 */
export class BillingIdentities {
  readonly #transport: Transport;

  /** Internal: use ubik.billingIdentities(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * The billing identities, by name unless query.sort says otherwise. Returns
   * the first page; `for await` walks every page.
   */
  list(query: Org.ListBillingIdentityQuery = {}): PagePromise<BillingIdentity> {
    const transport = this.#transport;
    const sorted: Org.ListBillingIdentityQuery = {
      ...query,
      sort: query.sort ?? { field_name: "name", is_ascending: true },
    };
    return listPages<BillingIdentity>(async (list_query) => {
      const answer = await transport.request<ListBillingIdentityResponse>({
        method: "POST",
        path: `${billingIdentityPath(transport.orgId)}/list`,
        body: { list_query },
        scopes: [`login:${transport.orgId}:rw`],
      });
      return { data: answer.data, total: answer.total };
    }, sorted);
  }

  /**
   * One billing identity.
   *
   * @throws NotFoundError when the billing identity doesn't exist in the
   *   organization
   */
  async get(id: string): Promise<BillingIdentity> {
    const transport = this.#transport;
    return transport.request<BillingIdentity>({
      method: "GET",
      path: `${billingIdentityPath(transport.orgId)}/${segment(id, "id")}`,
      scopes: [`login:${transport.orgId}:rw`],
    });
  }
}

function billingIdentityPath(orgId: string): string {
  return `/api/v1/org/${segment(orgId, "orgId")}/billing-identity`;
}
