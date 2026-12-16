// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the music on hold types. A line marked @ts-expect-error must fail.
import type { Moh, UBIK } from "@ubik-io/ubik";

export async function app(ubik: UBIK): Promise<number> {
  const moh = ubik.moh();

  const found: Moh.ListMohResponse = await moh.search("Hold");
  const first: Moh.GetMohResponse | undefined = found.data[0];

  const query: Moh.ListMohQuery = {
    filter: { operation_list: [{ field_name: "description", operator: "=", values: ["Hold"] }] },
    sort: { field_name: "creation_timestamp_milli", is_ascending: false },
    limit: { nb_per_page: 50, page: 1 },
  };
  const badFilter: Moh.ListMohQuery = {
    // @ts-expect-error: the list filters on the API's fields only
    filter: { operation_list: [{ field_name: "filename", operator: "=", values: ["x"] }] },
  };
  let count = 0;
  for await (const item of moh.list(query)) {
    count += item.audio_file_list.length;
  }

  const request: Moh.AddMohRequest = { description: "Support line" };
  // @ts-expect-error: description is required
  const missing: Moh.AddMohRequest = {};
  // @ts-expect-error: the files are given with update()
  const withFiles: Moh.AddMohRequest = { description: "Support line", audio_file_list: [] };
  const added = await moh.add(request);

  const system: Moh.SystemAudioFile[] = await moh.listSystemAudio();
  const update: Moh.DescriptorUpdate = {
    description: null,
    audio_file_list: {
      value: system.map((file, i) => ({
        audio_file: { file_type: "SYSTEM", id: file.id },
        order: i + 1,
      })),
    },
  };
  // @ts-expect-error: a part is a { value } wrapper, not the bare value
  const bare: Moh.DescriptorUpdate = { description: "Support line" };
  const updated: Moh.GetMohResponse = await moh.update(added.id, update);
  const file: Moh.AudioFile | undefined = updated.audio_file_list[0]?.audio_file;
  // A system music this library doesn't know yet is still a Moh.SystemAudioFileID.
  const later: Moh.SystemAudioFileID = "SOMETHING_NEW";

  const wav: ReadableStream<Uint8Array> = await moh.downloadSystemAudio("JAZZ");
  await moh.remove(added.id);
  void [first, badFilter, missing, withFiles, bare, file, later, wav];
  return count;
}
