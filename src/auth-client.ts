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
 * Gives a UBIK client its access tokens. Use it to plug in an app's own token
 * code; with an API key file, pass `credentials` instead.
 */
export interface AuthClient {
  /**
   * An access token holding these scopes. Each scope is
   * "resource:perspective:action", and the perspective is the organization's
   * id for every call this library makes, e.g. "cdr:<org_id>:r". An empty
   * list (ubik.personalContacts(), ubik.contactViews()) asks for the token of
   * a person signed in to a UBIK app: those routes refuse an API key's or a
   * client's. For them, add login:{org_id}:rw for each organization your app
   * shows, and no other: a view shows the members of the organizations the
   * token names this way, and saving its member_list removes the ones you
   * don't send back.
   *
   * When no answer comes from your token endpoint (the network is down),
   * reject with new ConnectionError(message, ""): an open subscription then
   * keeps trying to reconnect, and a first opening is tried 3 times before
   * subscribe() rejects with it. A UBIKError with status 429 or 5xx is
   * retried the same way. Any other error ends it: subscribe() rejects, or
   * onError gets it once open.
   */
  getAccessToken(scopes: string[]): Promise<string>;
  /**
   * Optional: forget the token for these scopes, after the API refused it
   * (HTTP 401). With it, the client gets a new token and sends the request
   * once more; without it, the 401 is the call's error.
   */
  invalidate?(scopes: string[]): void;
}
