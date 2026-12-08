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

export { ApiKeyCredentials } from "./api-key-credentials.js";
export type { AuthClient } from "./auth-client.js";
export {
  Cdrs,
  type GetCDRQualityPageRequest,
  type ListCDRQuery,
  type ListCDRRequest,
} from "./cdr/cdrs.js";
export { RecordingNotReadyError, RecordingUnavailableError } from "./cdr/recording-errors.js";
export { Recordings } from "./cdr/recordings.js";
export {
  extensionSnapshot,
  ivrSnapshot,
  phoneNumberSnapshot,
  phoneSnapshot,
} from "./cdr/snapshots.js";
export type * from "./cdr/types.js";
export {
  ConnectionError,
  NotFoundError,
  PermissionDeniedError,
  StepUpRequiredError,
  UBIKError,
} from "./errors.js";
export {
  type AddExtensionRequest,
  Extensions,
  type ListExtensionQuery,
} from "./extension/extensions.js";
export type * from "./extension/types.js";
export type { HttpClient, HttpClientRequest, HttpClientResponse } from "./http-client.js";
export type {
  Filter,
  Limit,
  ListQuery,
  Operation,
  Operator,
  Page,
  PagePromise,
  Sort,
} from "./list.js";
export { UBIK, type UBIKOptions } from "./ubik.js";
export { VERSION } from "./version.js";
export { cdrAddEvent, type WebhookEvent } from "./webhook/events.js";
export type * from "./webhook/types.js";
export { WebhookVerificationError } from "./webhook/webhook-verification-error.js";
export { type WebhookHeaders, WebhookVerifier } from "./webhook/webhook-verifier.js";
