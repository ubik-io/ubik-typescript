// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the contact types. A line marked @ts-expect-error must fail.
import { type Contacts, NotFoundError, type Subscription, UBIK } from "@ubik-io/ubik";

export async function organization(ubik: UBIK): Promise<void> {
  const contacts = ubik.contacts();
  const found: Contacts.ListContactResponse = await contacts.search("Gagnon");
  const request: Contacts.AddContactRequest = {
    fullname: "Nathalie Roy",
    phone_number_list: [{ phone_number_e164: "+15145550176", description: "Cell" }],
  };
  // @ts-expect-error: the numbers are required
  const missing: Contacts.AddContactRequest = { fullname: "Nathalie Roy" };
  const added: Contacts.Contact = await contacts.add(request);
  const update: Contacts.ContactUpdate = { company_name: { value: "Toitures Roy" } };
  // @ts-expect-error: a field to change is { value }
  const flat: Contacts.ContactUpdate = { company_name: "Toitures Roy" };
  await contacts.update(added.id, update);
  const query: Contacts.ListContactQuery = {
    filter: { operation_list: [{ field_name: "fullname", operator: "=", values: ["Roy"] }] },
    sort: { field_name: "creation_timestamp_milli", is_ascending: false },
  };
  const badQuery: Contacts.ListContactQuery = {
    // @ts-expect-error: the list doesn't filter on org_id
    filter: { operation_list: [{ field_name: "org_id", operator: "=", values: ["x"] }] },
  };
  for await (const contact of contacts.list(query)) {
    const numbers: Contacts.PhoneNumber[] = contact.phone_number_list;
    void numbers;
  }
  await contacts.remove(added.id);
  const page: Contacts.PageWithSeq<Contacts.Contact> = await contacts.list();
  const next: Contacts.PageWithSeq<Contacts.Contact> | null = await page.getNextPage();
  const numbers: (number | undefined)[] = [page.seq, next?.seq];
  void numbers;

  const subscription: Subscription = await contacts.subscribe({
    onUpdate: async (notice: Contacts.ChangeNotice) => {
      const kind: Contacts.ChangeNoticeResourceType = notice.resource_type;
      const action: Contacts.Action = notice.action;
      const seq: number = notice.seq;
      void seq;
      try {
        await contacts.get(notice.id);
      } catch (error) {
        if (!(error instanceof NotFoundError)) {
          throw error;
        }
      }
      void [kind, action];
    },
    onReconnect: () => {},
  });
  // @ts-expect-error: only a person's own socket can follow both
  await contacts.subscribe({ organizationContacts: true, onUpdate() {} });
  // @ts-expect-error: no id: the socket follows the whole organization list
  await contacts.subscribe("c1", { onUpdate() {} });
  subscription.close();
  void [found, missing, flat, badQuery];
}

export async function personal(): Promise<void> {
  const ubik = new UBIK({
    orgId: "org-1",
    authClient: { getAccessToken: async (scopes: string[]) => `person-token-${scopes.length}` },
  });
  const mine: Contacts.PersonalContact = await ubik.personalContacts().add({
    fullname: "Isabelle Lavoie",
    phone_number_list: [{ phone_number_e164: "+14185550158", description: "" }],
  });
  const same: Contacts.ListPersonalContactResponse = await ubik.personalContacts().search("Roy");
  const total: number = same.total;
  void total;
  const email: string = mine.auth_user_email;
  const listQuery: Contacts.ListPersonalContactQuery = {
    sort: { field_name: "fullname", is_ascending: true },
  };
  await ubik.personalContacts().list(listQuery);

  const views = ubik.contactViews();
  const member: Contacts.Member = {
    org_id: "",
    resource_type: "PERSONAL_CONTACT",
    resource_id: mine.id,
  };
  const view: Contacts.ContactView = await views.add({
    description: "Reception",
    member_list: [member],
  });
  for (const each of view.member_list) {
    const details: Contacts.ViewMemberContact | Contacts.ViewMemberExtension | null =
      each.contact ?? each.extension;
    void details;
  }
  await views.update("favorite", { member_list: { value: [member] } });
  // @ts-expect-error: favorite is a boolean
  await views.update(view.id, { favorite: { value: "yes" } });
  const viewQuery: Contacts.ListContactViewQuery = {
    filter: { operation_list: [{ field_name: "favorite", operator: "=", values: ["true"] }] },
  };
  for await (const each of views.list(viewQuery)) {
    void each.description;
  }
  const subscription = await ubik.personalContacts().subscribe({
    onUpdate: (notice) => {
      if (notice.resource_type === "CONTACT_VIEW") {
        void views.get(notice.id);
      }
    },
    organizationContacts: true,
    onSeq: (seqList: Contacts.ListSeq[]) => {
      for (const { resource_type, org_id, seq } of seqList) {
        void [resource_type, org_id, seq];
      }
    },
  });
  subscription.close();
  void email;
}
