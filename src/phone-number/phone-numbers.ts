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
  Address,
  DescriptorUpdate,
  GetPhoneNumberResponse,
  PhoneNumberFieldName,
  PublicListPhoneNumberResponse,
  ValidateEmergencyAddressResponse,
} from "./types.js";

/**
 * What ubik.phoneNumbers().list() takes: the filters, the order and the page.
 * Every part is optional: every phone number, by phone_number_e164, 100 per
 * page (the most), page 1.
 */
type ListPhoneNumberQuery = ListQuery<PhoneNumberFieldName>;

/** What ubik.phoneNumbers().checkEmergencyAddress() takes. */
interface ValidateEmergencyAddressRequest {
  /**
   * The address to check; nothing is saved. line1, city, zone_code,
   * postal_code and country_code are required, and the province and postal
   * code must be valid for the country.
   */
  address: Address;
  /** The phone number the address is for, in E.164 format; absent when the number doesn't exist yet. */
  phone_number_e164?: string;
  /**
   * Absent: the address is a phone number's emergency address, which must be
   * in Canada. CA: the address is where a device of a Canadian subscriber is,
   * in Canada or the United States.
   */
  jurisdiction?: string;
}

/** The scopes to read phone numbers: their destinations are filled in. */
function phoneNumberReadScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`];
}

/** The scopes to update or remove a phone number. */
function phoneNumberWriteScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`, `phone-number:${orgId}:rw`];
}

/**
 * The organization's phone numbers. Get it with ubik.phoneNumbers(). Reading
 * and checking an emergency address need no right: every API key can.
 * Updating and removing need the right "Phone numbers: Read / Write".
 */
export class PhoneNumbers {
  readonly #transport: Transport;

  /** Internal: use ubik.phoneNumbers(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Searches the phone numbers by their digits, as typed in a search box: the
   * first 100 matches, and how many match in all. To go through every phone
   * number, use list().
   *
   * @param q the digits to search for; spaces at both ends are ignored
   */
  async search(q: string): Promise<PublicListPhoneNumberResponse> {
    if (typeof q !== "string" || normalizeText(q) === "") {
      throw new Error("q is required");
    }
    const transport = this.#transport;
    return transport.request<PublicListPhoneNumberResponse>({
      method: "GET",
      path: "/api/v1/phone-number/search",
      query: { org_id: transport.orgId, q },
      scopes: phoneNumberReadScopes(transport.orgId),
    });
  }

