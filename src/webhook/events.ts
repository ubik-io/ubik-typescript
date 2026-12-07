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

import type { CDRAddEvent, WebhookEventType } from "./types.js";

/** A webhook event, of any type. Read a known type with its function, e.g. cdrAddEvent(). */
export interface WebhookEvent {
  /** The event's id, as in webhook-id: the same on every attempt; use it to ignore a repeat. */
  id: string;
  /** The event type. */
  type: WebhookEventType;
  /** Your organization's id. */
  org_id: string;
  /** The body's version. */
  api_version: string;
  /** When the event was made, in Unix milliseconds; the same on every attempt. */
  creation_timestamp_milli: number;
  /** What the event is about; its fields depend on type. */
  data: { [key: string]: unknown };
}

/** The event as a cdr-add event (a call completed) when its type is cdr-add, undefined otherwise. */
export function cdrAddEvent(event: WebhookEvent): CDRAddEvent | undefined {
  return event.type === "cdr-add" ? (event as unknown as CDRAddEvent) : undefined;
}
