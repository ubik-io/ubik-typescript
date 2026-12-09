// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the extension types. A line marked @ts-expect-error must fail.
import type { Extensions, UBIK } from "@ubik-io/ubik";

export async function app(ubik: UBIK): Promise<number> {
  const extensions = ubik.extensions();

  const found: Extensions.ListExtensionResponse = await extensions.search("Reception");
  const first: Extensions.GetExtensionResponse | undefined = found.data[0];

  const query: Extensions.ListExtensionQuery = {
    filter: { operation_list: [{ field_name: "number", operator: ">=", values: ["200"] }] },
    sort: { field_name: "description", is_ascending: true },
    limit: { nb_per_page: 50, page: 1 },
  };
  const badFilter: Extensions.ListExtensionQuery = {
    // @ts-expect-error: the list filters on the API's fields only
    filter: { operation_list: [{ field_name: "timezone", operator: "=", values: [] }] },
  };
  let count = 0;
  for await (const extension of extensions.list(query)) {
    count += extension.number;
  }

  const request: Extensions.AddExtensionRequest = {
    number: 202,
    description: "Support",
    voicemail_password: "4826",
    timezone: "America/Montreal",
  };
  // @ts-expect-error: description, voicemail_password and timezone are required
  const missing: Extensions.AddExtensionRequest = { number: 203 };
  const added = await extensions.add(request);

  // A part set to null stays as it is; a { value } sets a field.
  const update: Extensions.DescriptorUpdate = {
    description: { value: "Support" },
    general_settings: { timezone: { value: "America/Toronto" } },
    holidays: null,
  };
  // @ts-expect-error: a field is a { value } wrapper, not the bare value
  const bare: Extensions.DescriptorUpdate = { description: "Support" };
  const updated: Extensions.GetExtensionResponse = await extensions.update(added.id, update);
  const kind: Extensions.HolidayType | undefined = updated.holidays.holiday_list[0]?.type;
  // A holiday type this library doesn't know yet is still a Extensions.HolidayType.
  const later: Extensions.HolidayType = "SOMETHING_NEW";

  await extensions.remove(added.id);
  void [first, badFilter, missing, bare, kind, later];
  return count;
}
