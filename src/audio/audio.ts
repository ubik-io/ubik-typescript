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

import { ConnectionError, type UBIKError } from "../errors.js";
import { normalizeText } from "../internal/normalize-text.js";
import { segment } from "../internal/segment.js";
import {
  askWhy,
  openSubscription,
  pause,
  type SocketSubscription,
  type SubscribeRoute,
  timings,
} from "../internal/subscription.js";
import type { Transport } from "../internal/transport.js";
import { FileStatusError } from "../storage/file-status-error.js";
import {
  addFile,
  subscribeRoute as fileSubscribeRoute,
  getFile,
  Storage,
  withSignal,
} from "../storage/storage.js";
import type { PublicGetFileResponse } from "../storage/types.js";
import type { SubscribeOptions, Subscription } from "../subscription.js";
import type * as Types from "./types.js";
import type { AddAudioFileResponse, ConversionUpdate } from "./types.js";

/** What ubik.audio().add() takes. */
interface AddAudioFileRequest {
  /**
   * The id of the file you uploaded, to convert. A file that is not audio the
   * converter can read ends in CONVERSION_ERROR.
   */
  file_id: string;
}

/** What ubik.audio().upload() takes besides the content. */
interface UploadOptions {
  /**
   * The file's name, e.g. "Main menu greeting.mp3". The converted audio file
   * keeps it, its extension replaced by .wav.
   */
  filename: string;
  /**
   * How long the whole upload may take, conversion included, in
   * milliseconds. Default: Audio.DEFAULT_UPLOAD_TIMEOUT_MS (1 hour).
   */
  timeoutMs?: number;
  /** Cancels the upload, at any step. */
  signal?: AbortSignal;
}

/** The file statuses on the way to DONE; any other but DONE is a failure. */
const FILE_IN_PROGRESS = new Set([
  "WAITING_FOR_UPLOAD",
  "UPLOADING",
  "SCANNING",
  "TRANSFERRING_TO_STORAGE",
]);

/** The conversion's steps on the way to DONE; any other but DONE is a failure. */
const CONVERSION_IN_PROGRESS = new Set([
  "NEW",
  "DOWNLOADING_ORIGINAL",
  "CONVERTING_AUDIO",
  "UPLOADING_CONVERTED",
]);

/** Openings in a row the wait tries after its websocket closed or went silent. */
const REOPEN_ATTEMPTS = 5;

