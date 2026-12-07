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
 * HTTP 409: the recording's file isn't ready yet (state IN_PROGRESS or
 * RECORDING_COMPLETE). Try again later.
 */
export class RecordingNotReadyError extends UBIKError {
  /** The recording's state. */
  readonly state: string;

  constructor(message: string, requestId: string, state: string) {
    super(message, 409, requestId);
    this.name = "RecordingNotReadyError";
    this.state = state;
  }
}

/**
 * HTTP 409: the recording has no file and never will (state
 * FAILED_TOO_MANY_RETRIES or EXPIRED). Don't retry.
 */
export class RecordingUnavailableError extends UBIKError {
  /** The recording's state. */
  readonly state: string;

  constructor(message: string, requestId: string, state: string) {
    super(message, 409, requestId);
    this.name = "RecordingUnavailableError";
    this.state = state;
  }
}
