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
import { segment } from "../internal/segment.js";
import type { Transport } from "../internal/transport.js";
import { cdrScopes } from "./cdrs.js";
import { RecordingNotReadyError, RecordingUnavailableError } from "./recording-errors.js";
import type { Recording, RecordingDownload } from "./types.js";

const RECORDING_IS = "recording is ";

/**
 * A CDR's recordings and their files. Get it with ubik.recordings(). A recording
 * has a mixdown (every party in one MP3 file: RecordingItem.mixdown_file_id)
 * and one file per channel (RecordingChannel.file_id). The API key needs the
 * right "Call history: Read".
 */
export class Recordings {
  readonly #transport: Transport;

  /** Internal: use ubik.recordings(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * One recording, with its current state. When it is PROCESSED, download_url
   * is a link to its mixdown file, valid 5 minutes. recordingSessionId is a
   * RecordingItem.recording_session_id from ubik.cdrs().get().
   *
   * @throws NotFoundError when the CDR or the recording doesn't exist
   */
  async get(cdrId: string, recordingSessionId: string): Promise<Recording> {
    const transport = this.#transport;
    return transport.request<Recording>({
      method: "GET",
      path: `/api/v1/cdr/${segment(cdrId, "cdrId")}/recording/${segment(recordingSessionId, "recordingSessionId")}`,
      query: { org_id: transport.orgId },
      scopes: cdrScopes(transport.orgId),
    });
  }

  /**
   * A link to the mixdown file, valid 5 minutes.
   *
   * @throws RecordingNotReadyError when the file isn't ready yet
   * @throws RecordingUnavailableError when the recording has no file
   * @throws NotFoundError when the CDR or the file doesn't exist
   */
  getMixdownFileLink(cdrId: string, fileId: string): Promise<RecordingDownload> {
    return this.#getLink("mixdown", cdrId, fileId);
  }

  /**
   * A link to a channel's file, valid 5 minutes.
   *
   * @throws RecordingNotReadyError when the file isn't ready yet
   * @throws RecordingUnavailableError when the recording has no file
   * @throws NotFoundError when the CDR or the file doesn't exist
   */
  getChannelFileLink(cdrId: string, fileId: string): Promise<RecordingDownload> {
    return this.#getLink("channel", cdrId, fileId);
  }

  /**
   * The mixdown file (MP3), from a new link. In Node, save it with
   * `pipeline(Readable.fromWeb(stream), createWriteStream(path))`.
   */
  async downloadMixdownFile(cdrId: string, fileId: string): Promise<ReadableStream<Uint8Array>> {
    const link = await this.getMixdownFileLink(cdrId, fileId);
    return this.#transport.download(link.download_url);
  }

  /** A channel's file, from a new link. */
  async downloadChannelFile(cdrId: string, fileId: string): Promise<ReadableStream<Uint8Array>> {
    const link = await this.getChannelFileLink(cdrId, fileId);
    return this.#transport.download(link.download_url);
  }

  async #getLink(
    kind: "mixdown" | "channel",
    cdrId: string,
    fileId: string,
  ): Promise<RecordingDownload> {
    const transport = this.#transport;
    const path = `/api/v1/cdr/${segment(cdrId, "cdrId")}/recording/dl/${kind}/${segment(fileId, "fileId")}`;
    let link: RecordingDownload | undefined;
    try {
      link = await transport.request<RecordingDownload>({
        method: "GET",
        path,
        query: { org_id: transport.orgId },
        scopes: cdrScopes(transport.orgId),
      });
    } catch (error) {
      throw error instanceof UBIKError && error.statusCode === 409 ? notProcessed(error) : error;
    }
    if (typeof link?.download_url !== "string" || link.download_url === "") {
      throw new UBIKError("The answer has no download_url", 200, "");
    }
    return link;
  }
}

/** The error for a 409, from the API's "recording is <state>". */
function notProcessed(error: UBIKError): UBIKError {
  const state = error.message.startsWith(RECORDING_IS)
    ? error.message.slice(RECORDING_IS.length)
    : "";
  switch (state) {
    case "IN_PROGRESS":
    case "RECORDING_COMPLETE":
      return new RecordingNotReadyError(error.message, error.requestId, state);
    case "FAILED_TOO_MANY_RETRIES":
    case "EXPIRED":
      return new RecordingUnavailableError(error.message, error.requestId, state);
    default:
      return error;
  }
}
