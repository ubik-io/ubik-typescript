// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes to give a resource to people and groups. A line marked @ts-expect-error must fail.
import type { UBIK } from "@ubik-io/ubik";

export async function owners(ubik: UBIK, id: string): Promise<void> {
  const group = await ubik.groups().get(id);
  const auth_group_id: string = group.id;
  const timezone = "America/Montreal";
  await ubik
    .extensions()
    .add({ description: "Reception", voicemail_password: "4711", timezone, auth_group_id });
  await ubik.ivr().add({ description: "Menu", audio_file_id: id, language: "en", auth_group_id });
  await ubik.moh().add({ description: "Jazz", auth_group_id });
  await ubik.phones().add({ description: "Desk", auth_group_id });
  // @ts-expect-error: a group is its id
  await ubik.phones().add({ description: "Desk", auth_group_id: 12 });

  const both = {
    owner_email_list: { value: ["amelie@example.com"] },
    owner_auth_group_id_list: { value: [group.id] },
  };
  await ubik.extensions().update(id, { general_settings: both });
  await ubik.ivr().update(id, { general_settings: both });
  await ubik.phoneNumbers().update(id, { general_settings: both });
  await ubik.moh().update(id, both);
  await ubik.phones().update(id, both);
  // @ts-expect-error: a list is sent as { value: [...] }
  await ubik.phones().update(id, { owner_auth_group_id_list: [group.id] });
  // @ts-expect-error: people are their emails
  await ubik.phones().update(id, { owner_email_list: { value: [{ email: "a@example.com" }] } });

  const phone = await ubik.phones().get(id);
  const names: string[] = [
    ...phone.owner_list.map((o) => o.fullname),
    ...phone.owner_auth_group_list.map((g) => g.name),
  ];
  void names;
}
