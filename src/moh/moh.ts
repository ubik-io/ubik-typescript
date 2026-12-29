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

import { normalizeText } from "../internal/normalize-text.js";
import { listPages } from "../internal/pages.js";
import { segment } from "../internal/segment.js";
import { FILE_TIMEOUT_MS, type Transport } from "../internal/transport.js";
import type { ListQuery, PagePromise } from "../list.js";
import type * as Types from "./types.js";
import type {
  DescriptorUpdate,
  GetMohResponse,
  ListMohResponse,
  MohFieldName,
  SystemAudioFile,
} from "./types.js";

/** What ubik.moh().add() takes. */
interface AddMohRequest {
  /**
   * The music on hold's description, shown as its name. Spaces at both ends
   * and control characters are removed.
   */
  description: string;
  /**
   * The id of the group that will own the music on hold (ubik.groups()). Absent or
   * empty, no group owns it.
   */
  auth_group_id?: string;
}

/**
 * What ubik.moh().list() takes: the filters, the order and the page. Every
 * part is optional: every music on hold, by description, 100 per page (the
 * most), page 1.
 */
type ListMohQuery = ListQuery<MohFieldName>;

/** The scopes to read music on hold, the system music included. */
function mohReadScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`];
}

/** The scopes to add, update or remove a music on hold. */
function mohWriteScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`, `moh:${orgId}:rw`];
}

/**
 * The organization's music on hold, and the system music UBIK provides. Get it
 * with ubik.moh(). Reading needs no right: every API key can. Adding, updating
 * and removing need the right "Music on hold: Read / Write".
 */
export class Moh {
  readonly #transport: Transport;

  /** Internal: use ubik.moh(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * Searches the music on hold by text, as typed in a search box: the first
   * 100 matches, and how many match in all. To go through every music on
   * hold, use list(). A change appears in the search shortly after.
   *
   * @param q the text to search for; spaces at both ends and control
   *   characters are ignored
   */
  async search(q: string): Promise<ListMohResponse> {
    if (typeof q !== "string" || normalizeText(q) === "") {
      throw new Error("q is required");
    }
    const transport = this.#transport;
    return transport.request<ListMohResponse>({
      method: "GET",
      path: "/api/v1/moh/class/search",
      query: { org_id: transport.orgId, q },
      scopes: mohReadScopes(transport.orgId),
    });
  }

