// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the user types. A line marked @ts-expect-error must fail.
import type { LoginAccounts, UBIK, Users } from "@ubik-io/ubik";

export async function app(ubik: UBIK): Promise<number> {
  const users = ubik.users();

  const found: Users.ListUserResponse = await users.search("Julie");
  const first: Users.GetUserResponse | undefined = found.data[0];

  const query: Users.ListUserQuery = {
    filter: {
      operation_list: [{ field_name: "billing_identity_id", operator: "=", values: [""] }],
    },
    sort: { field_name: "fullname", is_ascending: true },
    limit: { nb_per_page: 100, page: 1 },
  };
  const badFilter: Users.ListUserQuery = {
    // @ts-expect-error: the list filters on the API's fields only
    filter: { operation_list: [{ field_name: "email", operator: "=", values: [] }] },
  };
  let count = 0;
  for await (const user of users.list(query)) {
    // @ts-expect-error: a user may have no billing identity
    count += user.billing_identity.name.length;
    count += user.billing_identity?.name.length ?? 0;
  }

  const user: Users.GetUserResponse = await users.get("u1");
  const account: Users.GetUserResponseAuthUser | null = user.auth_user;
  const identity: Users.GetUserResponseBillingIdentity | null = user.billing_identity;
  // Code written when users() was the login accounts doesn't compile.
  // @ts-expect-error: the login account's email is auth_user.email
  user.email;
  // @ts-expect-error: a login account's rights aren't a user's
  user.scope_list;
  // @ts-expect-error: a user isn't a login account
  const login: LoginAccounts.GetUserResponse = user;

  void [first, badFilter, account, identity, login];
  return count;
}
