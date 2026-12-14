// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the virtual receptionist types. A line marked @ts-expect-error must fail.
import type { IVR, UBIK } from "@ubik-io/ubik";

export async function app(ubik: UBIK): Promise<number> {
  const ivrs = ubik.ivr();

  const found: IVR.ListIVRResponse = await ivrs.search("Main");
  const first: IVR.GetIVRResponse | undefined = found.data[0];

  const query: IVR.ListIVRQuery = {
    filter: { operation_list: [{ field_name: "description", operator: "=", values: ["Main"] }] },
    sort: { field_name: "creation_timestamp_milli", is_ascending: false },
    limit: { nb_per_page: 50, page: 1 },
  };
  const badFilter: IVR.ListIVRQuery = {
    // @ts-expect-error: the list filters on the API's fields only
    filter: { operation_list: [{ field_name: "language", operator: "=", values: [] }] },
  };
  let count = 0;
  for await (const ivr of ivrs.list(query)) {
    count += ivr.after_audio_file_settings.play_audio_nb_times;
  }

  const request: IVR.AddIVRRequest = {
    description: "Support menu",
    audio_file_id: "9e3c7a1f-5d2b-4c8e-a6f4-2b8d1e7c9a36",
    language: "fr",
  };
  // @ts-expect-error: audio_file_id and language are required
  const missing: IVR.AddIVRRequest = { description: "Support menu" };
  // @ts-expect-error: the language is en or fr
  const badLanguage: IVR.AddIVRRequest = { ...request, language: "de" };
  const added = await ivrs.add(request);

  // A part left out or null stays as it is; a { value } sets a setting; a key
  // sent replaces the stored one.
  const update: IVR.DescriptorUpdate = {
    description: { value: "Main menu" },
    incoming_calls: { four: { type: "VOICEMAIL", destination: added.id }, five: null },
    after_audio_file_settings: { wait_nb_seconds: { value: 5 } },
    general_settings: null,
  };
  // @ts-expect-error: a setting is a { value } wrapper, not the bare value
  const bare: IVR.DescriptorUpdate = { description: "Main menu" };
  const updated: IVR.GetIVRResponse = await ivrs.update(added.id, update);
  const option: IVR.TransferConfig = updated.incoming_calls.zero;
  const extension: IVR.TransferDestinationExtension | null = option.destination_extension;
  // An option type this library doesn't know yet is still a IVR.TransferType.
  const later: IVR.TransferType = "SOMETHING_NEW";
  const language: IVR.Language = updated.language;

  await ivrs.remove(added.id);
  void [first, badFilter, missing, badLanguage, bare, extension, later, language];
  return count;
}
