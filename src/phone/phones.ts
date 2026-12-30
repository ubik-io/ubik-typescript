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
  AddPhoneResponse,
  PhoneFieldName,
  PublicGetPhoneResponse,
  PublicListPhoneResponse,
  UpdateAddressValue,
  UpdateAnnouncementSettingsValue,
  UpdateCallerIDValue,
  UpdateCallRecordingSettingsValue,
} from "./types.js";

/**
 * What ubik.phones().list() takes: the filters, the order and the page.
 * Every part is optional: every phone, by description ascending, 100 per
 * page (the most), page 1.
 */
type ListPhoneQuery = ListQuery<PhoneFieldName>;

/** What ubik.phones().add() takes. */
interface AddPhoneRequest {
  /**
   * The phone's description: not empty, at most 320 characters. Control
   * characters, and spaces at both ends, are removed.
   */
  description: string;
  /**
   * The id of the group that will own the phone (ubik.groups()). Absent or
   * empty, no group owns it.
   */
  auth_group_id?: string;
}

/**
 * What ubik.phones().update() takes: only the settings to change, each as an
 * object holding its new value in value. A setting left out or null stays as
 * it is; a setting sent replaces the stored one as a whole.
 */
interface UpdatePhoneRequest {
  /**
   * The new description: not empty, at most 320 characters. Control
   * characters, and spaces at both ends, are removed.
   */
  description?: { value: string } | null;
  /** The id of one of your organization's music on hold, or default. */
  music_on_hold_id?: { value: string } | null;
  /** The id of one of your organization's users, or empty to leave the phone without a user. */
  user_id?: { value: string } | null;
  /**
   * The internal caller ID. Its number is one of your organization's
   * extensions (9 characters or fewer) or phone numbers (in E.164).
   */
  internal_caller_id?: UpdateCallerIDValue | null;
  /** The external caller ID. Its number is one of your organization's phone numbers, in E.164. */
  external_caller_id?: UpdateCallerIDValue | null;
  /**
   * The phone's address, used to locate a 9-1-1 call from it. The emergency
   * call centre checks it before it is saved.
   */
  address?: UpdateAddressValue | null;
  /**
   * Whether the phone's calls are recorded. Turning recording on needs the
   * phone's user to have the call recording add-on.
   */
  call_recording_settings?: UpdateCallRecordingSettingsValue | null;
  /**
   * What the person called hears when the recording of one of the phone's
   * outgoing calls starts.
   */
  announcement_settings?: UpdateAnnouncementSettingsValue | null;
  /**
   * The emails of the people who own the phone, at most 1024, each a login
   * account of your organization. They replace the ones it has; an empty list
   * removes them all. An owner may change the phone in UBIK, but not its owners.
   */
  owner_email_list?: { value: string[] } | null;
  /**
   * The ids of the groups that own the phone, at most 100, each a group of
   * your organization (ubik.groups()). They replace the ones it has; an empty
   * list removes them all. Their members may change the phone in UBIK, but not
   * its owners.
   */
  owner_auth_group_id_list?: { value: string[] } | null;
}

/** The scopes to read phones: their music on hold and user are filled in. */
function phoneReadScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`];
}

/** The scopes to add, update or remove a phone. */
function phoneWriteScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`, `phone:${orgId}:rw`];
}

/**
 * The organization's phones. Get it with ubik.phones(). Reading needs no
 * right: every API key can. Adding, updating and removing need the right
 * "Phones: Read / Write". A phone's SIP password is never given to an API key.
 */
export class Phones {
  readonly #transport: Transport;

  /** Internal: use ubik.phones(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Searches the phones by text, as typed in a search box: the first 100
   * matches, and how many match in all. To go through every phone, use
   * list().
   *
   * @param q the text to search for; spaces at both ends are ignored
   */
  async search(q: string): Promise<PublicListPhoneResponse> {
    if (typeof q !== "string" || normalizeText(q) === "") {
      throw new Error("q is required");
    }
    const transport = this.#transport;
    return transport.request<PublicListPhoneResponse>({
      method: "GET",
      path: "/api/v1/phone/profile/search",
      query: { org_id: transport.orgId, q },
      scopes: phoneReadScopes(transport.orgId),
    });
  }

