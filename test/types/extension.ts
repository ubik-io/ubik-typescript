// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the extension types. A line marked @ts-expect-error must fail.
import type {
  AddExtensionRequest,
  DescriptorUpdate,
  GetExtensionResponse,
  HolidayType,
  ListExtensionQuery,
  ListExtensionResponse,
  UBIK,
} from "@ubik-io/ubik";

export async function app(ubik: UBIK): Promise<number> {
  const extensions = ubik.extensions();

  const found: ListExtensionResponse = await extensions.search("Reception");
  const first: GetExtensionResponse | undefined = found.data[0];

  const query: ListExtensionQuery = {
    filter: { operation_list: [{ field_name: "number", operator: ">=", values: ["200"] }] },
    sort: { field_name: "description", is_ascending: true },
    limit: { nb_per_page: 50, page: 1 },
  };
  const badFilter: ListExtensionQuery = {
    // @ts-expect-error: the list filters on the API's fields only
    filter: { operation_list: [{ field_name: "timezone", operator: "=", values: [] }] },
  };
  let count = 0;
  for await (const extension of extensions.list(query)) {
    count += extension.number;
  }

  const request: AddExtensionRequest = {
    number: 202,
    description: "Support",
    voicemail_password: "4826",
    timezone: "America/Montreal",
  };
  // @ts-expect-error: description, voicemail_password and timezone are required
  const missing: AddExtensionRequest = { number: 203 };
  const added = await extensions.add(request);

  // A part set to null stays as it is; a { value } sets a field.
  const update: DescriptorUpdate = {
    description: { value: "Support" },
    general_settings: { timezone: { value: "America/Toronto" } },
    holidays: null,
  };
  // @ts-expect-error: a field is a { value } wrapper, not the bare value
  const bare: DescriptorUpdate = { description: "Support" };
  const updated: GetExtensionResponse = await extensions.update(added.id, update);
  const kind: HolidayType | undefined = updated.holidays.holiday_list[0]?.type;
  // A holiday type this library doesn't know yet is still a HolidayType.
  const later: HolidayType = "SOMETHING_NEW";

  await extensions.remove(added.id);
  void [first, badFilter, missing, bare, kind, later];
  return count;
}
