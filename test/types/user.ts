// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the user types. A line marked @ts-expect-error must fail.
import type { UBIK, Users } from "@ubik-io/ubik";

export async function app(ubik: UBIK): Promise<number> {
  const users = ubik.users();

  const found: Users.ListUserResponse = await users.search("julie");
  const first: Users.GetUserResponse | undefined = found.data[0];

  const query: Users.ListUserQuery = {
    filter: {
      operation_list: [
        { field_name: "last_activity_timestamp_milli", operator: ">=", values: ["0"] },
      ],
    },
    sort: { field_name: "fullname", is_ascending: true },
    limit: { nb_per_page: 100, page: 1 },
  };
  const badFilter: Users.ListUserQuery = {
    // @ts-expect-error: the list filters on the API's fields only
    filter: { operation_list: [{ field_name: "description", operator: "=", values: [] }] },
  };
  let count = 0;
  for await (const user of users.list(query)) {
    count += user.scope_list.length;
  }

  const user: Users.GetUserResponse = await users.get("julie.gagnon@example.com");
  const factors: Users.MFAConfig[] = user.mfa_config_list;
  // A response enum is open: a new factor reads as a string.
  const method: Users.MFAMethod = factors[0]?.method ?? "TOTP";
  const known: string = method;
  const source: Users.PictureSource = user.picture_source;
  const uploaded: boolean = source === "UPLOAD";
  // @ts-expect-error: get takes the email as is, a string
  await users.get({ email: "julie.gagnon@example.com" });

  void [first, badFilter, known, uploaded];
  return count;
}
