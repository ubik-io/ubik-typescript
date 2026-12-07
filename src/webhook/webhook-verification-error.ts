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

/**
 * A webhook request that isn't from UBIK, or can't be read: a header is
 * missing, the time is too far from this clock, no signature matches, or the
 * body isn't an event. Answer it with a 4xx and don't act on it. statusCode is
 * 0 and requestId empty: no API call was made.
 */
export class WebhookVerificationError extends UBIKError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 0, "", options);
    this.name = "WebhookVerificationError";
  }
}
