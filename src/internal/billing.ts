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

import { UBIKError } from "../errors.js";

/** The languages of the billing routes: fr (French) or en (English). */
type BillingLanguage = "fr" | "en";

/**
 * Throws when language isn't fr or en, before anything is sent: the API
 * refuses any other value with a 400.
 */
export function checkBillingLanguage(language: unknown, name: string): BillingLanguage {
  if (language !== "fr" && language !== "en") {
    throw new Error(`${name} must be fr or en`);
  }
  return language;
}

/** A billing download link: download_url and when it stops working. */
interface BillingDownload {
  download_url: string;
  expires_timestamp_milli: number;
}

/** The link as the API gave it; an answer without a download_url is an error. */
export function checkDownloadLink<T extends BillingDownload>(link: T | undefined): T {
  if (typeof link?.download_url !== "string" || link.download_url === "") {
    throw new UBIKError("The answer has no download_url", 200, "");
  }
  return link;
}

/** The scope to read the organization's billing: every billing read asks only this. */
export function billingReadScopes(orgId: string): string[] {
  return [`billing:${orgId}:r`];
}

/** The scope to change the organization's billing (the billing contacts). */
export function billingWriteScopes(orgId: string): string[] {
  return [`billing:${orgId}:rw`];
}
