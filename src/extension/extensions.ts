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
import type { ListQuery, PagePromise } from "../list.js";
import type {
  DescriptorUpdate,
  ExtensionFieldName,
  GetExtensionResponse,
  ListExtensionResponse,
} from "./types.js";

/** What ubik.extensions().add() takes. */
export interface AddExtensionRequest {
  /** The extension's number, unique in your organization. Absent means 0. */
  number?: number;
  /** The extension's description, shown as its name. Spaces at both ends are removed. */
  description: string;
  /** The mailbox password, a number of at least 4 characters. */
  voicemail_password: string;
  /**
   * The time zone of the business hours and holidays, as a time zone name
   * (America/Montreal).
   */
  timezone: string;
}

/**
 * What ubik.extensions().list() takes: the filters, the order and the page.
 * Every part is optional: every extension, by number from the smallest, 100
 * per page (at most 1000), page 1.
 */
export type ListExtensionQuery = ListQuery<ExtensionFieldName>;

/** The scopes to read extensions: their phones, owners and transfers are filled in. */
function extensionReadScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`];
}

/** The scopes to add or update an extension. */
function extensionWriteScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`, `extension:${orgId}:rw`];
}

/**
 * The organization's extensions. Get it with ubik.extensions(). Reading needs
 * no right: every API key can. Adding, updating and removing need the right
 * "Extensions: Read / Write".
 */
export class Extensions {
  readonly #transport: Transport;

  /** Internal: use ubik.extensions(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Searches the extensions by text, as typed in a search box: the first 100
   * matches, and how many match in all. To go through every extension, use
   * list().
   *
   * @param q the text to search for; spaces at both ends are ignored
   */
  async search(q: string): Promise<ListExtensionResponse> {
    if (typeof q !== "string" || q.trim() === "") {
      throw new Error("q is required");
    }
    const transport = this.#transport;
    return transport.request<ListExtensionResponse>({
      method: "GET",
      path: "/api/v1/extension/search",
      query: { org_id: transport.orgId, q },
      scopes: extensionReadScopes(transport.orgId),
    });
  }

  /**
   * The organization's extensions, by number from the smallest unless
   * query.sort says otherwise. Returns the first page; `for await` walks every
   * page.
   */
  list(query: ListExtensionQuery = {}): PagePromise<GetExtensionResponse> {
    const transport = this.#transport;
    return listPages<GetExtensionResponse>(async (list_query) => {
      const answer = await transport.request<ListExtensionResponse>({
        method: "POST",
        path: "/api/v1/extension/list",
        body: { org_id: transport.orgId, list_query },
        scopes: extensionReadScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total };
    }, query);
  }

  /**
   * One extension: its phones, transfers, business hours, holidays, mailbox,
   * owners and announcement.
   *
   * @throws NotFoundError when the extension doesn't exist in the organization
   */
  async get(id: string): Promise<GetExtensionResponse> {
    const transport = this.#transport;
    return transport.request<GetExtensionResponse>({
      method: "GET",
      path: `/api/v1/extension/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: extensionReadScopes(transport.orgId),
    });
  }

  /**
   * Adds an extension. It starts open all week, with no phone to ring, no
   * transfer, its own mailbox, no holiday and no announcement: change it with
   * update().
   *
   * @returns the extension, as added
   * @throws UBIKError with statusCode 409 when the organization already has an
   *   extension with this number
   */
  async add(request: AddExtensionRequest): Promise<GetExtensionResponse> {
    const transport = this.#transport;
    return transport.request<GetExtensionResponse>({
      method: "POST",
      path: "/api/v1/extension",
      body: { ...request, org_id: transport.orgId },
      scopes: extensionWriteScopes(transport.orgId),
    });
  }

  /**
   * Changes some of an extension's settings. Send only the parts to change:
   * a part left out or null stays as it is, and a part sent replaces the
   * stored one as a whole (a list is replaced, not merged). Nothing changes
   * when the API refuses the update.
   *
   * @returns the extension, as updated
   * @throws NotFoundError when the extension doesn't exist in the organization
   */
  async update(id: string, update: DescriptorUpdate): Promise<GetExtensionResponse> {
    const transport = this.#transport;
    return transport.request<GetExtensionResponse>({
      method: "PATCH",
      path: `/api/v1/extension/${segment(id, "id")}`,
      body: { org_id: transport.orgId, update },
      scopes: extensionWriteScopes(transport.orgId),
    });
  }

  /**
   * Removes an extension and its audio files (greetings, recorded name,
   * announcement). It can't be undone.
   *
   * @throws NotFoundError when the extension doesn't exist in the organization
   */
  async remove(id: string): Promise<void> {
    const transport = this.#transport;
    await transport.request<null>({
      method: "DELETE",
      path: `/api/v1/extension/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: [`extension:${transport.orgId}:rw`],
    });
  }
}
