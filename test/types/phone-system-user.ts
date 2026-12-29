// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the phone system user types. A line marked @ts-expect-error must fail.
import type { PhoneSystemUsers, UBIK, Users } from "@ubik-io/ubik";

export async function app(ubik: UBIK): Promise<number> {
  const users = ubik.phoneSystemUsers();

  const found: PhoneSystemUsers.ListUserResponse = await users.search("Julie");
  const first: PhoneSystemUsers.GetUserResponse | undefined = found.data[0];

  const query: PhoneSystemUsers.ListUserQuery = {
    filter: {
      operation_list: [{ field_name: "billing_identity_id", operator: "=", values: [""] }],
    },
    sort: { field_name: "fullname", is_ascending: true },
    limit: { nb_per_page: 100, page: 1 },
  };
  const badFilter: PhoneSystemUsers.ListUserQuery = {
    // @ts-expect-error: the list filters on the API's fields only
    filter: { operation_list: [{ field_name: "email", operator: "=", values: [] }] },
  };
  let count = 0;
  for await (const user of users.list(query)) {
    // @ts-expect-error: a user may have no billing identity
    count += user.billing_identity.name.length;
    count += user.billing_identity?.name.length ?? 0;
  }

  const user: PhoneSystemUsers.GetUserResponse = await users.get("u1");
  const account: PhoneSystemUsers.GetUserResponseAuthUser | null = user.auth_user;
  const identity: PhoneSystemUsers.GetUserResponseBillingIdentity | null = user.billing_identity;
  // @ts-expect-error: a phone system user isn't a login account
  const login: Users.GetUserResponse = user;

  void [first, badFilter, account, identity, login];
  return count;
}
