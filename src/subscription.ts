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
 * An open websocket of a subscribe route (ubik.storage().subscribe(),
 * ubik.audio().subscribe()): `for await` gives each update the route sends,
 * as it comes. The library answers the route's PING messages. The socket
 * stays open after a final status: break out of the loop, or call close().
 * The loop ends with a ConnectionError when the socket closes or goes
 * silent, and with the signal's reason when it is cancelled.
 */
export interface Subscription<T> extends AsyncIterable<T> {
  /** Closes the websocket. A loop over it ends. */
  close(): void;
}

/** What the subscribe calls take. */
export interface SubscribeOptions {
  /** Closes the websocket when it aborts. */
  signal?: AbortSignal;
}
