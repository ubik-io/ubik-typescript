/*
 * Copyright 2017 Google LLC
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
 *
 * Adapted from Firestore's ExponentialBackoff (firebase-js-sdk,
 * packages/firestore/src/remote/backoff.ts at 4fe8bad): the same curve and
 * jitter, returning the delay instead of scheduling on Firestore's queue.
 */

/** The curve, the random source and the clock. Internal: the tests set them. */
export interface BackoffSettings {
  /** The first non-zero base delay: 1 s, as https://cloud.google.com/apis/design/errors says. */
  initialDelayMs: number;
  /** Each base delay is the previous one times this. */
  backoffFactor: number;
  /** The base delay's cap. With jitter a delay can be up to 1.5 times it. */
  maxDelayMs: number;
  /** A number in [0, 1). */
  random: () => number;
  /** Now, as epoch milliseconds. */
  now: () => number;
}

/**
 * The delays between attempts: each is a base delay on an exponential curve
 * plus or minus 50% jitter, so clients don't retry in step. After reset()
 * the next attempt waits nothing; then initialDelayMs, times backoffFactor
 * each time, up to maxDelayMs.
 */
export class ExponentialBackoff {
  #currentBaseMs = 0;
  /** The last attempt, as epoch milliseconds. */
  #lastAttemptTime: number;
  readonly #settings: BackoffSettings;

  constructor(settings: BackoffSettings) {
    this.#settings = settings;
    this.#lastAttemptTime = settings.now();
  }

  /** The next attempt waits nothing; the curve starts over. */
  reset(): void {
    this.#currentBaseMs = 0;
  }

  /** The next attempt waits the most (a 429: the server asks for less load). */
  resetToMax(): void {
    this.#currentBaseMs = this.#settings.maxDelayMs;
  }

  /**
   * How long to wait before the next attempt, and moves the curve on. The
   * time since the last attempt counts toward the delay.
   */
  nextDelayMs(): number {
    const s = this.#settings;
    const desiredDelayWithJitterMs = Math.floor(this.#currentBaseMs + this.#jitterDelayMs());
    // Guard against lastAttemptTime being in the future due to a clock change.
    const delaySoFarMs = Math.max(0, s.now() - this.#lastAttemptTime);
    // Guard against the backoff delay already being past.
    const remainingDelayMs = Math.max(0, desiredDelayWithJitterMs - delaySoFarMs);

    this.#currentBaseMs *= s.backoffFactor;
    if (this.#currentBaseMs < s.initialDelayMs) {
      this.#currentBaseMs = s.initialDelayMs;
    }
    if (this.#currentBaseMs > s.maxDelayMs) {
      this.#currentBaseMs = s.maxDelayMs;
    }
    return remainingDelayMs;
  }

  /** Marks the start of an attempt, once its delay has passed. */
  attempted(): void {
    this.#lastAttemptTime = this.#settings.now();
  }

  /** A random value in [-currentBaseMs/2, currentBaseMs/2). */
  #jitterDelayMs(): number {
    return (this.#settings.random() - 0.5) * this.#currentBaseMs;
  }
}
