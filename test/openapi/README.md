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
| contacts.yaml              | UBIK API contacts              | <https://ubik.io/developers/openapi/contacts.yaml> (not live yet) |
| call-history.yaml          | UBIK API call history          | <https://ubik.io/developers/openapi/call-history.yaml>          |
| extensions.yaml            | UBIK API extensions            | <https://ubik.io/developers/openapi/extensions.yaml>            |
| fax.yaml                   | UBIK API Fax                   | <https://ubik.io/developers/openapi/fax.yaml>                   |
| files.yaml                 | UBIK API files                 | <https://ubik.io/developers/openapi/files.yaml>                 |
| organization.yaml          | UBIK API organization          | <https://ubik.io/developers/openapi/organization.yaml>          |
| phone-numbers.yaml         | UBIK API phone numbers         | <https://ubik.io/developers/openapi/phone-numbers.yaml>         |
| phones.yaml                | UBIK API phones                | <https://ubik.io/developers/openapi/phones.yaml>                |
| virtual-receptionists.yaml | UBIK API virtual receptionists | <https://ubik.io/developers/openapi/virtual-receptionists.yaml> |
| webhooks.yaml              | UBIK webhooks                  | <https://ubik.io/developers/openapi/webhooks.yaml>              |

The API drift workflow runs `npm run check` against the published files every day. When a file
changes, copy the new version here, run `npm run generate`, review the diff, then `npm run check`.

`files.yaml` and `audio-files.yaml` are the live site's files byte for byte (ubik-www 1.26.0,
built from ringo-storage 62e222d and ringo-audio-file-converter 36ef588).

`contacts.yaml` is the site's own build, not the live file yet: `client/scripts/check-developers.mjs
--write` run in a scratch copy of ubik-www `contact-reference` aad4223 (built from ringo-contact
ceacc56); the same build gives every other file here byte for byte. To replace with the live
site's file once ubik-www publishes it, then add `contacts` to `.github/workflows/drift.yml` (the
live URL still answers 404).

`ringo-contact.yaml` is ringo-contact's own `client/openapi.yaml` at ceacc56, byte for byte as
ubik-www vendors it (`client/openapi/ringo-contact.yaml` at aad4223). It has the routes the site
doesn't publish yet: the personal contacts, the contact views and their socket
(`/api/v1/contact/me`). The contact types are generated from it, and
`test/contact-contract.test.mjs` checks that every schema of `contacts.yaml` is this file's. Once
the site's `contacts.yaml` has those routes, point the contacts entry of
`scripts/generate-types.js` and the contract test at `contacts.yaml`, and remove this file. It has
no public URL: it isn't in the drift workflow, the contract tests cover it.

`test/requests/contacts/` holds one golden per request body the contacts modules can send
(`test/contact-request-shapes.mjs`), checked by `test/contact-request-goldens.test.mjs`. ringo-contact
feeds them through its real entry path. After an intended change: `UPDATE_GOLDENS=1 npm test`, then
`npx --no-install biome format --write test/requests`.
