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
  ExtensionFieldName,
  GetExtensionResponse,
  ListExtensionResponse,
} from "./types.js";

/** What ubik.extensions().add() takes. */
interface AddExtensionRequest {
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
  /**
   * The id of the group that will own the extension (ubik.groups()). Absent or
   * empty, no group owns it.
   */
  auth_group_id?: string;
}

/**
 * What ubik.extensions().list() takes: the filters, the order and the page.
 * Every part is optional: every extension, by number from the smallest, 100
 * per page (at most 1000), page 1.
 */
type ListExtensionQuery = ListQuery<ExtensionFieldName>;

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
    if (typeof q !== "string" || normalizeText(q) === "") {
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
      scopes: extensionWriteScopes(transport.orgId),
    });
  }
}

/**
 * The extension types, as Extensions.<type>: what the methods take and give,
 * as the API names them.
 */
export declare namespace Extensions {
  export type { AddExtensionRequest, ListExtensionQuery };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/extensions.yaml: its types,
// as Extensions.<type>. Do not edit: run `npm run generate`.
export declare namespace Extensions {
  export type HolidayType = Types.HolidayType;
  export type ExtensionFieldName = Types.ExtensionFieldName;
  export type ListExtensionResponse = Types.ListExtensionResponse;
  export type DescriptorUpdate = Types.DescriptorUpdate;
  export type IncomingCallsUpdate = Types.IncomingCallsUpdate;
  export type ScheduleUpdate = Types.ScheduleUpdate;
  export type ArrTimeIntervalValue = Types.ArrTimeIntervalValue;
  export type HolidaysUpdate = Types.HolidaysUpdate;
  export type ArrHolidayValue = Types.ArrHolidayValue;
  export type VoicemailSettingsUpdate = Types.VoicemailSettingsUpdate;
  export type VoicemailSettingsAudioFilesUpdate = Types.VoicemailSettingsAudioFilesUpdate;
  export type GeneralSettingsUpdate = Types.GeneralSettingsUpdate;
  export type AnnouncementSettingsUpdate = Types.AnnouncementSettingsUpdate;
  export type StringValue = Types.StringValue;
  export type BoolValue = Types.BoolValue;
  export type ArrStringValue = Types.ArrStringValue;
  export type GetExtensionResponse = Types.GetExtensionResponse;
  export type IncomingCalls = Types.IncomingCalls;
  export type PhoneListConfig = Types.PhoneListConfig;
  export type TransferConfig = Types.TransferConfig;
  export type TransferDestinationCellphone = Types.TransferDestinationCellphone;
  export type TransferDestinationExtension = Types.TransferDestinationExtension;
  export type TransferDestinationIVR = Types.TransferDestinationIVR;
  export type VoicemailConfig = Types.VoicemailConfig;
  export type Holidays = Types.Holidays;
  export type Holiday = Types.Holiday;
  export type VoicemailSettings = Types.VoicemailSettings;
  export type VoicemailNotification = Types.VoicemailNotification;
  export type GeneralSettings = Types.GeneralSettings;
  export type OwnerAuthGroup = Types.OwnerAuthGroup;
  export type Owner = Types.Owner;
  export type GetPhoneResponse = Types.GetPhoneResponse;
  export type GetMohClassResponse = Types.GetMohClassResponse;
  export type OrderedFile = Types.OrderedFile;
  export type AudioFile = Types.AudioFile;
  export type APICallerID = Types.APICallerID;
  export type GetUserResponse = Types.GetUserResponse;
  export type GetUserResponseAuthUser = Types.GetUserResponseAuthUser;
  export type PublicRegistration = Types.PublicRegistration;
  export type PingResult = Types.PingResult;
  export type Address = Types.Address;
  export type CallRecordingSettings = Types.CallRecordingSettings;
  export type PhoneAnnouncementSettings = Types.PhoneAnnouncementSettings;
  export type ExtensionPhoneListConfig = Types.ExtensionPhoneListConfig;
  export type Phone = Types.Phone;
  export type ExtensionTransferConfig = Types.ExtensionTransferConfig;
  export type ExtensionVoicemailConfig = Types.ExtensionVoicemailConfig;
  export type Schedule = Types.Schedule;
  export type Day = Types.Day;
  export type TimeInterval = Types.TimeInterval;
  export type ExtensionHoliday = Types.ExtensionHoliday;
  export type FixedHoliday = Types.FixedHoliday;
  export type ExtensionVoicemailNotification = Types.ExtensionVoicemailNotification;
  export type VoicemailNotificationEmail = Types.VoicemailNotificationEmail;
  export type VoicemailSettingsAudioFiles = Types.VoicemailSettingsAudioFiles;
  export type AnnouncementSettings = Types.AnnouncementSettings;
}
// generate-types:namespace:end
