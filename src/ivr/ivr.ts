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
import type { Transport } from "../internal/transport.js";
import type { ListQuery, PagePromise } from "../list.js";
import type * as Types from "./types.js";
import type {
  DescriptorUpdate,
  GetIVRResponse,
  IVRFieldName,
  Language,
  ListIVRResponse,
} from "./types.js";

/** What ubik.ivr().add() takes. */
interface AddIVRRequest {
  /**
   * The virtual receptionist's description, shown as its name. Spaces at both
   * ends and control characters are removed.
   */
  description: string;
  /** The greeting, a converted audio file of your organization. */
  audio_file_id: string;
  /**
   * The language of the messages the caller hears from it (invalid option,
   * directory, mailbox, ringing, busy).
   */
  language: Language;
  /**
   * The id of the group that will own the virtual receptionist (ubik.groups()). Absent or
   * empty, no group owns it.
   */
  auth_group_id?: string;
}

/**
 * What ubik.ivr().list() takes: the filters, the order and
 * the page. Every part is optional: every virtual receptionist, by creation
 * time from the oldest, 100 per page (the most), page 1.
 */
type ListIVRQuery = ListQuery<IVRFieldName>;

/**
 * The scopes to read virtual receptionists: the extensions and virtual
 * receptionists their keys send callers to are filled in.
 */
function ivrReadScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`];
}

/** The scopes to add, update or remove a virtual receptionist. */
function ivrWriteScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`, `ivr:${orgId}:rw`];
}

/**
 * The organization's virtual receptionists. Get it with
 * ubik.ivr(). Reading needs no right: every API key can.
 * Adding, updating and removing need the right "Virtual receptionists: Read /
 * Write".
 */
export class IVR {
  readonly #transport: Transport;

  /** Internal: use ubik.ivr(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Searches the virtual receptionists by text, as typed in a search box: the
   * first 100 matches, and how many match in all. To go through every virtual
   * receptionist, use list().
   *
   * @param q the text to search for; spaces at both ends and control
   *   characters are ignored
   */
  async search(q: string): Promise<ListIVRResponse> {
    if (typeof q !== "string" || normalizeText(q) === "") {
      throw new Error("q is required");
    }
    const transport = this.#transport;
    return transport.request<ListIVRResponse>({
      method: "GET",
      path: "/api/v1/ivr/search",
      query: { org_id: transport.orgId, q },
      scopes: ivrReadScopes(transport.orgId),
    });
  }

  /**
   * The organization's virtual receptionists, by creation time from the
   * oldest unless query.sort says otherwise. Returns the first page; `for
   * await` walks every page.
   */
  list(query: ListIVRQuery = {}): PagePromise<GetIVRResponse> {
    const transport = this.#transport;
    return listPages<GetIVRResponse>(async (list_query) => {
      const answer = await transport.request<ListIVRResponse>({
        method: "POST",
        path: "/api/v1/ivr/list",
        body: { org_id: transport.orgId, list_query },
        scopes: ivrReadScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total };
    }, query);
  }

  /**
   * One virtual receptionist: its greeting, its language, where each key sends
   * the caller, and what happens when no key is pressed.
   *
   * @throws NotFoundError when the virtual receptionist doesn't exist in the
   *   organization
   */
  async get(id: string): Promise<GetIVRResponse> {
    const transport = this.#transport;
    return transport.request<GetIVRResponse>({
      method: "GET",
      path: `/api/v1/ivr/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: ivrReadScopes(transport.orgId),
    });
  }

  /**
   * Adds a virtual receptionist. It starts with every key unassigned
   * (DISABLED: the caller hears that the option is invalid) and extension
   * dialing on. It plays its greeting once, waits 5 seconds for a key, then
   * hangs up (HANGUP): change it with update().
   *
   * @returns the virtual receptionist, as added
   */
  async add(request: AddIVRRequest): Promise<GetIVRResponse> {
    const transport = this.#transport;
    return transport.request<GetIVRResponse>({
      method: "POST",
      path: "/api/v1/ivr",
      body: { ...request, org_id: transport.orgId },
      scopes: ivrWriteScopes(transport.orgId),
    });
  }

  /**
   * Changes some of a virtual receptionist's settings. Send only the parts to
   * change: a part left out or null stays as it is. Each key of
   * incoming_calls, and each setting of after_audio_file_settings, is changed
   * on its own: the ones not sent stay as they are. A replaced greeting
   * (audio_file_id) is deleted.
   *
   * @returns the virtual receptionist, as updated
   * @throws NotFoundError when the virtual receptionist doesn't exist in the
   *   organization
   */
  async update(id: string, update: DescriptorUpdate): Promise<GetIVRResponse> {
    const transport = this.#transport;
    return transport.request<GetIVRResponse>({
      method: "PATCH",
      path: `/api/v1/ivr/${segment(id, "id")}`,
      body: { org_id: transport.orgId, update },
      scopes: ivrWriteScopes(transport.orgId),
    });
  }

  /**
   * Removes a virtual receptionist and its greeting. It can't be undone. The
   * options of the other virtual receptionists that sent callers to it are
   * then set to DISABLED: a key set to DISABLED is not routed (the caller
   * hears that the option is invalid), and at the end of the greeting
   * DISABLED plays the greeting again.
   *
   * @throws NotFoundError when the virtual receptionist doesn't exist in the
   *   organization
   */
  async remove(id: string): Promise<void> {
    const transport = this.#transport;
    await transport.request<null>({
      method: "DELETE",
      path: `/api/v1/ivr/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: ivrWriteScopes(transport.orgId),
    });
  }
}

/**
 * The virtual receptionist types, as IVR.<type>: what the
 * methods take and give, as the API names them.
 */
export declare namespace IVR {
  export type { AddIVRRequest, ListIVRQuery };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/virtual-receptionists.yaml: its types,
// as IVR.<type>. Do not edit: run `npm run generate`.
export declare namespace IVR {
  export type IVRFieldName = Types.IVRFieldName;
  export type Language = Types.Language;
  export type TransferType = Types.TransferType;
  export type ListIVRResponse = Types.ListIVRResponse;
  export type DescriptorUpdate = Types.DescriptorUpdate;
  export type IncomingCallsUpdate = Types.IncomingCallsUpdate;
  export type GeneralSettingsUpdate = Types.GeneralSettingsUpdate;
  export type AfterAudioFileSettingsUpdate = Types.AfterAudioFileSettingsUpdate;
  export type GetIVRResponse = Types.GetIVRResponse;
  export type IncomingCalls = Types.IncomingCalls;
  export type TransferConfig = Types.TransferConfig;
  export type TransferDestinationExtension = Types.TransferDestinationExtension;
  export type TransferDestinationIVR = Types.TransferDestinationIVR;
  export type AfterAudioFileSettings = Types.AfterAudioFileSettings;
  export type GeneralSettings = Types.GeneralSettings;
  export type Owner = Types.Owner;
  export type OwnerAuthGroup = Types.OwnerAuthGroup;
  export type IVRTransferConfig = Types.IVRTransferConfig;
}
// generate-types:namespace:end
