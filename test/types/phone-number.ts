// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the phone number types. A line marked @ts-expect-error must fail.
import type { Extensions, PhoneNumbers, UBIK } from "@ubik-io/ubik";

export async function app(ubik: UBIK): Promise<number> {
  const phoneNumbers = ubik.phoneNumbers();

  const found: PhoneNumbers.PublicListPhoneNumberResponse = await phoneNumbers.search("514");
  const first: PhoneNumbers.GetPhoneNumberResponse | undefined = found.data[0];

  const query: PhoneNumbers.ListPhoneNumberQuery = {
    filter: { operation_list: [{ field_name: "status", operator: "=", values: ["ACTIVE"] }] },
    sort: { field_name: "creation_timestamp_milli", is_ascending: false },
    limit: { nb_per_page: 100, page: 1 },
  };
  const badFilter: PhoneNumbers.ListPhoneNumberQuery = {
    // @ts-expect-error: the list filters on the API's fields only
    filter: { operation_list: [{ field_name: "description", operator: "=", values: [] }] },
  };
  let count = 0;
  for await (const number of phoneNumbers.list(query)) {
    count += number.phone_number_e164.length;
  }

  // A part set to null stays as it is; a { value } sets a field.
  const update: PhoneNumbers.DescriptorUpdate = {
    general_settings: { language: { value: "fr" } },
    holidays: null,
  };
  // @ts-expect-error: a field is a { value } wrapper, not the bare value
  const bare: PhoneNumbers.DescriptorUpdate = { general_settings: { language: "fr" } };
  // The extension's update is its own type: a phone number's is not one.
  // @ts-expect-error: fax_settings is a phone number's part, not an extension's
  const crossed: Extensions.DescriptorUpdate = { fax_settings: null };
  const updated = await phoneNumbers.update("id", update);
  const type: PhoneNumbers.PhoneNumberType = updated.type;
  // A status this library doesn't know yet is still a PhoneNumberStatus.
  const later: PhoneNumbers.PhoneNumberStatus = "SOMETHING_NEW";

  const check: PhoneNumbers.ValidateEmergencyAddressRequest = {
    address: {
      line1: "1 Rue Principale",
      line2: "",
      city: "Montréal",
      zone_code: "QC",
      postal_code: "H2X 1Y4",
      country_code: "CA",
    },
  };
  // @ts-expect-error: the address is required
  const noAddress: PhoneNumbers.ValidateEmergencyAddressRequest = {};
  // @ts-expect-error: line2 is always sent, as a string
  const noLine2: PhoneNumbers.Address = {
    line1: "1",
    city: "c",
    zone_code: "QC",
    postal_code: "H1H 1H1",
    country_code: "CA",
  };
  const checked: PhoneNumbers.ValidateEmergencyAddressResponse =
    await phoneNumbers.checkEmergencyAddress(check);

  await phoneNumbers.remove("id");
  void [first, badFilter, bare, crossed, type, later, noAddress, noLine2, checked];
  return count;
}