  /**
   * The organization's music on hold, by description unless query.sort says
   * otherwise. The default one, with the id "default", is listed too. Returns
   * the first page; `for await` walks every page.
   */
  list(query: ListMohQuery = {}): PagePromise<GetMohResponse> {
    const transport = this.#transport;
    return listPages<GetMohResponse>(async (list_query) => {
      const answer = await transport.request<ListMohResponse>({
        method: "POST",
        path: "/api/v1/moh/class/list",
        body: { org_id: transport.orgId, list_query },
        scopes: mohReadScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total };
    }, query);
  }

  /**
   * One music on hold: its description and its audio files, in the order they
   * play.
   *
   * @param id its id, or "default" for the organization's default one
   * @throws NotFoundError when the music on hold doesn't exist in the
   *   organization
   */
  async get(id: string): Promise<GetMohResponse> {
    const transport = this.#transport;
    return transport.request<GetMohResponse>({
      method: "GET",
      path: `/api/v1/moh/class/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: mohReadScopes(transport.orgId),
    });
  }

  /**
   * Adds a music on hold, with no audio file: give it its files with
   * update().
   *
   * @returns the music on hold, as added
   */
  async add(request: AddMohRequest): Promise<GetMohResponse> {
    const transport = this.#transport;
    return transport.request<GetMohResponse>({
      method: "POST",
      path: "/api/v1/moh/class",
      body: { ...request, org_id: transport.orgId },
      scopes: mohWriteScopes(transport.orgId),
    });
  }

  /**
   * Changes a music on hold's description, its audio files, or both. Send
   * only the parts to change: a part left out or null stays as it is.
   * audio_file_list replaces the whole list: send every file to keep, not
   * only the new ones; an empty list takes them all out. The audio files
   * themselves are not removed.
   *
   * A file is one of yours (CUSTOM: the id ubik.audio().upload() gives) or one
   * of listSystemAudio() (SYSTEM). The default one can't be renamed; its audio
   * files can change.
   *
   * @param id its id, or "default" for the organization's default one
   * @returns the music on hold, as updated
   * @throws NotFoundError when the music on hold doesn't exist in the
   *   organization
   */
  async update(id: string, update: DescriptorUpdate): Promise<GetMohResponse> {
    const transport = this.#transport;
    return transport.request<GetMohResponse>({
      method: "PATCH",
      path: `/api/v1/moh/class/${segment(id, "id")}`,
      body: { org_id: transport.orgId, update },
      scopes: mohWriteScopes(transport.orgId),
    });
  }

  /**
   * Removes a music on hold. It can't be undone. The phones that use it
   * switch to the organization's default one shortly after, which has no audio
   * file until you give it some. The default one can't be removed. The audio
   * files of the removed one are kept.
   *
   * @throws NotFoundError when the music on hold doesn't exist in the
   *   organization
   */
  async remove(id: string): Promise<void> {
    const transport = this.#transport;
    await transport.request<null>({
      method: "DELETE",
      path: `/api/v1/moh/class/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: mohWriteScopes(transport.orgId),
    });
  }

  /**
   * The system music: what UBIK provides, ready to use in any music on hold
   * (send its id with the file_type SYSTEM in update()). It is the same for
   * every organization.
   */
  async listSystemAudio(): Promise<SystemAudioFile[]> {
    const transport = this.#transport;
    return transport.request<SystemAudioFile[]>({
      method: "GET",
      path: "/api/v1/moh/system-audio",
      query: { org_id: transport.orgId },
      scopes: mohReadScopes(transport.orgId),
    });
  }

  /**
   * One system music file, a WAV of 9 to 22 MB, to listen to it. In Node, save
   * it with `pipeline(Readable.fromWeb(stream), createWriteStream(path))`. If
   * the connection drops while you read it, the stream fails with the
   * connection's error, not a UBIKError.
   *
   * @param id its id, from listSystemAudio()
   * @throws NotFoundError when there is no system music with this id
   */
  async downloadSystemAudio(id: string): Promise<ReadableStream<Uint8Array>> {
    const transport = this.#transport;
    return transport.requestFile({
      method: "GET",
      path: `/api/v1/moh/system-audio/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      headers: { Accept: "audio/wav" },
      scopes: mohReadScopes(transport.orgId),
      timeoutMs: FILE_TIMEOUT_MS,
    });
  }
}

/**
 * The music on hold types, as Moh.<type>: what the methods take and give, as
 * the API names them.
 */
export declare namespace Moh {
  export type { AddMohRequest, ListMohQuery };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/music-on-hold.yaml: its types,
// as Moh.<type>. Do not edit: run `npm run generate`.
export declare namespace Moh {
  export type MohFieldName = Types.MohFieldName;
  export type AudioFileType = Types.AudioFileType;
  export type SystemAudioFileID = Types.SystemAudioFileID;
  export type ListMohResponse = Types.ListMohResponse;
  export type DescriptorUpdate = Types.DescriptorUpdate;
  export type OrderedFileUpdate = Types.OrderedFileUpdate;
  export type AudioFileUpdate = Types.AudioFileUpdate;
  export type GetMohResponse = Types.GetMohResponse;
  export type Owner = Types.Owner;
  export type OwnerAuthGroup = Types.OwnerAuthGroup;
  export type OrderedFile = Types.OrderedFile;
  export type AudioFile = Types.AudioFile;
  export type SystemAudioFile = Types.SystemAudioFile;
}
// generate-types:namespace:end
