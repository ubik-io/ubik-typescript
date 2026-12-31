// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the login account types. A line marked @ts-expect-error must fail.
import type { LoginAccounts, UBIK } from "@ubik-io/ubik";

export async function app(ubik: UBIK): Promise<number> {
  const accounts = ubik.loginAccounts();

  const found: LoginAccounts.ListUserResponse = await accounts.search("julie");
  const first: LoginAccounts.GetUserResponse | undefined = found.data[0];

  const query: LoginAccounts.ListUserQuery = {
    filter: {
      operation_list: [
        { field_name: "last_activity_timestamp_milli", operator: ">=", values: ["0"] },
      ],
    },
    sort: { field_name: "fullname", is_ascending: true },
    limit: { nb_per_page: 100, page: 1 },
  };
  const badFilter: LoginAccounts.ListUserQuery = {
    // @ts-expect-error: the list filters on the API's fields only
    filter: { operation_list: [{ field_name: "description", operator: "=", values: [] }] },
  };
  let count = 0;
  for await (const account of accounts.list(query)) {
    count += account.scope_list.length;
  }

  const account: LoginAccounts.GetUserResponse = await accounts.get("julie.gagnon@example.com");
  const factors: LoginAccounts.MFAConfig[] = account.mfa_config_list;
  // A response enum is open: a new factor reads as a string.
  const method: LoginAccounts.MFAMethod = factors[0]?.method ?? "TOTP";
  const known: string = method;
  const source: LoginAccounts.PictureSource = account.picture_source;
  const uploaded: boolean = source === "UPLOAD";
  // @ts-expect-error: get takes the email as is, a string
  await accounts.get({ email: "julie.gagnon@example.com" });

  void [first, badFilter, known, uploaded];
  return count;
}
