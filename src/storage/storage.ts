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

import { type ListAnswer, listPages } from "../internal/pages.js";
import { segment } from "../internal/segment.js";
import { openSubscription, type SubscribeRoute } from "../internal/subscription.js";
import { type ApiRequest, FILE_TIMEOUT_MS, type Transport } from "../internal/transport.js";
import type { ListQuery, PagePromise } from "../list.js";
import type { SubscribeOptions, Subscription } from "../subscription.js";
import type * as Types from "./types.js";
import type { FileDescriptor, FileFieldName, PublicGetFileResponse } from "./types.js";

/** What ubik.storage().add() takes. */
interface AddFileRequest {
  /**
   * The file's name, as the download gives it. Spaces at both ends and
   * control characters are removed.
   */
  filename: string;
  /**
   * What the file is for, a word of your choice kept as written (AUDIO_FILE
   * for an audio file, for example), without / or \ or "..".
   */
  context: string;
  /**
   * The scopes whose holders may also get and remove the file, each
   * resource:{org_id}:action (action r or rw) of your organization.
   * login:{org_id}:rw is always added.
   */
  share_with_scope_list?: string[] | null;
  /** Up to 10 user ids of your organization, kept with the file. Each must exist. */
  share_with_user_id_list?: string[] | null;
  /** Free text of your choice, kept with the file. */
  metadata?: string;
}

/**
 * What ubik.storage().list() takes: the filters, the order and the page.
 * Every part is optional: every file, by id ascending, 100 per page (the
 * most), page 1.
 */
type ListFileQuery = ListQuery<FileFieldName>;

/** What ubik.storage().subscribe() gives: a new status of the file. */
interface FileUpdate {
  /** The id of the request that changed the file. */
  request_id: string;
  /** Who changed it. */
  issuer_email: string;
  /** The file, as list() gives it, with its new status. */
  file: FileDescriptor;
}

/** What ubik.storage().upload() takes besides the content. */
interface UploadOptions {
  /** Cancels the upload. */
  signal?: AbortSignal;
}

/** The most an upload request may hold, multipart envelope included: 100 MB. */
const UPLOAD_LIMIT_BYTES = 104_857_600;

/** Every files route needs the member scope only. */
function fileScopes(orgId: string): string[] {
  return [`login:${orgId}:rw`];
}

/**
 * The organization's files: add one, upload its content, follow its status,
 * get its download link, list and remove. Get it with ubik.storage(). Every
 * API key can: no right is needed. To make a greeting or an announcement, use
 * ubik.audio().upload(), which does it all and converts the file.
 */
export class Storage {
  /** The most an upload request may hold, multipart envelope included, in bytes: 100 MB. */
  static readonly UPLOAD_LIMIT_BYTES = UPLOAD_LIMIT_BYTES;

  readonly #transport: Transport;

  /** Internal: use ubik.storage(). */
  constructor(transport: Transport) {
    this.#transport = transport;
  }

  /**
   * The organization's files, whoever added them, in every status, by id
   * ascending unless query.sort says otherwise. Returns the first page; `for
   * await` walks every page.
   */
  list(query: ListFileQuery = {}): PagePromise<FileDescriptor> {
    const transport = this.#transport;
    return listPages<FileDescriptor>(async (list_query) => {
      const answer = await transport.request<ListAnswer<FileDescriptor>>({
        method: "POST",
        path: "/api/v1/storage/file/list",
        body: { org_id: transport.orgId, list_query },
        scopes: fileScopes(transport.orgId),
      });
      return { data: answer.data, total: answer.total };
    }, query);
  }

