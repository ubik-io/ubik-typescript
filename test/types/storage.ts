// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the files and audio file types. A line marked @ts-expect-error must fail.
import {
  type Audio,
  FileStatusError,
  type Storage,
  type Subscription,
  type UBIK,
} from "@ubik-io/ubik";

export async function app(ubik: UBIK, content: Uint8Array): Promise<string> {
  // One call: upload, scan, conversion; the id virtual receptionists take.
  const converted: Storage.PublicGetFileResponse = await ubik.audio().upload(content, {
    filename: "Main menu greeting.mp3",
    timeoutMs: 600_000,
    signal: AbortSignal.timeout(600_000),
  });
  const audioFileId: string = converted.id;
  const status: Storage.Status = converted.status;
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
  const request: Storage.AddFileRequest = { filename: "notes.txt", context: "NOTES" };
  // @ts-expect-error: context is required
  const missing: Storage.AddFileRequest = { filename: "notes.txt" };
  const added: Storage.FileDescriptor = await files.add(request);
  const updates: Subscription<Storage.FileUpdate> = await files.subscribe(added.id);
  await files.upload(added.id, content, { signal: new AbortController().signal });
  for await (const update of updates) {
    if (update.file.status === "DONE") {
      break;
    }
  }
  const query: Storage.ListFileQuery = {
    filter: { operation_list: [{ field_name: "id", operator: "=", values: [added.id] }] },
    sort: { field_name: "", is_ascending: false },
  };
  const badQuery: Storage.ListFileQuery = {
    // @ts-expect-error: the list filters on id and org_id only
    filter: { operation_list: [{ field_name: "filename", operator: "=", values: ["x"] }] },
  };
  let count = 0;
  for await (const file of files.list(query)) {
    count += file.size_in_bytes;
  }
  const link: string = (await files.get(added.id)).download_url;
  await files.remove(added.id);

  const conversion: Audio.AddAudioFileResponse = await ubik.audio().add({ file_id: added.id });
  const steps: Subscription<Audio.ConversionUpdate> = await ubik.audio().subscribe(conversion.id);
  for await (const step of steps) {
    const value: Audio.ConversionStatus = step.status;
    if (value === "DONE" || value === "CONVERSION_ERROR") {
      steps.close();
    }
  }
  // A status this library doesn't know yet is still a Storage.Status.
  const later: Storage.Status = "SOMETHING_NEW";
  const fileStatus: Audio.FileStatus = conversion.status;
  void [status, missing, badQuery, link, later, fileStatus, count];
  return audioFileId;
}
