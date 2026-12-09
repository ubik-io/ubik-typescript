// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the phone types. A line marked @ts-expect-error must fail.
import type { Phones, UBIK } from "@ubik-io/ubik";

export async function app(ubik: UBIK): Promise<number> {
  const phones = ubik.phones();

  const found: Phones.PublicListPhoneResponse = await phones.search("Reception");
  const first: Phones.PublicGetPhoneResponse | undefined = found.data[0];

  const query: Phones.ListPhoneQuery = {
    filter: { operation_list: [{ field_name: "user_id", operator: "=", values: ["u1"] }] },
    sort: { field_name: "creation_timestamp_milli", is_ascending: false },
    limit: { nb_per_page: 100, page: 1 },
  };
  const badFilter: Phones.ListPhoneQuery = {
    // @ts-expect-error: the list filters on the API's fields only
    filter: { operation_list: [{ field_name: "type", operator: "=", values: [] }] },
  };
  let count = 0;
  for await (const phone of phones.list(query)) {
    count += phone.description.length;
  }

  const added: Phones.AddPhoneResponse = await phones.add({ description: "Conference room" });
  // @ts-expect-error: the description is required
  const noDescription: Phones.AddPhoneRequest = {};

  // A setting left out or null stays as it is; a { value } sets it.
  const update: Phones.UpdatePhoneRequest = {
    description: { value: "Front desk" },
    internal_caller_id: { value: { anonymous: false, name: "Front desk", number: "200" } },
    address: { value: null },
    user_id: null,
  };
  // @ts-expect-error: a setting is a { value } wrapper, not the bare value
  const bare: Phones.UpdatePhoneRequest = { description: "Front desk" };
  const badCountry: Phones.UpdatePhoneRequest = {
    address: {
      value: {
        line1: "1 Rue Principale",
        city: "Paris",
        zone_code: "75",
        postal_code: "75001",
        // @ts-expect-error: the address is in Canada or the United States
        country_code: "FR",
      },
    },
  };
  const updated: Phones.PublicGetPhoneResponse = await phones.update(added.phone.id, update);
  const registrations: Phones.PublicRegistration[] = updated.registration_list;

  await phones.remove(updated.id);
  void [first, badFilter, noDescription, bare, badCountry, registrations];
  return count;
}