  /**
   * Adds a file, waiting for its content (WAITING_FOR_UPLOAD): open
   * subscribe() next, then send the content with upload(). The file belongs
   * to the API key, and is shared with every member of the organization.
   *
   * @returns the file, WAITING_FOR_UPLOAD
   * @throws NotFoundError when a user of share_with_user_id_list isn't in the
   *   organization
   */
  async add(request: AddFileRequest): Promise<FileDescriptor> {
    return addFile(this.#transport, request, undefined);
  }

  /**
   * A file, with a link to download its content. The link works for 5
   * minutes, and only once the file is DONE.
   *
   * @throws NotFoundError when the file doesn't exist in the organization, or
   *   isn't shared with the API key
   */
  async get(id: string): Promise<PublicGetFileResponse> {
    return getFile(this.#transport, id, undefined);
  }

  /**
   * Removes a DONE file: its content is erased and its status becomes
   * DELETED. It can't be undone.
   *
   * @throws NotFoundError when the file doesn't exist in the organization,
   *   isn't DONE, or isn't shared with the API key
   */
  async remove(id: string): Promise<void> {
    const transport = this.#transport;
    await transport.request<null>({
      method: "DELETE",
      path: `/api/v1/storage/file/${segment(id, "id")}`,
      query: { org_id: transport.orgId },
      scopes: fileScopes(transport.orgId),
    });
  }

  /**
   * Sends the content of a file added with add(). A file takes one upload,
   * while it is WAITING_FOR_UPLOAD. Once received the file is SCANNING: its
   * content is scanned for viruses, then stored; follow it with subscribe().
   * The request, multipart envelope included, is at most 100 MB
   * (Storage.UPLOAD_LIMIT_BYTES) and has 10 minutes.
   *
   * @throws Error when the content is over the limit, before anything is sent
   * @throws UBIKError 400 when the file isn't WAITING_FOR_UPLOAD; 413 or 503
   *   leave the file INTERNAL_ERROR: add it again
   * @throws NotFoundError when the file doesn't exist in the organization
   */
  async upload(id: string, content: Uint8Array, options: UploadOptions = {}): Promise<void> {
    const transport = this.#transport;
    segment(id, "id");
    if (!(content instanceof Uint8Array)) {
      throw new Error("content must be a Uint8Array");
    }
    const { type, bytes } = multipart(content);
    if (bytes.length > UPLOAD_LIMIT_BYTES) {
      throw new Error(
        `The upload is ${bytes.length} bytes, multipart envelope included: the limit is ${UPLOAD_LIMIT_BYTES}`,
      );
    }
    await transport.request<unknown>(
      withSignal(
        {
          method: "POST",
          path: "/api/v1/storage/upload",
          headers: { FileID: id, OrgID: transport.orgId },
          content: { type, bytes },
          scopes: fileScopes(transport.orgId),
          timeoutMs: FILE_TIMEOUT_MS,
        },
        options.signal,
      ),
    );
  }

  /**
   * Opens a websocket that gives each new status of a file while it is
   * uploaded, scanned and stored. Open it after add() and before upload(),
   * so no status is missed. DONE is the success; INTERNAL_ERROR, the TIMEOUT_
   * statuses, FAILED_ANTIVIRUS, FAILED_STORAGE_UPLOAD and
   * SERVER_SHUTDOWN_WHILE_PROCESSING are failures (add the file again). The
   * socket stays open after a final status: close it.
   *
   * @throws UBIKError 410 when the file is already DONE or DELETED (read it
   *   with get()), 500 when it already failed
   * @throws NotFoundError when the file doesn't exist in the organization
   */
  async subscribe(id: string, options: SubscribeOptions = {}): Promise<Subscription<FileUpdate>> {
    const opening = await openSubscription<FileUpdate>(
      this.#transport,
      subscribeRoute(this.#transport, id),
      options.signal,
    );
    if (opening.kind === "refused") {
      throw opening.error;
    }
    return opening.subscription;
  }
}

/** Adds a file. Internal: ubik.audio().upload() passes its signal. */
export async function addFile(
  transport: Transport,
  request: AddFileRequest,
  signal: AbortSignal | undefined,
): Promise<FileDescriptor> {
  return transport.request<FileDescriptor>(
    withSignal(
      {
        method: "POST",
        path: "/api/v1/storage/file",
        body: { ...request, org_id: transport.orgId },
        scopes: fileScopes(transport.orgId),
      },
      signal,
    ),
  );
}

/** Gets a file. Internal: ubik.audio().upload() passes its signal. */
export async function getFile(
  transport: Transport,
  id: string,
  signal: AbortSignal | undefined,
): Promise<PublicGetFileResponse> {
  return transport.request<PublicGetFileResponse>(
    withSignal(
      {
        method: "GET",
        path: `/api/v1/storage/file/${segment(id, "id")}`,
        query: { org_id: transport.orgId },
        scopes: fileScopes(transport.orgId),
      },
      signal,
    ),
  );
}

/** The request, with the signal when there is one. */
export function withSignal(request: ApiRequest, signal: AbortSignal | undefined): ApiRequest {
  return signal === undefined ? request : { ...request, signal };
}

/** The files subscribe route of a file. Internal: ubik.audio().upload() uses it too. */
export function subscribeRoute(transport: Transport, id: string): SubscribeRoute {
  return {
    path: `/api/v1/storage/file/${segment(id, "id")}/subscribe`,
    query: { org_id: transport.orgId },
    scopes: fileScopes(transport.orgId),
  };
}

/** The upload body: one part, named file. */
function multipart(content: Uint8Array): { type: string; bytes: Uint8Array } {
  const boundary = `ubik-${crypto.randomUUID()}`;
  const encoder = new TextEncoder();
  const head = encoder.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="file"\r\nContent-Type: application/octet-stream\r\n\r\n`,
  );
  const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
  const bytes = new Uint8Array(head.length + content.length + tail.length);
  bytes.set(head, 0);
  bytes.set(content, head.length);
  bytes.set(tail, head.length + content.length);
  return { type: `multipart/form-data; boundary=${boundary}`, bytes };
}

/**
 * The files types, as Storage.<type>: what the methods take and give, as the
 * API names them.
 */
export declare namespace Storage {
  export type { AddFileRequest, FileUpdate, ListFileQuery, UploadOptions };
}

// generate-types:namespace:start
// Generated by scripts/generate-types.js from test/openapi/files.yaml: its types,
// as Storage.<type>. Do not edit: run `npm run generate`.
export declare namespace Storage {
  export type FileFieldName = Types.FileFieldName;
  export type Status = Types.Status;
  export type PublicGetFileResponse = Types.PublicGetFileResponse;
  export type FileDescriptor = Types.FileDescriptor;
}
// generate-types:namespace:end
