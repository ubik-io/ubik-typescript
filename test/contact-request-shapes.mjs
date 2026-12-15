// Every request body shape the contacts modules can send: the default
// list_query, a page, each sort field, each filter operator on each field,
// add and update with each field, an empty update, and view members of each
// type, for ubik.contacts(), ubik.personalContacts() and ubik.contactViews().
// test/contact-request-goldens.test.mjs sends each one through the SDK and
// compares the request with its golden in test/requests/contacts/.
export const ORG = "7d1f3a5c-2b4e-4f6a-8c9d-0e1f2a3b4c5d";
export const ID = "4e7b2d9a-1c5f-4a8e-b3d6-9f2a7c1e5b48";
const EXTENSION_ID = "5b2e8c1d-4f7a-4e3b-9d6c-1a8f3e7b2c94";
const CONTACT_ID = "a3f9c6e1-8b2d-4f7a-9e5c-2d8b4a1f6c37";
const PERSONAL_ID = "6c1e8f3b-5a9d-4e2c-8b7f-3a6d9e2c1f54";

const OPERATORS = { "=": "eq", "!=": "ne", ">": "gt", ">=": "gte", "<": "lt", "<=": "lte" };
const CONTACT_FIELDS = ["id", "fullname", "company_name", "creation_timestamp_milli"];
const VIEW_FIELDS = ["id", "description", "favorite", "creation_timestamp_milli"];

/** A filter value the service takes for the field. */
function sample(field) {
  switch (field) {
    case "creation_timestamp_milli":
      return "1793628900000";
    case "favorite":
      return "true";
    case "id":
      return ID;
    default:
      return "Roy";
  }
}

/** The list queries: none, a page, the default sort descending, each sort field, each filter. */
function listQueries(fields) {
  const queries = [
    ["default", undefined],
    ["page", { limit: { nb_per_page: 1, page: 3 } }],
    ["sort-default-descending", { sort: { field_name: "", is_ascending: false } }],
    ...fields.map((field) => [
      `sort-${field}`,
      { sort: { field_name: field, is_ascending: true } },
    ]),
  ];
  for (const field of fields) {
    for (const [operator, name] of Object.entries(OPERATORS)) {
      queries.push([
        `filter-${field}-${name}`,
        {
          filter: { operation_list: [{ field_name: field, operator, values: [sample(field)] }] },
        },
      ]);
    }
  }
  queries.push([
    "filter-two-values-sort-page",
    {
      filter: {
        operation_list: [{ field_name: fields[1], operator: "=", values: ["Roy", "Tremblay"] }],
      },
      sort: { field_name: fields[1], is_ascending: false },
      limit: { nb_per_page: 50, page: 2 },
    },
  ]);
  return queries;
}

const PHONES = [
  { phone_number_e164: "+15145550176", description: "Cell" },
  { phone_number_e164: "+14505550187", description: "" },
];
const ADDS = [
  ["required", { fullname: "Nathalie Roy", phone_number_list: PHONES.slice(0, 1) }],
  [
    "every-field",
    { fullname: "Nathalie Roy", company_name: "Toitures Roy et fils", phone_number_list: PHONES },
  ],
];
const UPDATES = [
  ["empty", {}],
  ["fullname", { fullname: { value: "Nathalie Roy" } }],
  ["company-name", { company_name: { value: "" } }],
  ["phone-number-list", { phone_number_list: { value: PHONES } }],
  [
    "every-field",
    {
      fullname: { value: "N. Roy" },
      company_name: { value: "Roy" },
      phone_number_list: { value: PHONES },
    },
  ],
];
const MEMBERS = {
  extension: { org_id: ORG, resource_type: "EXTENSION", resource_id: EXTENSION_ID },
  contact: { org_id: ORG, resource_type: "CONTACT", resource_id: CONTACT_ID },
  "personal-contact": { org_id: "", resource_type: "PERSONAL_CONTACT", resource_id: PERSONAL_ID },
};
const VIEW_ADDS = [
  ["description-only", { description: "Reception" }],
  ["no-member", { description: "Reception", favorite: false, member_list: [] }],
  ...Object.entries(MEMBERS).map(([name, member]) => [
    `member-${name}`,
    { description: "Reception", member_list: [member] },
  ]),
  [
    "every-field",
    { description: "Reception", favorite: false, member_list: Object.values(MEMBERS) },
  ],
];
const VIEW_UPDATES = [
  ["empty", {}],
  ["description", { description: { value: "Front desk" } }],
  ["favorite", { favorite: { value: false } }],
  ["member-list-empty", { member_list: { value: [] } }],
  ...Object.entries(MEMBERS).map(([name, member]) => [
    `member-list-${name}`,
    { member_list: { value: [member] } },
  ]),
  [
    "every-field",
    {
      description: { value: "Front desk" },
      favorite: { value: false },
      member_list: { value: Object.values(MEMBERS) },
    },
  ],
];
// The favorite view: only its members change; favorite may be sent as it is.
const FAVORITE_VIEW_UPDATES = [
  ["member-list", { member_list: { value: Object.values(MEMBERS) } }],
  ["member-list-empty", { member_list: { value: [] } }],
  ["favorite", { favorite: { value: true } }],
];

/**
 * Each shape: its golden's name, the file and request schema it must match,
 * and the SDK call that sends it.
 */
export const shapes = [
  ...listQueries(CONTACT_FIELDS).map(([name, query]) => ({
    name: `contacts-list-${name}`,
    file: "contacts",
    schema: "ListContactRequest",
    call: (u) => u.contacts().list(query),
  })),
  ...ADDS.map(([name, request]) => ({
    name: `contacts-add-${name}`,
    file: "contacts",
    schema: "AddContactRequest",
    call: (u) => u.contacts().add(request),
  })),
  ...UPDATES.map(([name, update]) => ({
    name: `contacts-update-${name}`,
    file: "contacts",
    schema: "UpdateContactRequest",
    call: (u) => u.contacts().update(ID, update),
  })),
  ...listQueries(CONTACT_FIELDS).map(([name, query]) => ({
    name: `personal-contacts-list-${name}`,
    file: "contacts",
    schema: "ListPersonalContactRequest",
    call: (u) => u.personalContacts().list(query),
  })),
  ...ADDS.map(([name, request]) => ({
    name: `personal-contacts-add-${name}`,
    file: "contacts",
    schema: "AddPersonalContactRequest",
    call: (u) => u.personalContacts().add(request),
  })),
  ...UPDATES.map(([name, update]) => ({
    name: `personal-contacts-update-${name}`,
    file: "contacts",
    schema: "UpdatePersonalContactRequest",
    call: (u) => u.personalContacts().update(ID, update),
  })),
  ...listQueries(VIEW_FIELDS).map(([name, query]) => ({
    name: `contact-views-list-${name}`,
    file: "contacts",
    schema: "ListContactViewRequest",
    call: (u) => u.contactViews().list(query),
  })),
  ...VIEW_ADDS.map(([name, request]) => ({
    name: `contact-views-add-${name}`,
    file: "contacts",
    schema: "AddContactViewRequest",
    call: (u) => u.contactViews().add(request),
  })),
  ...VIEW_UPDATES.map(([name, update]) => ({
    name: `contact-views-update-${name}`,
    file: "contacts",
    schema: "UpdateContactViewRequest",
    call: (u) => u.contactViews().update(ID, update),
  })),
  ...FAVORITE_VIEW_UPDATES.map(([name, update]) => ({
    name: `contact-views-update-favorite-view-${name}`,
    file: "contacts",
    schema: "UpdateContactViewRequest",
    call: (u) => u.contactViews().update("favorite", update),
  })),
];
