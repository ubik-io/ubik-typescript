// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the org types. A line marked @ts-expect-error must fail.
import type { Org, UBIK } from "@ubik-io/ubik";

export async function app(ubik: UBIK): Promise<string> {
  const org: Org.GetOrgResponse = await ubik.org().get();
  const address: Org.Address = org.billing_address;

  // An activation this library doesn't know yet still types as Activation.
  const later: Org.Activation = "SOMETHING_NEW";
  const ready = org.activation === "ACTIVE" && !org.suspended;

  // @ts-expect-error: get() takes no argument; the org is the client's
  await ubik.org().get("other-org");
  // @ts-expect-error: line2 is always sent, as a string
  const noLine2: Org.Address = {
    line1: "1",
    city: "c",
    zone_code: "QC",
    postal_code: "H1H 1H1",
    country_code: "CA",
  };

  const query: Org.ListBillingIdentityQuery = {
    sort: { field_name: "name", is_ascending: true },
  };
  const badQuery: Org.ListBillingIdentityQuery = {
    // @ts-expect-error: the list sorts on the API's fields only
    sort: { field_name: "org_id", is_ascending: true },
  };
  for await (const listed of ubik.billingIdentities().list(query)) {
    const identity: Org.BillingIdentity = await ubik.billingIdentities().get(listed.id);
    void identity.name;
  }
  // @ts-expect-error: only an administrator adds one, in UBIK
  await ubik.billingIdentities().add("Garage Tremblay");

  void [later, ready, noLine2, badQuery];
  return `${org.name} ${address.city} ${org.fax_enabled}`;
}