  /**
   * The organization's phones, by description ascending unless query.sort
   * says otherwise. Returns the first page; `for await` walks every page.
   */
  list(query: ListPhoneQuery = {}): PagePromise<PublicGetPhoneResponse> {
    const transport = this.#transport;
    return listPages<PublicGetPhoneResponse>(async (list_query) => {
      const answer = await transport.request<PublicListPhoneResponse>({
        method: "POST",
        path: "/api/v1/phone/profile/list",
        body: { org_id: transport.orgId, list_query },
        scopes: phoneReadScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total };
    }, query);
  }

  /**
   * One phone: its music on hold, its user, where it is registered and the
   * keep-alive answers of each registered device.
   *
   * @throws NotFoundError when the phone doesn't exist in the organization
   */
  async get(id: string): Promise<PublicGetPhoneResponse> {
    const transport = this.#transport;
    return transport.request<PublicGetPhoneResponse>({
      method: "GET",
      path: `/api/v1/phone/profile/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: phoneReadScopes(transport.orgId),
    });
  }

  /**
   * Adds a SIP phone. It starts with no user, the default music on hold,
   * anonymous caller IDs, no address, call recording off and no
   * announcement: change it with update().
   *
   * @returns the phone, as added
   */
  async add(request: AddPhoneRequest): Promise<AddPhoneResponse> {
    const transport = this.#transport;
    return transport.request<AddPhoneResponse>({
      method: "POST",
      path: "/api/v1/phone/profile",
      body: { ...request, org_id: transport.orgId },
      scopes: phoneWriteScopes(transport.orgId),
    });
  }

  /**
   * Changes some of a phone's settings. Giving the phone another user, or
   * removing its user, turns call recording off, unless the same request sets
   * call_recording_settings. An announcement audio file the phone no longer
   * uses is deleted.
   *
   * @returns the phone, as updated
   * @throws NotFoundError when the phone doesn't exist in the organization
   * @throws UBIKError with statusCode 409 when call recording is turned on
   *   for a phone without a user, or whose user doesn't have the call
   *   recording add-on
   * @throws UBIKError with statusCode 503 when the emergency call centre
   *   couldn't be reached to check the address; nothing was changed
   */
  async update(id: string, request: UpdatePhoneRequest): Promise<PublicGetPhoneResponse> {
    const transport = this.#transport;
    return transport.request<PublicGetPhoneResponse>({
      method: "PATCH",
      path: `/api/v1/phone/profile/${segment(id, "id")}`,
      body: { ...request, org_id: transport.orgId },
      scopes: phoneWriteScopes(transport.orgId),
    });
  }

  /**
   * Removes a phone and its SIP password. It can't be undone.
   *
   * @throws NotFoundError when the phone doesn't exist in the organization
   */
  async remove(id: string): Promise<void> {
    const transport = this.#transport;
    await transport.request<null>({
      method: "DELETE",
      path: `/api/v1/phone/profile/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: phoneWriteScopes(transport.orgId),
    });
  }
}

/**
 * The phone types, as Phones.<type>: what the methods take and give, as the
 * API names them.
 */
export declare namespace Phones {
  export type { AddPhoneRequest, ListPhoneQuery, UpdatePhoneRequest };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/phones.yaml: its types,
// as Phones.<type>. Do not edit: run `npm run generate`.
export declare namespace Phones {
  export type PhoneFieldName = Types.PhoneFieldName;
  export type EmergencyAddressCountryCode = Types.EmergencyAddressCountryCode;
  export type PublicListPhoneResponse = Types.PublicListPhoneResponse;
  export type AddPhoneResponse = Types.AddPhoneResponse;
  export type UpdateCallerIDValue = Types.UpdateCallerIDValue;
  export type UpdateAddressValue = Types.UpdateAddressValue;
  export type UpdateCallRecordingSettingsValue = Types.UpdateCallRecordingSettingsValue;
  export type UpdateAnnouncementSettingsValue = Types.UpdateAnnouncementSettingsValue;
  export type PublicGetPhoneResponse = Types.PublicGetPhoneResponse;
  export type Owner = Types.Owner;
  export type OwnerAuthGroup = Types.OwnerAuthGroup;
  export type GetMohClassResponse = Types.GetMohClassResponse;
  export type OrderedFile = Types.OrderedFile;
  export type AudioFile = Types.AudioFile;
  export type GetUserResponse = Types.GetUserResponse;
  export type GetUserResponseAuthUser = Types.GetUserResponseAuthUser;
  export type PublicRegistration = Types.PublicRegistration;
  export type PingResult = Types.PingResult;
  export type APICallerID = Types.APICallerID;
  export type Address = Types.Address;
  export type CallRecordingSettings = Types.CallRecordingSettings;
  export type AnnouncementSettings = Types.AnnouncementSettings;
}
// generate-types:namespace:end