  /**
   * The organization's phone numbers, by phone_number_e164 unless query.sort
   * says otherwise. Numbers pending activation are listed too: filter on
   * status to leave them out. Returns the first page; `for await` walks every
   * page.
   */
  list(query: ListPhoneNumberQuery = {}): PagePromise<GetPhoneNumberResponse> {
    const transport = this.#transport;
    return listPages<GetPhoneNumberResponse>(async (list_query) => {
      const answer = await transport.request<PublicListPhoneNumberResponse>({
        method: "POST",
        path: "/api/v1/phone-number/list",
        body: { org_id: transport.orgId, list_query },
        scopes: phoneNumberReadScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total };
    }, query);
  }

  /**
   * One phone number: where its calls go in and outside business hours and on
   * holidays, its business hours, time zone, language, emergency address and,
   * for a fax number, who gets the received faxes.
   *
   * @throws NotFoundError when the phone number doesn't exist in the organization
   */
  async get(id: string): Promise<GetPhoneNumberResponse> {
    const transport = this.#transport;
    return transport.request<GetPhoneNumberResponse>({
      method: "GET",
      path: `/api/v1/phone-number/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: phoneNumberReadScopes(transport.orgId),
    });
  }

  /**
   * Changes some of a phone number's settings. Send only the parts to change:
   * a part left out or null stays as it is. An emergency address sent is first
   * checked with the emergency service provider, even when unchanged; a
   * changed one is then registered for 9-1-1 calls. An API key can't change
   * the billing identity: billing_identity_id is refused with a
   * PermissionDeniedError.
   *
   * @returns the phone number, as updated
   * @throws NotFoundError when the phone number, or a destination, doesn't
   *   exist in the organization, or, when a changed emergency address is
   *   registered, when the organization doesn't exist
   * @throws UBIKError with statusCode 503 when the emergency service provider
   *   couldn't be asked about the address; nothing was changed
   */
  async update(id: string, update: DescriptorUpdate): Promise<GetPhoneNumberResponse> {
    const transport = this.#transport;
    return transport.request<GetPhoneNumberResponse>({
      method: "PATCH",
      path: `/api/v1/phone-number/${segment(id, "id")}`,
      body: { org_id: transport.orgId, update },
      scopes: phoneNumberWriteScopes(transport.orgId),
    });
  }

  /**
   * Removes a phone number from the organization, with its 9-1-1
   * registration. The organization's other phone numbers that send calls to
   * it hang up instead, shortly after. It can't be undone.
   *
   * @throws NotFoundError when the phone number doesn't exist in the organization
   * @throws UBIKError with statusCode 409 when it is the organization's last
   *   phone number that is active or pending activation
   */
  async remove(id: string): Promise<void> {
    const transport = this.#transport;
    await transport.request<null>({
      method: "DELETE",
      path: `/api/v1/phone-number/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: phoneNumberWriteScopes(transport.orgId),
    });
  }

  /**
   * Asks whether the emergency service provider would accept an address as an
   * emergency address, before you send it. Nothing is stored. An address the
   * provider refuses gives valid false and the provider's message, not an
   * error.
   *
   * @throws UBIKError with statusCode 503 when the emergency service provider
   *   couldn't be asked about the address
   */
  async checkEmergencyAddress(
    request: ValidateEmergencyAddressRequest,
  ): Promise<ValidateEmergencyAddressResponse> {
    const transport = this.#transport;
    return transport.request<ValidateEmergencyAddressResponse>({
      method: "POST",
      path: "/api/v1/phone-number/emergency-address/validate",
      body: { ...request, org_id: transport.orgId },
      scopes: phoneNumberReadScopes(transport.orgId),
    });
  }
}

/**
 * The phone number types, as PhoneNumbers.<type>: what the methods take and
 * give, as the API names them.
 */
export declare namespace PhoneNumbers {
  export type { ListPhoneNumberQuery, ValidateEmergencyAddressRequest };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/phone-numbers.yaml: its types,
// as PhoneNumbers.<type>. Do not edit: run `npm run generate`.
export declare namespace PhoneNumbers {
  export type PhoneNumberFieldName = Types.PhoneNumberFieldName;
  export type PhoneNumberType = Types.PhoneNumberType;
  export type PhoneNumberStatus = Types.PhoneNumberStatus;
  export type DestinationType = Types.DestinationType;
  export type HolidayType = Types.HolidayType;
  export type PublicListPhoneNumberResponse = Types.PublicListPhoneNumberResponse;
  export type DescriptorUpdate = Types.DescriptorUpdate;
  export type IncomingCallsUpdate = Types.IncomingCallsUpdate;
  export type ScheduleUpdate = Types.ScheduleUpdate;
  export type ArrTimeIntervalValue = Types.ArrTimeIntervalValue;
  export type HolidaysUpdate = Types.HolidaysUpdate;
  export type ArrHolidayValue = Types.ArrHolidayValue;
  export type GeneralSettingsUpdate = Types.GeneralSettingsUpdate;
  export type FaxSettingsUpdate = Types.FaxSettingsUpdate;
  export type StringValue = Types.StringValue;
  export type GetPhoneNumberResponse = Types.GetPhoneNumberResponse;
  export type GetPhoneNumberResponseBillingIdentity = Types.GetPhoneNumberResponseBillingIdentity;
  export type PublicIncomingCalls = Types.PublicIncomingCalls;
  export type IncomingCallsExtension = Types.IncomingCallsExtension;
  export type IncomingCallsPhoneNumber = Types.IncomingCallsPhoneNumber;
  export type IncomingCallsIVR = Types.IncomingCallsIVR;
  export type PublicHolidays = Types.PublicHolidays;
  export type PublicHoliday = Types.PublicHoliday;
  export type ValidateEmergencyAddressResponse = Types.ValidateEmergencyAddressResponse;
  export type Suggestion = Types.Suggestion;
  export type FaxNotificationEmail = Types.FaxNotificationEmail;
  export type FaxSettings = Types.FaxSettings;
  export type Schedule = Types.Schedule;
  export type Day = Types.Day;
  export type TimeInterval = Types.TimeInterval;
  export type Holiday = Types.Holiday;
  export type FixedHoliday = Types.FixedHoliday;
  export type GeneralSettings = Types.GeneralSettings;
  export type Owner = Types.Owner;
  export type OwnerAuthGroup = Types.OwnerAuthGroup;
  export type Address = Types.Address;
}
// generate-types:namespace:end
