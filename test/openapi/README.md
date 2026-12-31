# Public OpenAPI files

Copies of the OpenAPI files the developer site publishes (<https://ubik.io/en/developers/>). The
API types in `src/` are generated from them (`npm run generate`), and the tests check every request
this library sends, and every webhook it reads, against them.

| File                       | API                            | Published at                                                    |
| -------------------------- | ------------------------------ | --------------------------------------------------------------- |
| audio-files.yaml           | UBIK API audio files           | <https://ubik.io/developers/openapi/audio-files.yaml>           |
| authentication.yaml        | UBIK API authentication        | <https://ubik.io/developers/openapi/authentication.yaml>        |
| billing-account.yaml       | UBIK API billing account       | <https://ubik.io/developers/openapi/billing-account.yaml>       |
| billing-contacts.yaml      | UBIK API billing contacts      | <https://ubik.io/developers/openapi/billing-contacts.yaml>      |
| billing-invoices.yaml      | UBIK API invoices              | <https://ubik.io/developers/openapi/billing-invoices.yaml>      |
| billing-payments.yaml      | UBIK API payments              | <https://ubik.io/developers/openapi/billing-payments.yaml>      |
| call-conversations.yaml    | UBIK API call conversations    | <https://ubik.io/developers/openapi/call-conversations.yaml>    |
| contacts.yaml              | UBIK API contacts              | <https://ubik.io/developers/openapi/contacts.yaml>              |
| call-history.yaml          | UBIK API call history          | <https://ubik.io/developers/openapi/call-history.yaml>          |
| extensions.yaml            | UBIK API extensions            | <https://ubik.io/developers/openapi/extensions.yaml>            |
| fax.yaml                   | UBIK API Fax                   | <https://ubik.io/developers/openapi/fax.yaml>                   |
| files.yaml                 | UBIK API files                 | <https://ubik.io/developers/openapi/files.yaml>                 |
| music-on-hold.yaml         | UBIK API music on hold         | <https://ubik.io/developers/openapi/music-on-hold.yaml>         |
| organization.yaml          | UBIK API organization          | <https://ubik.io/developers/openapi/organization.yaml>          |
| phone-numbers.yaml         | UBIK API phone numbers         | <https://ubik.io/developers/openapi/phone-numbers.yaml>         |
| phones.yaml                | UBIK API phones                | <https://ubik.io/developers/openapi/phones.yaml>                |
| users.yaml                 | UBIK API users                 | <https://ubik.io/developers/openapi/users.yaml>                 |
| virtual-receptionists.yaml | UBIK API virtual receptionists | <https://ubik.io/developers/openapi/virtual-receptionists.yaml> |
| voicemail.yaml             | UBIK API voicemail             | <https://ubik.io/developers/openapi/voicemail.yaml>             |
| webhooks.yaml              | UBIK webhooks                  | <https://ubik.io/developers/openapi/webhooks.yaml>              |

The API drift workflow runs `npm run check` against the published files every day. When a file
changes, copy the new version here, run `npm run generate`, review the diff, then `npm run check`.

`users.yaml` has the people the phones and extensions belong to (`ubik.users()`); the login accounts
(`ubik.loginAccounts()`) are in `authentication.yaml`. Both files have a `GetUserResponse` and a
`ListUserResponse`: here they are under `Users` and under `LoginAccounts`.

`files.yaml` and `audio-files.yaml` are the live site's files byte for byte (ubik-www 1.26.0,
built from ringo-storage 62e222d and ringo-audio-file-converter 36ef588).

`music-on-hold.yaml` is the live site's file byte for byte (ubik-www 1.28.0, built from ringo-moh
8df24c6).

`extensions.yaml` and `phones.yaml` are the live site's files byte for byte (developer site 1.28.1).

`contacts.yaml` is the developer site's build of 2026-12-29, byte for byte (from ringo-contact
b621f10). A socket's SEQ data is in `SocketMessage`'s text only: `ListSeq` is written by hand.

`call-conversations.yaml` is the live site's file byte for byte, as published on 2026-12-27. The four
routes that write in a call conversation are marked `x-person-token-only: true`;
`test/call-conversation-contract.test.mjs` checks them.

`call-history.yaml` is the developer site's build of 2026-12-28, byte for byte. Its six routes of a
person's own calls (`/api/v1/cdr/me`) are marked `x-person-token-only: true`, with
`login:{org_id}:rw` alone; `test/personal-cdr-contract.test.mjs` requires both.

`voicemail.yaml` is the developer site's build of 2026-12-28, byte for byte. Its five routes are
marked `x-person-token-only: true`, with `login:{org_id}:rw` alone; `test/voicemail-contract.test.mjs`
requires both.

`contacts.yaml` has the organization contacts, and the personal contacts, contact views and their socket
(`/api/v1/contact/me`). The public build marks those 12 routes `x-person-token-only: true`;
`test/contact-contract.test.mjs` requires the mark and checks it matches the route's shape (no
`x-api-key-scopes`, `ubikToken: []`).

`test/requests/contacts/` holds one golden per request body the contacts modules can send
(`test/contact-request-shapes.mjs`), checked by `test/contact-request-goldens.test.mjs`.
ringo-contact's handler test sends a copy of them through its real router. After an intended change: `UPDATE_GOLDENS=1 npm test`, then
`npx --no-install biome format --write test/requests`.
