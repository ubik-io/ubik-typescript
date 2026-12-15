// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the files and audio file types. A line marked @ts-expect-error must fail.
import {
  type AudioFiles,
  FileStatusError,
  type FileStorage,
  type Subscription,
  UBIK,
  type UBIKError,
  type WebSocketClient,
} from "@ubik-io/ubik";

// Websockets: Node's by default; a page passes the browser's (the DOM type).
export const inPage = new UBIK({
  orgId: "org-1",
  authClient: { getAccessToken: async () => "token" },
  webSocketClient: UBIK.createBrowserWebSocketClient(WebSocket),
});
export const plugged: WebSocketClient = {
  open: (request) => new WebSocket(`${request.url}`),
};
export const nodeClient: WebSocketClient = UBIK.createNodeWebSocketClient();

export async function app(ubik: UBIK, content: Uint8Array): Promise<string> {
  // One call: upload, scan, conversion; the id virtual receptionists take.
  const converted: FileStorage.PublicGetFileResponse = await ubik.audio().upload(content, {
    filename: "Main menu greeting.mp3",
    timeoutMs: 600_000,
    signal: AbortSignal.timeout(600_000),
  });
  const audioFileId: string = converted.id;
  const status: FileStorage.Status = converted.status;
  // @ts-expect-error: the filename is required
  await ubik.audio().upload(content, {});
  // @ts-expect-error: the content is bytes
  await ubik.audio().upload("greeting", { filename: "x.mp3" });

  try {
    await ubik.audio().upload(content, { filename: "x.mp3" });
  } catch (error) {
    if (error instanceof FileStatusError) {
      const failed: string = error.status;
      const fileId: string = error.fileId;
      void [failed, fileId];
    }
  }

  // The routes one by one.
  const files = ubik.storage();
  const request: FileStorage.AddFileRequest = { filename: "notes.txt", context: "NOTES" };
  // @ts-expect-error: context is required
  const missing: FileStorage.AddFileRequest = { filename: "notes.txt" };
  const added: FileStorage.FileDescriptor = await files.add(request);
  const updates: Subscription = await files.subscribe(added.id, {
    onUpdate: (update: FileStorage.FileUpdate) => {
      if (update.file.status === "DONE") {
        updates.close();
      }
    },
    onReconnect: () => {},
    onError: (error: UBIKError) => void error.statusCode,
    signal: new AbortController().signal,
  });
  // @ts-expect-error: onUpdate is required
  await files.subscribe(added.id, {});
  // @ts-expect-error: there's nothing to iterate: updates come to onUpdate
  for await (const _ of updates) {
  }
  await files.upload(added.id, content, { signal: new AbortController().signal });
  const query: FileStorage.ListFileQuery = {
    filter: { operation_list: [{ field_name: "id", operator: "=", values: [added.id] }] },
    sort: { field_name: "", is_ascending: false },
  };
  const badQuery: FileStorage.ListFileQuery = {
    // @ts-expect-error: the list filters on id and org_id only
    filter: { operation_list: [{ field_name: "filename", operator: "=", values: ["x"] }] },
  };
  let count = 0;
  for await (const file of files.list(query)) {
    count += file.size_in_bytes;
  }
  const link: string = (await files.get(added.id)).download_url;
  await files.remove(added.id);

  const conversion: AudioFiles.AddAudioFileResponse = await ubik.audio().add({ file_id: added.id });
  const steps: Subscription = await ubik.audio().subscribe(conversion.id, {
    onUpdate: (step) => {
      const value: AudioFiles.ConversionStatus = step.status;
      if (value === "DONE" || value === "CONVERSION_ERROR") {
        steps.close();
      }
    },
  });
  // A status this library doesn't know yet is still a FileStorage.Status.
  const later: FileStorage.Status = "SOMETHING_NEW";
  const fileStatus: AudioFiles.Status = conversion.status;
  void [status, missing, badQuery, link, later, fileStatus, count];
  return audioFileId;
}
