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

import type { UBIKError } from "./errors.js";

/**
 * A subscribe route being followed (ubik.storage().subscribe(),
 * ubik.audio().subscribe()). It reconnects on its own after a close, an
 * error or 60 seconds of silence, until close() or its signal; a route that
 * announces its close (RECONNECT_SOON) gets its next socket before the old
 * one closes, and both deliver until then, so it normally misses nothing.
 */
export interface Subscription {
  /** Stops following: closes the websocket and any reconnection. */
  close(): void;
}

/**
 * What the subscribe calls take. A callback that throws, or returns a
 * promise that rejects, is ignored: the subscription goes on, and nothing is
 * logged. Catch your own errors.
 */
export interface SubscribeOptions<T> {
  /**
   * Each update the route sends, decoded, as it comes. Around a reconnection,
   * and while a route's old and new sockets are both open (about 30 seconds),
   * the same update can come twice: handle it so that twice does no harm.
   */
  onUpdate: (update: T) => void | Promise<void>;
  /**
   * After a reconnection that may have missed updates. The route keeps no
   * cursor: updates sent while the socket was down are lost, so read the
   * current state again (get()). Not called when a socket is replaced as the
   * route announced and nothing was missed.
   */
  onReconnect?: () => void | Promise<void>;
  /**
   * When a reconnection is refused for good (the file is gone: NotFoundError;
   * already DONE: 410; already failed: 500; a token refused twice: 401; or
   * any other refusal that trying again can't fix). The subscription is
   * closed by then. Without onError, it stops silently.
   */
  onError?: (error: UBIKError) => void | Promise<void>;
  /** Closes the subscription when it aborts. */
  signal?: AbortSignal;
}
