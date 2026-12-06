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

/**
 * Every failure of a UBIK API call rejects with a UBIKError, or with one of
 * its subclasses.
 */
export class UBIKError extends Error {
  /**
   * The HTTP status, or 0 when the API gave no answer: no access token could
   * be had from the AuthClient (its error, if any, is the cause), or no
   * answer came (ConnectionError: network failure, timeout). With
   * credentials, a refusal from the token endpoint has that endpoint's status.
   */
  readonly statusCode: number;
  /**
   * The UBIK-Req-Id this library sent, so UBIK support can find the request
   * in the logs: the API call's, or the token request's when the token
   * endpoint failed. Empty when the AuthClient gave no token before the
   * call was sent, and for a file download; after a 401 retry, the id of the
   * call already sent.
   */
  readonly requestId: string;

  constructor(message: string, statusCode: number, requestId: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "UBIKError";
    this.statusCode = statusCode;
    this.requestId = requestId;
  }
}

/** HTTP 403: the access token doesn't allow this call. */
export class PermissionDeniedError extends UBIKError {
  constructor(message: string, requestId: string) {
    super(message, 403, requestId);
    this.name = "PermissionDeniedError";
  }
}

/** HTTP 404: the resource doesn't exist, or isn't in the organization. */
export class NotFoundError extends UBIKError {
  constructor(message: string, requestId: string) {
    super(message, 404, requestId);
    this.name = "NotFoundError";
  }
}

/**
 * HTTP 401 asking for a more recent sign-in (insufficient_user_authentication).
 * A new access token doesn't satisfy it, so the call isn't retried: the person
 * signs in again, then the app makes the call again.
 */
export class StepUpRequiredError extends UBIKError {
  /** How recent, in seconds, the sign-in must be. */
  readonly maxAgeSeconds: number;

  constructor(message: string, requestId: string, maxAgeSeconds: number) {
    super(message, 401, requestId);
    this.name = "StepUpRequiredError";
    this.maxAgeSeconds = maxAgeSeconds;
  }
}

/** No answer came: network failure or timeout. statusCode is 0. */
export class ConnectionError extends UBIKError {
  constructor(message: string, requestId: string, options?: ErrorOptions) {
    super(message, 0, requestId, options);
    this.name = "ConnectionError";
  }
}