/** Every audio files route needs the member scope only. */
function audioScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`];
}

/**
 * The organization's audio files: convert an uploaded file into an audio
 * file the phone system can play (mono, 48 kHz, 16-bit WAV), and follow the
 * conversion. Get it with ubik.audio(). Every API key can: no right is
 * needed. upload() does it all: upload, scan, conversion.
 */
export class Audio {
  /**
   * The default timeout of upload(), in milliseconds: 1 hour, how long the
   * files service and the audio converter each give a job before they end it
   * in a TIMEOUT_ status themselves.
   */
  static readonly DEFAULT_UPLOAD_TIMEOUT_MS = 3_600_000;

  readonly #transport: Transport;

  /** Internal: use ubik.audio(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Converts a file you uploaded into an audio file the phone system can
   * play. The answer is the converted audio file, WAITING_FOR_UPLOAD until
   * its conversion is DONE (follow it with subscribe()); its id is the
   * audio_file_id virtual receptionists, extensions and phones take. Sending
   * the same file_id again gives the same converted audio file, and retries
   * a conversion that failed for a reason worth retrying (possibly into a
   * new audio file: use the latest answer's id).
   *
   * @throws NotFoundError when no file has this file_id in the organization
   */
  async add(request: AddAudioFileRequest): Promise<AddAudioFileResponse> {
    return addAudioFile(this.#transport, request, undefined);
  }

  /**
   * Opens a websocket that gives each step of an audio file's conversion
   * after it opens (not the step it is at): NEW, DOWNLOADING_ORIGINAL,
   * CONVERTING_AUDIO, UPLOADING_CONVERTED, then DONE or a failure
   * (CONVERSION_ERROR: retrying can't help; the others: send the same file_id
   * to add() again). The socket stays open after the last step: close it.
   *
   * @param id the converted audio file's id, as add() gives it
   * @throws UBIKError 410 when the conversion is already DONE, 500 when it
   *   already failed
   * @throws NotFoundError when no conversion of the organization has this id
   */
  async subscribe(
    id: string,
    options: SubscribeOptions = {},
  ): Promise<Subscription<ConversionUpdate>> {
    const opening = await openSubscription<ConversionUpdate>(
      this.#transport,
      audioSubscribeRoute(this.#transport, id),
      options.signal,
    );
    if (opening.kind === "refused") {
      throw opening.error;
    }
    return opening.subscription;
  }

  /**
   * Uploads an audio file and converts it, in one call: adds the file
   * (context AUDIO_FILE), follows its status, uploads the content, waits for
   * the scan (DONE), converts it, waits for the conversion (DONE), and
   * returns the converted audio file. Its id is the audio_file_id virtual
   * receptionists, extensions and phones take.
   *
   * @param content the file's content, at most about 100 MB
   * @returns the converted audio file, DONE, with its size and download link
   * @throws FileStatusError when the file or its conversion ends in a failure
   *   status (FAILED_ANTIVIRUS, CONVERSION_ERROR…): `status` names it
   * @throws ConnectionError when options.timeoutMs runs out
   * @throws the signal's reason when options.signal aborts
   */
  async upload(content: Uint8Array, options: UploadOptions): Promise<PublicGetFileResponse> {
    if (typeof options?.filename !== "string" || normalizeText(options.filename) === "") {
      throw new Error("filename is required");
    }
    if (!(content instanceof Uint8Array)) {
      throw new Error("content must be a Uint8Array");
    }
    const timeoutMs = options.timeoutMs ?? Audio.DEFAULT_UPLOAD_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error("timeoutMs must be a positive number");
    }
    options.signal?.throwIfAborted();
    const timeout = new AbortController();
    const timedOut = new Error("timed out");
    const timer = setTimeout(() => timeout.abort(timedOut), timeoutMs);
    const signal =
      options.signal === undefined
        ? timeout.signal
        : AbortSignal.any([options.signal, timeout.signal]);
    const progress = { step: "adding the file" };
    try {
      return await this.#upload(content, options.filename, signal, progress);
    } catch (error) {
      if (error === timedOut) {
        throw new ConnectionError(
          `ubik.audio().upload() timed out after ${timeoutMs} ms, ${progress.step}`,
          "",
        );
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async #upload(
    content: Uint8Array,
    filename: string,
    signal: AbortSignal,
    progress: { step: string },
  ): Promise<PublicGetFileResponse> {
    const transport = this.#transport;
    const storage = new Storage(transport);

    // Every request takes the signal: an abort or the timeout stops it at once.
    const file = await addFile(transport, { filename, context: "AUDIO_FILE" }, signal);

    // Opened before the upload: no status is missed.
    progress.step = `following file ${file.id}`;
    const fileStatus = await waitForStatus({
      transport,
      route: fileSubscribeRoute(transport, file.id),
      statusOf: (update: { file?: { status?: unknown } }) => update?.file?.status,
      inProgress: FILE_IN_PROGRESS,
      // 410: DONE or DELETED; 500: failed. The file says which.
      onRefused: async (refusal) => {
        const { status } = await getFile(transport, file.id, signal);
        if (refusal.statusCode === 500 && FILE_IN_PROGRESS.has(status)) {
          throw refusal;
        }
        // The read gave the status (200); a 500's request id stays, to report it.
        return {
          status,
          statusCode: 200,
          requestId: refusal.statusCode === 500 ? refusal.requestId : "",
        };
      },
      signal,
    });
    try {
      progress.step = `uploading file ${file.id}`;
      await storage.upload(file.id, content, { signal });
    } catch (error) {
      fileStatus.close();
      throw error;
    }
    progress.step = `waiting for file ${file.id} to be scanned and stored`;
    const fileEnd = await fileStatus.result;
    if (fileEnd.status !== "DONE") {
      throw new FileStatusError(
        `File ${file.id} ended in ${fileEnd.status}: add it again`,
        fileEnd.status,
        file.id,
        fileEnd.statusCode,
        fileEnd.requestId,
      );
    }

    progress.step = `converting file ${file.id}`;
    const audioFile = await addAudioFile(transport, { file_id: file.id }, signal);
    if (audioFile.status !== "DONE") {
      progress.step = `waiting for the conversion of audio file ${audioFile.id}`;
      const conversion = await waitForStatus({
        transport,
        route: audioSubscribeRoute(transport, audioFile.id),
        statusOf: (update: { status?: unknown }) => update?.status,
        inProgress: CONVERSION_IN_PROGRESS,
        // 410: DONE; 500: failed, without saying how (or a server error).
        onRefused: async (refusal) => ({
          status: refusal.statusCode === 410 ? "DONE" : "",
          statusCode: refusal.statusCode,
          requestId: refusal.requestId,
        }),
        signal,
      });
      const { status, statusCode, requestId } = await conversion.result;
      if (status !== "DONE") {
        throw new FileStatusError(
          status === ""
            ? `The conversion of audio file ${audioFile.id} failed, or the server had an error: send file_id ${file.id} to ubik.audio().add() again`
            : `The conversion of audio file ${audioFile.id} ended in ${status}`,
          status,
          audioFile.id,
          statusCode,
          requestId,
        );
      }
    }

    progress.step = `getting audio file ${audioFile.id}`;
    const converted = await getFile(transport, audioFile.id, signal);
    // A get that answered just as the signal aborted: the file is not given.
    signal.throwIfAborted();
    return converted;
  }
}

/** The audio files subscribe route of a converted audio file. */
function audioSubscribeRoute(transport: Transport, id: string): SubscribeRoute {
  return {
    path: `/api/v1/audio/file/${segment(id, "id")}/subscribe`,
    query: { org_id: transport.orgId },
    scopes: audioScopes(transport.orgId),
  };
}

/**
 * A final status, with the HTTP status that gave it: 101 for a websocket
 * message (the socket's opening), 200 for the file's read after a refusal,
 * the refusal's own (410, 500) for a conversion. requestId: a 500
 * refusal's, else "".
 */
interface FinalStatus {
  status: string;
  statusCode: number;
  requestId: string;
}

/** Adds an audio file. Internal: upload() passes its signal. */
async function addAudioFile(
  transport: Transport,
  request: AddAudioFileRequest,
  signal: AbortSignal | undefined,
): Promise<AddAudioFileResponse> {
  return transport.request<AddAudioFileResponse>(
    withSignal(
      {
        method: "POST",
        path: "/api/v1/audio/file",
        body: { ...request, org_id: transport.orgId },
        scopes: audioScopes(transport.orgId),
      },
      signal,
    ),
  );
}

interface WaitOptions<T> {
  transport: Transport;
  route: SubscribeRoute;
  /** The status a message gives, if any. */
  statusOf: (update: T) => unknown;
  inProgress: Set<string>;
  /** The status a refused opening (410, 500) stands for; throws for any other refusal. */
  onRefused: (refusal: UBIKError) => Promise<FinalStatus>;
  signal: AbortSignal;
}

/**
 * Follows a subscribe route until a final status. Resolves once the first
 * websocket is open (or refused, which already says the status), so the
 * caller can then act: every status from then on is in `result`.
 *
 * Each time a websocket opens, the route is asked again, as a plain GET,
 * where the file is: a status reached between the route's check and the
 * socket's listening (the audio converter checks, then listens) would
 * otherwise never come. A socket that closes or goes silent is opened again.
 * close() closes the socket and any socket still opening: none outlives it.
 */
async function waitForStatus<T>(
  options: WaitOptions<T>,
): Promise<{ result: Promise<FinalStatus>; close(): void }> {
  const { transport, route, signal } = options;
  const refused = async (refusal: UBIKError): Promise<FinalStatus> => {
    if (refusal.statusCode !== 410 && refusal.statusCode !== 500) {
      throw refusal;
    }
    return options.onRefused(refusal);
  };

  const first = await openSubscription<T>(transport, route, signal);
  if (first.kind === "refused") {
    const result = refused(first.error);
    result.catch(() => {});
    return { result, close() {} };
  }
  let current: SocketSubscription<T> = first.subscription;
  // Aborts with the signal, or on close(): stops a pause or an opening, whose
  // socket openSubscription then closes instead of giving it.
  const closing = new AbortController();
  const abortOnClose = { signal: AbortSignal.any([signal, closing.signal]) };
  const result = (async (): Promise<FinalStatus> => {
    let failures = 0;
    for (;;) {
      const subscription = current;
      try {
        // Practically, not strictly, race-free: this GET happens after the
        // 101, but the converter subscribes the socket a moment later
        // (Subscribe() after the upgrade), so a status published between the
        // 101 and Subscribe() is in neither this answer nor the socket. The
        // window is that one step on the server; the job timeout bounds it.
        const refusal = await askWhy(transport, route, signal);
        if (refusal !== undefined) {
          subscription.close();
          return await refused(refusal);
        }
        for await (const update of subscription) {
          failures = 0;
          const status = options.statusOf(update);
          if (typeof status === "string" && !options.inProgress.has(status)) {
            return { status, statusCode: 101, requestId: "" };
          }
        }
        throw new ConnectionError("The websocket closed", "");
      } catch (error) {
        subscription.close();
        if (abortOnClose.signal.aborted || !(error instanceof ConnectionError)) {
          throw signal.aborted ? signal.reason : error;
        }
        failures++;
        if (failures > REOPEN_ATTEMPTS) {
          throw error;
        }
        await pause(timings.reopenDelayMs, abortOnClose.signal);
        const next = await openSubscription<T>(transport, route, abortOnClose.signal);
        if (next.kind === "refused") {
          return refused(next.error);
        }
        current = next.subscription;
      }
    }
  })();
  // Read later: no unhandled rejection while the upload runs.
  result.catch(() => {});
  return {
    result,
    close() {
      closing.abort(new ConnectionError("The wait was closed", ""));
      current.close();
    },
  };
}

/**
 * The audio file types, as Audio.<type>: what the methods take and give, as
 * the API names them.
 */
export declare namespace Audio {
  export type { AddAudioFileRequest, UploadOptions };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/audio-files.yaml: its types,
// as Audio.<type>. Do not edit: run `npm run generate`.
export declare namespace Audio {
  export type FileStatus = Types.FileStatus;
  export type ConversionStatus = Types.ConversionStatus;
  export type AddAudioFileResponse = Types.AddAudioFileResponse;
  export type ConversionUpdate = Types.ConversionUpdate;
  export type OriginalFile = Types.OriginalFile;
}
// generate-types:namespace:end
