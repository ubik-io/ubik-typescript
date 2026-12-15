# Public OpenAPI files

Copies of the OpenAPI files the developer site publishes (<https://ubik.io/en/developers/>). The
API types in `src/` are generated from them (`npm run generate`), and the tests check every request
this library sends, and every webhook it reads, against them.

| File                       | API                            | Published at                                                    |
| -------------------------- | ------------------------------ | --------------------------------------------------------------- |
| audio-files.yaml           | UBIK API audio files           | not published yet (see below)                                   |
| authentication.yaml        | UBIK API authentication        | <https://ubik.io/developers/openapi/authentication.yaml>        |
| billing-account.yaml       | UBIK API billing account       | <https://ubik.io/developers/openapi/billing-account.yaml>       |
| billing-contacts.yaml      | UBIK API billing contacts      | <https://ubik.io/developers/openapi/billing-contacts.yaml>      |
| billing-invoices.yaml      | UBIK API invoices              | <https://ubik.io/developers/openapi/billing-invoices.yaml>      |
| billing-payments.yaml      | UBIK API payments              | <https://ubik.io/developers/openapi/billing-payments.yaml>      |
| call-history.yaml          | UBIK API call history          | <https://ubik.io/developers/openapi/call-history.yaml>          |
| extensions.yaml            | UBIK API extensions            | <https://ubik.io/developers/openapi/extensions.yaml>            |
| fax.yaml                   | UBIK API Fax                   | <https://ubik.io/developers/openapi/fax.yaml>                   |
| files.yaml                 | UBIK API files                 | not published yet (see below)                                   |
| organization.yaml          | UBIK API organization          | <https://ubik.io/developers/openapi/organization.yaml>          |
| phone-numbers.yaml         | UBIK API phone numbers         | <https://ubik.io/developers/openapi/phone-numbers.yaml>         |
| phones.yaml                | UBIK API phones                | <https://ubik.io/developers/openapi/phones.yaml>                |
| virtual-receptionists.yaml | UBIK API virtual receptionists | <https://ubik.io/developers/openapi/virtual-receptionists.yaml> |
| webhooks.yaml              | UBIK webhooks                  | <https://ubik.io/developers/openapi/webhooks.yaml>              |

The API drift workflow runs `npm run check` against the published files every day. When a file
changes, copy the new version here, run `npm run generate`, review the diff, then `npm run check`.


`files.yaml` and `audio-files.yaml` are to replace with the site build: the developer site doesn't
publish them yet. They were made with the site's own `publicSubset` (its `openapi.ts`, branch
`storage-reference`), publishing every `/api/` route and hiding nothing, from the services' files on
their default branches (files: edb04d7, audio files: 7600dbb). Once the site publishes
`files.yaml` and `audio-files.yaml`, copy them here, add `files` and `audio-files` to the drift
workflow's list, run `npm run generate`, then `npm run check`.
