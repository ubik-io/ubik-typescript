# ubik-typescript

TypeScript library for the UBIK API, for Node and browsers.

It covers the call history and recordings, phone numbers, phones, extensions, virtual receptionists,
music on hold, audio files, users, login accounts, contacts, faxes and billing, and verifies the
webhooks UBIK sends you.

## Install

```sh
npm install @ubik-io/ubik
```

## Before you start

You need two things from the UBIK web app, as an administrator of your organization:

1. The key file of an API key, created in Developers › API keys with the rights your calls need (each
   section below says which): [Create an API key](https://ubik.io/en/developers/api-key/).
2. Your organization ID, in Settings › General:
   [Copy your organization ID](https://ubik.io/en/developers/api-key/#copy-your-organization-id).

New to the UBIK API? The [TypeScript guide](https://ubik.io/en/developers/sdk/typescript/) goes from
the install to a first call and a verified webhook.

## Contents

- Use the library: [Requirements](#requirements), [Create a client](#create-a-client), [Errors](#errors), [Lists](#lists), [Types](#types), [Upgrading to 5.0.0](#upgrading-to-500)
- Calls: [Call history](#call-history), [Call conversations](#call-conversations)
- Phone system: [Extensions](#extensions), [Virtual receptionists](#virtual-receptionists), [Music on hold](#music-on-hold), [Audio files](#audio-files), [Files](#files), [Phone numbers](#phone-numbers), [Phones](#phones), [Users](#users)
- Organization: [Organization](#organization), [Login accounts](#login-accounts), [Groups](#groups), [Contacts](#contacts), [Personal contacts and views](#personal-contacts-and-views), [Personal CDRs](#personal-cdrs), [Personal voicemail](#personal-voicemail)
- Faxes and billing: [Faxes](#faxes), [Billing](#billing)
- Events: [Webhooks](#webhooks)

## Requirements

- Node 22.3 or later, or a current browser.
- No runtime dependency: the library uses the `fetch` and Web Crypto built into Node and browsers.
- In a browser, the page must be served over HTTPS (or from localhost): Web Crypto is only there in
  secure pages.
- Works from TypeScript and JavaScript, with `import` or `require`.

## Create a client

A client works in one organization. Create it once and share it: it keeps its access tokens.

```ts
import { ApiKeyCredentials, UBIK } from "@ubik-io/ubik";

const ubik = new UBIK({
  orgId: "your-org-id",
  credentials: ApiKeyCredentials.fromFile("/path/to/UBIK-CleAPI-3f6c2a91.json"),
});
```

Then make a first call, here the 10 latest calls (the key needs the right "Call history: Read"):

```ts
const page = await ubik.cdrs().list({
  list_query: { limit: { nb_per_page: 10, page: 1 } },
});
for (const cdr of page.data) {
  console.log(cdr.id);
}
```

Save both blocks as `first-call.mjs`, with your own ID and path, then run `node first-call.mjs`.

In Node, without `credentials`, the client reads the key file named by the `UBIK_API_KEY_FILE`
environment variable:

```ts
const ubik = new UBIK({ orgId: "your-org-id" });
```

`ApiKeyCredentials.fromJSON(json)` reads the key file's content instead of a path. Keep the key on a
server: in a browser, anyone using the page can read it.

### Options

| Option            | Default                                  |                                                                                     |
| ----------------- | ---------------------------------------- | ----------------------------------------------------------------------------------- |
| `orgId`           | required                                 | The organization the client works in.                                               |
| `credentials`     | Node: the file in `UBIK_API_KEY_FILE`    | The API key.                                                                        |
| `authClient`      |                                          | Your own token code, instead of `credentials`.                                      |
| `httpClient`      | `UBIK.createFetchHttpClient()`           | Sends the requests.                                                                 |
| `webSocketClient` | Node: `UBIK.createNodeWebSocketClient()` | Opens the websockets that follow a file ([in a browser](#websockets-in-a-browser)). |
| `host`            | `https://ubik.io`                        | The UBIK API's address.                                                             |
| `timeoutMs`       | `60000`                                  | Timeout of each API call. File uploads and downloads get 10 minutes.                |

### Your own token code

An app that already gets access tokens passes an `AuthClient`. Each call asks it for the scopes it
needs; the app never passes a token itself.

```ts
const ubik = new UBIK({
  orgId: "your-org-id",
  authClient: {
    getAccessToken: (scopes) => myTokens.get(scopes),
    // Optional: after a 401, the client forgets the token and tries once more with a new one.
    invalidate: (scopes) => myTokens.forget(scopes),
  },
});
```

### Your own HTTP client

An `HttpClient` has one method, `makeRequest({method, url, headers, body, timeoutMs})`, which resolves
with `{status, headers, body}`, `body` being a `ReadableStream`. It rejects only when no answer
came.

## Errors

Every failed call rejects with a `UBIKError`, which has the HTTP `statusCode`, the server's message,
and the `requestId` sent in the `UBIK-Req-Id` header: give it to UBIK support to find the call.

| Error                       | When the API call gets                                                     |
| --------------------------- | -------------------------------------------------------------------------- |
| `PermissionDeniedError`     | HTTP 403                                                                   |
| `NotFoundError`             | HTTP 404                                                                   |
| `StepUpRequiredError`       | HTTP 401 asking for a more recent sign-in; `maxAgeSeconds` says how recent |
| `ConnectionError`           | No answer: network failure or timeout (`statusCode` 0)                     |
| `RecordingNotReadyError`    | HTTP 409: the recording has no file yet, try again later                   |
| `RecordingUnavailableError` | HTTP 409: the recording has no file and never will                         |
| `FileStatusError`           | `audio().upload()`: the file or its conversion failed; `status` names it   |
| `UBIKError`                 | Any other status                                                           |

A `FileStatusError`'s `statusCode` is the HTTP status that gave its `status`: 101 when a websocket
message did, 200 when the file's read did, 410 or 500 when the conversion's route refused to be
followed. It is never 0, which only a `ConnectionError` has.

Getting the access token can fail before the call is sent:

- With `credentials`, a failure at the token endpoint is a `UBIKError` with that request's status
  and id (a `ConnectionError` when no answer came). A right the API key lacks fails here: a
  `UBIKError` with `statusCode` 400, whose message contains `invalid_scope`.
- With your own `AuthClient`, a `UBIKError` it throws comes back as it is. Anything else it throws,
  or no token at all, is a `UBIKError` with `statusCode` 0; what it threw is the `cause`. Its
  `requestId` is empty, except after a 401 retry, where it is the id of the call already sent.

## Lists

A list call returns its first page, which can also be walked with `for await` to get every item:

```ts
const page = await ubik.cdrs().list({
  list_query: {
    filter: {
      operation_list: [{ field_name: "direction", operator: "=", values: ["INBOUND_PSTN"] }],
    },
    limit: { nb_per_page: 50, page: 1 },
  },
});
page.data;
page.total;
page.hasNextPage();
await page.getNextPage();

for await (const cdr of ubik.cdrs().list()) {
  // every CDR of the list, page after page (for CDRs: in the API's time window)
}
```

Request and response fields keep the API's names (`field_name`, `nb_per_page`), as in the API
documentation.

## Types

Each module's types are under its class's name, as the API documentation names them:

```ts
import type { Extensions, PhoneNumbers } from "@ubik-io/ubik";

const update: PhoneNumbers.DescriptorUpdate = { holidays: null };
const extension: Extensions.GetExtensionResponse = await ubik.extensions().get(id);
```

Two modules never share a type, even when the shapes are the same today (`Extensions.Holiday`,
`PhoneNumbers.Holiday`): a change to one API never changes the other's types. The call history
types are under `Cdrs`, the webhook types under `Webhooks`, the billing types under
`BillingAccount`, `Invoices`, `Payments` and `BillingContacts`, the contact types (personal
contacts and contact views included) under `Contacts`, the billing identity types under `Org`, the
group types under `LoginAccounts`.

## Upgrading to 5.0.0

`ubik.users()` was the login accounts people sign in to UBIK with: it is now `ubik.loginAccounts()`,
and its types moved with it (`Users.GetUserResponse` is `LoginAccounts.GetUserResponse`).
`ubik.users()` is now the [users](#users): the people your phones belong to, by id.

TypeScript reports old code that reads what only a login account has (`email`, `scope_list`), or that
filters or sorts on it. It can't report every case, so search your code for `users()`:

- `users().get(email)`: an email isn't a user's id, so it is a `NotFoundError`, even when the login
  account exists. Code that removes someone on that error would remove them by mistake.
- `users().search(q)` and `users().list()`: they give the people of the organization, not its login
  accounts. Code that counts the rows, copies them whole, or reads only `fullname` or `language`
  still compiles.
- JavaScript has no compiler to report anything: `user.email` is `undefined`, and a filter on `email`
  is refused (400).

## Call history

The API key needs the right "Call history: Read".

```ts
const cdr = await ubik.cdrs().get(cdrId); // one call, with its steps and recordings

const page = await ubik.cdrs().list({
  resource_type: "EXTENSION", // optional: only the calls that touched an extension
  list_query: {
    filter: {
      operation_list: [
        { field_name: "start_timestamp_milli", operator: ">=", values: ["1790000000000"] },
      ],
    },
  },
});
```

CDRs are sorted by the call's start time, newest first unless `sort.is_ascending` is true. Without a lower bound on `start_timestamp_milli`, the
API gives the 31 days before the upper bound (or now); a window is at most 93 days, and a page at
most 100 calls. A `call_conversation_id` filter (`=` only) gives the calls of one
[conversation](#call-conversations), with no window.

A recording has a mixdown (every party in one MP3 file) and one file per channel:

```ts
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

const recording = cdr.recording_session_list.find((r) => r.state === "PROCESSED");
if (recording !== undefined) {
  // A link, valid 5 minutes:
  const link = await ubik.recordings().getMixdownFileLink(cdr.id, recording.mixdown_file_id);
  const file = await ubik.recordings().downloadMixdownFile(cdr.id, recording.mixdown_file_id);
  await pipeline(Readable.fromWeb(file as NodeReadableStream), createWriteStream("call.mp3"));
}
```

A recording's file ids are empty until its `state` is `PROCESSED`; an empty id is refused before any
call. A file that isn't ready yet is a `RecordingNotReadyError` (try again later); a recording that
has no file and never will is a `RecordingUnavailableError`. Both have the recording's `state`.

One recording, with its state and file ids, without the whole CDR:

```ts
const recording = await ubik.recordings().get(cdrId, recordingSessionId);
```

### Call quality

The audio quality of a call, for each leg of the organization's phones, is kept 15 days:

```ts
const quality = await ubik.cdrs().getQuality(cdrId);
if (quality.state === "AVAILABLE") {
  for (const leg of quality.legs) {
    leg.loss_percent; // the leg's summary, null when it wasn't measured
    // Its graph, page by page (from 0 to leg.page_count - 1), in slices of bucket_milli:
    const page = await ubik
      .cdrs()
      .getQualityPage(cdrId, leg.leg_id, { page: 0, bucket_milli: 1000 });
    page.buckets; // a measure the slice couldn't take is null, not 0
  }
}
```

From `getQuality`, a call older than 15 days has `state` `EXPIRED`, and one without quality data
`NONE`: both come as answers, not errors. `getQualityPage` on such a call is a `NotFoundError`. When
the quality data can't be read, both give a `UBIKError` with `statusCode` 502: try again later. Without `page` the API gives page 0, and without `bucket_milli` slices of 250 ms
(from 100 to 60000).

A value of a known list (`direction`, `state`...) can be one this library doesn't know yet: it comes
as the API sent it. A step's resource keeps how it was during the call in `snapshot`; read it typed
with `phoneSnapshot(resource)`, `phoneNumberSnapshot(resource)`, `extensionSnapshot(resource)` or
`ivrSnapshot(resource)`, which give `undefined` for a resource of another type.

Every field of a call is always there: an object the call doesn't have is `null` (a step without a
resource, a call without a known caller), a text `""`, a number `0`, a list `[]`. Check `null`, not
`undefined` (since v4.0.0):

```ts
const step = cdr.timeline[0];
if (step !== undefined && step.resource !== null) {
  step.resource.label; // "" when the call recorded no name
}
```

### Call totals

The totals of the calls with outside numbers, per half-hour (UTC), over a period of at most 366
days. Add the half-hours up in your own time zone.

```ts
import type { Cdrs } from "@ubik-io/ubik";

const period: Cdrs.TotalsOperation[] = [
  { field_name: "start_timestamp_milli", operator: ">=", values: ["1790827200000"] },
  { field_name: "start_timestamp_milli", operator: "<", values: ["1790913600000"] },
];

// Incoming calls: how each one ended, the waits, the holds, the callbacks of missed calls.
const incoming = await ubik
  .cdrs()
  .getTotals({ list_query: { filter: { operation_list: period } } });
for (const row of incoming.total_list) {
  row.start_timestamp_milli; // the half-hour
  row.answered_count;
  row.wait_count_list; // one count per band of incoming.wait_band_list_milli
}

// Outgoing calls, here those one user placed: also added up per user and per phone.
const outgoing = await ubik.cdrs().getOutboundTotals({
  resource_type: "USER",
  list_query: {
    filter: {
      operation_list: [...period, { field_name: "resource_id", operator: "=", values: [userId] }],
    },
  },
});
outgoing.user_total_list[0]?.resource.user?.fullname;
```

Both filters on `start_timestamp_milli` are required. With `resource_type` (incoming:
`PHONE_NUMBER`, `EXTENSION` or `USER`; outgoing: `USER` or `PHONE`), add a `resource_id` filter
with its id; the API refuses one without the other with a 400. Both totals need the right
"Call history: Read", with the login scope every API key has.
Internal calls are never counted, nor emergency calls in the outgoing totals.

## Call conversations

The conversation of a call: its steps, voicemail and recordings as they happen, and the messages
people write about it. Its id is the `conversation_id` of a voicemail, or the
`call_conversation_id` of a call in the call history (empty when the call has none).

```ts
const conversations = ubik.callConversations();

const call = await ubik.cdrs().get(cdrId);
if (call.call_conversation_id === "") return; // the call has no conversation
const conversation = await conversations.get(call.call_conversation_id);
conversation.invitation_list; // the people invited to it

// One page: up to 50 messages, newest first, and how far each reader has read.
const page = await conversations.listMessages(conversation.id);
page.read_status_list;
if (page.next_cursor !== "") {
  const older = await conversations.listMessages(conversation.id, page.next_cursor);
}

// Or every message.
for await (const message of conversations.listMessages(conversation.id)) {
  message.message_type; // MARKDOWN (written by a person), CALL_EVENT, VOICEMAIL, CALL_RECORDING...
  message.payload.markdown; // the text of a MARKDOWN message
  // The users, phones, extensions and IVRs a CALL_EVENT names.
  for (const resource of message.resource_list) {
    if (resource.resource_type === "IVR") {
      resource.ivr?.description; // null when it was deleted or you can't read it
    }
  }
}

// A notice when a message is added, or a reaction added or removed: list the messages again,
// after a reconnection too.
const subscription = await conversations.subscribe(conversation.id, {
  onUpdate: (notice) => {},
  onReconnect: () => {},
});
subscription.close();
```

Who can read a conversation:

- An API key, with the right "Call history: Read".
- With your own `authClient`, a signed-in person who was on the call or whose phone was called, was
  invited to its conversation, or has its voicemail. When their phone was offline as it was called,
  it opens once the call is in their call history. Any other conversation is a `NotFoundError`. The
  library asks for `login:{org_id}:rw` only. When the person has the call history right, have your
  `authClient` add `cdr:{org_id}:r` to those scopes: they can then read every conversation. Don't
  add it for a person without the right: the token would be refused.

Writing takes the token of a person signed in to a UBIK app. For now, only UBIK's apps can get one;
your apps will be able to soon. An API key or a client gets a `PermissionDeniedError` (HTTP 403).

```ts
const added = await conversations.addMessage(conversation.id, {
  message_type: "MARKDOWN",
  payload: { markdown: "Called back, all good." },
});
await conversations.markRead(conversation.id, added.sequence_id);
await conversations.react(conversation.id, added.id, "👍"); // again to remove it
await conversations.addInvitation(conversation.id, userId); // a user's id, such as a phone's user_id
```

## Extensions

Reading needs no right: every API key can. Adding, updating and removing need the right
"Extensions: Read / Write".

```ts
const extensions = ubik.extensions();

const found = await extensions.search("Reception"); // the first 100 matches, and found.total
for await (const extension of extensions.list({
  filter: { operation_list: [{ field_name: "number", operator: ">=", values: ["200"] }] },
})) {
  extension.description;
}

const added = await extensions.add({
  number: 202,
  description: "Support",
  voicemail_password: "4826",
  timezone: "America/Montreal",
});

// Only what is sent changes: a part or field left out or null stays as it is.
await extensions.update(added.id, {
  description: { value: "Support line" },
});

await extensions.remove(added.id); // can't be undone
```

`list` gives the extensions by number, smallest first, unless `sort` says otherwise, up to 1000
per page. Answers are always complete: each extension's phones, owners and transfer destinations
come filled in. A number already taken is a `UBIKError` with `statusCode` 409; an extension that
doesn't exist is a `NotFoundError`.

## Virtual receptionists

Reading needs no right: every API key can. Adding, updating and removing need the right
"Virtual receptionists: Read / Write".

```ts
const ivrs = ubik.ivr();

const found = await ivrs.search("Main"); // the first 100 matches, and found.total
for await (const ivr of ivrs.list({
  filter: { operation_list: [{ field_name: "description", operator: "=", values: ["Main menu"] }] },
})) {
  ivr.incoming_calls.one.type; // EXTENSION, IVR, VOICEMAIL, DIRECTORY, HANGUP or DISABLED
}

const added = await ivrs.add({
  description: "Support menu",
  audio_file_id: greetingFileId, // a converted audio file of your organization
  language: "fr",
});

// Only what is sent changes: a part, key or setting left out or null stays as it is.
await ivrs.update(added.id, {
  incoming_calls: { one: { type: "EXTENSION", destination: extensionId } },
  after_audio_file_settings: { wait_nb_seconds: { value: 3 } },
});

await ivrs.remove(added.id); // can't be undone, removes its greeting too
```

`list` gives the virtual receptionists by creation time, oldest first, unless `sort` says otherwise,
up to 100 per page. Answers are always complete: the extensions and virtual receptionists each key
sends callers to come filled in, with their number and description. A new virtual receptionist starts
with every key DISABLED and plays its greeting once, then hangs up. A replaced greeting is deleted,
and removing a virtual receptionist sets the options that sent callers to it to DISABLED. A virtual
receptionist that doesn't exist is a `NotFoundError`.

## Music on hold

Reading needs no right: every API key can. Adding, updating and removing need the right
"Music on hold: Read / Write".

```ts
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

const moh = ubik.moh();

const found = await moh.search("Support"); // the first 100 matches, and found.total
for await (const music of moh.list()) {
  music.audio_file_list; // in the order they play
}

const added = await moh.add({ description: "Support line" }); // no audio file yet
await moh.update(added.id, {
  audio_file_list: {
    // Replaces the whole list: send every file to keep.
    value: [
      { audio_file: { file_type: "CUSTOM", id: audioFileId }, order: 1 }, // yours
      { audio_file: { file_type: "SYSTEM", id: "JAZZ" }, order: 2 }, // UBIK's
    ],
  },
});

await moh.remove(added.id); // can't be undone; its audio files are kept

// The system music: what UBIK provides, the same for every organization.
const system = await moh.listSystemAudio();
const wav = await moh.downloadSystemAudio("JAZZ"); // 9 to 22 MB, as a stream
await pipeline(Readable.fromWeb(wav as NodeReadableStream), createWriteStream("JAZZ.wav"));
```

`list` gives the music on hold by description unless `sort` says otherwise, up to 100 per page. The
organization's default one has the id `default`: it can't be renamed or removed, but its files can
change. The phones that use a removed one switch to the default one. To use your own file, upload it
with [`audio().upload()`](#audio-files) and send the id you get back. A music on hold that doesn't
exist is a `NotFoundError`.

## Audio files

A greeting, a mailbox message or an announcement is an audio file: upload yours in one call, and use
the id you get back as the `audio_file_id` of a virtual receptionist, an extension or a phone, or as
a CUSTOM file of a music on hold.

```ts
import { readFileSync } from "node:fs";

const audioFile = await ubik.audio().upload(readFileSync("Main menu greeting.mp3"), {
  filename: "Main menu greeting.mp3",
});
await ubik.ivr().update(ivrId, { audio_file_id: { value: audioFile.id } });
```

`upload` sends the file, waits while it is scanned for viruses and stored, converts it into an audio
file the phone system can play (mono, 48 kHz, 16-bit WAV), waits for the conversion, and returns the
converted audio file: DONE, with its size and a download link valid 5 minutes. It takes up to an
hour by default (`timeoutMs`), the time UBIK gives each step before ending it, and stops when its
`signal` aborts. A file that isn't audio, or that fails the virus scan, is a `FileStatusError` whose
`status` says why (`CONVERSION_ERROR`, `FAILED_ANTIVIRUS`…). A file is at most 100 MB. No right is
needed: every API key can.

Following a file uses a websocket: in Node, the built-in one (Node 22.3 or later); in a web page,
see [Websockets in a browser](#websockets-in-a-browser).

## Files

No right is needed: every API key can. `ubik.storage()` and `ubik.audio()` also give each step on its
own:

```ts
const files = ubik.storage();

const file = await files.add({ filename: "Main menu greeting.mp3", context: "AUDIO_FILE" });
const inProgress = ["WAITING_FOR_UPLOAD", "UPLOADING", "SCANNING", "TRANSFERRING_TO_STORAGE"];
const stored = new Promise<string>((resolve, reject) => {
  // Subscribe before the upload: no status is missed.
  const subscription = files.subscribe(file.id, {
    onUpdate: (update) => end(update.file.status),
    onReconnect: async () => {
      // Updates sent while the socket was down are lost: read the file again.
      try {
        end((await files.get(file.id)).status);
      } catch (error) {
        fail(error);
      }
    },
    onError: (error) => fail(error), // refused for good: the subscription is closed
  });
  const end = (status: string) => {
    if (!inProgress.includes(status)) {
      subscription.then((s) => s.close());
      resolve(status); // DONE, or a failure
    }
  };
  const fail = (error: unknown) => {
    subscription.then((s) => s.close());
    reject(error);
  };
  subscription.catch(reject);
});
await files.upload(file.id, content);
if ((await stored) === "DONE") {
  const converted = await ubik.audio().add({ file_id: file.id }); // converted.id: the audio_file_id
}

const { download_url } = await files.get(file.id); // valid 5 minutes, once the file is DONE
for await (const each of files.list()) {
  // every file of the organization, by id
}
await files.remove(file.id); // a DONE file only; can't be undone
```

`subscribe` resolves once the websocket is open and gives each update to `onUpdate`; it answers the
API's PING messages. A file already DONE is a `UBIKError` with `statusCode` 410, one that already
failed 500. `ubik.audio().subscribe(converted.id, { onUpdate })` follows a conversion the same way,
from NEW to DONE or a failure; a conversion already DONE is a 410: check `converted.status` first.

A subscription stays open after a final status: close it with `close()` or its `signal`. Until then
it reconnects on its own after a close, an error or 60 seconds of silence (an opening with no
answer is given up after 30 s), forever, waiting longer
each time (1 s, then 1.5 times more, up to 60 s, with random jitter, like Google's Firestore; a
socket that stayed up 10 s starts the curve over), each time with a valid access token from the
AuthClient, renewed after a 401.
`onReconnect` is called after a reconnection that may have missed updates: the API keeps no cursor, so
read the current state again; around a reconnection the same update can also come twice, so handle updates in a way that
twice does no harm. A reconnection refused for good (`NotFoundError`, 410, 500, a token refused
twice, any refusal trying again can't fix) closes the subscription and goes to `onError`; without
`onError` the subscription stops silently. A callback that throws, or returns a promise that
rejects, is ignored and logs nothing: catch your own errors. A route that announces its close
(`RECONNECT_SOON`: the contacts routes, about every 10 minutes) gets its next socket before the old
one closes, and both deliver until then, about 30 seconds: the same update then comes twice. Normally
nothing is missed and `onReconnect` isn't called. It is called if the old socket closed early (a server
restarting) or stopped working (a computer that slept, a lost network).

Sending the same `file_id` to `ubik.audio().add()` again gives the same converted audio file, and
retries a conversion that failed for a reason worth retrying.

### Websockets in a browser

A browser can't put headers on a websocket, so in a web page there is no default and following a
file is refused until you pass the browser client yourself:

```ts
const ubik = new UBIK({
  orgId,
  authClient,
  webSocketClient: UBIK.createBrowserWebSocketClient(),
});
```

It sends the access token in the `access_token` URL parameter, the subscribe routes' second way to
take it, instead of the `Authorization` header. It is never the default: a token in a URL can end up
in logs and history, and the routes also check the page's `Origin`, which only pages on UBIK's own
site pass. In Node, the default `UBIK.createNodeWebSocketClient()` keeps the token in the header and
never puts it in a URL. Like `httpClient`, `webSocketClient` takes your own implementation: one
`open({ url, headers })` that returns a websocket.

## Phone numbers

Reading a phone number and checking an emergency address need no right: every API key can.
Updating and removing need the right "Phone numbers: Read / Write".

```ts
const phoneNumbers = ubik.phoneNumbers();

const found = await phoneNumbers.search("514555"); // the first 100 matches, and found.total
for await (const number of phoneNumbers.list({
  filter: { operation_list: [{ field_name: "status", operator: "=", values: ["ACTIVE"] }] },
})) {
  number.phone_number_e164;
}

// Only what is sent changes: a part or field left out or null stays as it is;
// a list sent (holiday_list, email_list) replaces the stored list.
await phoneNumbers.update(id, {
  general_settings: { language: { value: "fr" } },
});

// Before sending an emergency address: would the provider accept it? Nothing is saved.
const check = await phoneNumbers.checkEmergencyAddress({
  address: {
    line1: "1 Rue Principale",
    line2: "",
    city: "Montréal",
    zone_code: "QC",
    postal_code: "H2X 1Y4",
    country_code: "CA",
  },
});
check.valid;

await phoneNumbers.remove(id); // can't be undone
```

`list` gives the phone numbers by `phone_number_e164` unless `sort` says otherwise, up to 100 per
page; numbers pending activation are listed too. Answers are always complete: where each number's
calls go (open, closed, each holiday) comes filled in, or null when that destination was removed. An emergency address sent with `update`
is checked with the emergency service provider first; when the provider can't be asked, it is a
`UBIKError` with `statusCode` 503 and nothing changes. Removing the organization's last phone number
that is active or pending activation is a `UBIKError` with `statusCode` 409; a phone number that
doesn't exist is a `NotFoundError`.

## Phones

Reading needs no right: every API key can. Adding, updating and removing need the right
"Phones: Read / Write". A phone's SIP password is never given to an API key.

```ts
const phones = ubik.phones();

const found = await phones.search("Reception"); // the first 100 matches, and found.total
for await (const phone of phones.list({
  filter: { operation_list: [{ field_name: "user_id", operator: "=", values: [userId] }] },
})) {
  phone.description;
}

const { phone } = await phones.add({ description: "Conference room" });

// Only what is sent changes: a setting left out or null stays as it is;
// a setting sent replaces the stored one as a whole.
await phones.update(phone.id, {
  description: { value: "Front desk" },
  internal_caller_id: { value: { anonymous: false, name: "Front desk", number: "200" } },
});

await phones.remove(phone.id); // can't be undone, removes its SIP password too
```

`list` gives the phones by description, ascending, unless `sort` says otherwise, up to 100 per
page. Answers are always complete: each phone's music on hold, user and registrations come filled
in. Giving a phone another user, or removing its user, turns call recording off unless the same
`update` sets `call_recording_settings`. Turning recording on for a phone without a user, or whose
user doesn't have the call recording add-on, is a `UBIKError` with `statusCode` 409. An address sent
with `update` is checked with the emergency call centre first; when it can't be reached, it is a
`UBIKError` with `statusCode` 503 and nothing changes. A phone that doesn't exist is a
`NotFoundError`.

## Users

The people of your organization, whose phones these are. They aren't the
[login accounts](#login-accounts) people sign in to UBIK with: a user may be linked to one, or have none.
Reading them needs no right: every API key can. They are added, changed and removed in UBIK.

```ts
const users = ubik.users();

const found = await users.search("Julie"); // the first 100 matches, and found.total

// The users of one billing identity; "" finds those without one.
for await (const user of users.list({
  filter: {
    operation_list: [{ field_name: "billing_identity_id", operator: "=", values: [identityId] }],
  },
})) {
  user.fullname;
  user.billing_identity?.name; // null when the user's costs aren't categorized
}

const user = await users.get(userId);
user.auth_user?.email; // the login account linked to the user; null without one
user.owner_auth_group_list; // the groups that own the user
```

`list` gives the users by name unless `sort` says otherwise, up to 100 per page. In a `search` answer,
`language` is always empty, `call_recording_enabled` always `false` and
`call_recording_updated_timestamp_milli` always 0: read them with `get` or `list`. A user that doesn't
exist is a `NotFoundError`.

## Organization

Reading it needs no right: every API key can.

```ts
const org = await ubik.org().get();

org.name;
org.billing_address.city;
org.currency; // CAD in Canada, USD elsewhere, from the billing address's country
if (org.activation === "ACTIVE" && !org.suspended) {
  // calls go through
}
org.fax_enabled; // whether the organization has the fax add-on
```

An organization made of several businesses has one billing identity per business. Reading them needs
no right either; only an administrator adds, renames or removes one, in UBIK.

```ts
for await (const identity of ubik.billingIdentities().list()) {
  identity.name; // by name, unless sort says otherwise
}

// The phone numbers whose costs go to one of them; "" for those under none.
const numbers = ubik.phoneNumbers().list({
  filter: { operation_list: [{ field_name: "billing_identity_id", operator: "=", values: [id] }] },
});
```

`activation` only moves forward: `ONBOARDING`, `PENDING`, `MIGRATION_IN_PROGRESS`, `VETTED`,
`ACTIVE`, `DELETED`, possibly skipping steps; other values can come. A suspended organization's
phones can still call 9-1-1.

## Login accounts

What people sign in to UBIK with; the people your phones belong to are the
[users](#users). Reading needs no right: every API key can. A login account is found by email, the
email as is: the library encodes it for the path.

```ts
const loginAccounts = ubik.loginAccounts();

const found = await loginAccounts.search("julie"); // the first 100 matches, best first, and found.total
for await (const account of loginAccounts.list({
  filter: {
    operation_list: [
      { field_name: "last_activity_timestamp_milli", operator: ">=", values: ["1790000000000"] },
    ],
  },
})) {
  account.scope_list; // the person's rights in the organization, e.g. "admin:<org_id>:rw"
}

const account = await loginAccounts.get("julie.gagnon@example.com");
account.mfa_config_list; // the second sign-in factors
account.group_list; // the groups it is in
```

`list` gives the login accounts by email, ascending, unless `sort` says otherwise, up to 100 per page:
every one with a right in the organization, invited people who haven't signed in yet included. An
email no login account of the organization has is a `NotFoundError`. An email the API can't take in its
path (its base64 holds a `/`, only with a `?` or a non-ASCII character) is an `Error` before
anything is sent.

## Groups

A group is a set of [login accounts](#login-accounts) that can own users, phones, extensions and so
on: its members may change what it owns. Reading them needs no right: every API key can. Only an
administrator adds, changes or removes one, in UBIK.

```ts
for await (const group of ubik.groups().list()) {
  group.member_count; // by name, unless sort says otherwise
}

const group = await ubik.groups().get(id);
group.member_list; // its members: email, name and picture

// Give an extension to a group when you add it, or later. The owners sent replace the ones it has.
const extension = await ubik.extensions().add({
  number: 201,
  description: "Reception",
  voicemail_password: "4711",
  timezone: "America/Montreal",
  auth_group_id: group.id,
});
await ubik.extensions().update(extension.id, {
  general_settings: { owner_auth_group_id_list: { value: [group.id] } },
});
```

Virtual receptionists, phones, music on hold and phone numbers have owners too: login accounts
(`owner_email_list`) and groups (`owner_auth_group_id_list`). They are in `general_settings` for
extensions, virtual receptionists and phone numbers, and at the top of the update for phones and
music on hold. The answers name them: `owner_list` and `owner_auth_group_list`. Users have owners
too, to read only: an administrator changes them, in UBIK.

`get` throws a `NotFoundError` for a group that doesn't exist. In `auth_group_id` or
`owner_auth_group_id_list`, a group that doesn't exist is refused: a `UBIKError` whose `statusCode`
is 400.

## Contacts

The organization's contacts: names, companies and phone numbers every member of the organization
sees. Reading and following need no right: every API key can. Adding, updating and removing need
the right "Organization contacts: Read / Write".

```ts
const contacts = ubik.contacts();

const found = await contacts.search("Gagnon"); // the first matches, and found.total
for await (const contact of contacts.list({
  sort: { field_name: "fullname", is_ascending: true },
})) {
  contact.phone_number_list; // 1 to 10 numbers, each { phone_number_e164, description }
}

const added = await contacts.add({
  fullname: "Nathalie Roy",
  company_name: "Toitures Roy et fils", // optional
  phone_number_list: [{ phone_number_e164: "+15145550176", description: "Cell" }],
});

// Only what is sent changes; a new phone_number_list replaces every number. An update that changes
// nothing returns the contact and sends no notice.
await contacts.update(added.id, { company_name: { value: "Toitures Roy" } });

await contacts.remove(added.id); // can't be undone; it leaves every contact view that held it
```

`list` gives the contacts by creation time, oldest first, unless `sort` says otherwise, up to 100
per page. Numbers are in E.164 format (`+15145550123`): another format is a `UBIKError` with
`statusCode` 400 that names the number. A contact that doesn't exist is a `NotFoundError`.

To keep a list of contacts up to date, follow them. Each update is a notice that says which contact
was added, changed or removed, never the contact itself: read it again, and a `NotFoundError` means
it was removed.

```ts
import { NotFoundError } from "@ubik-io/ubik";

const shown = new Map(); // id → contact
const subscription = await contacts.subscribe({
  onUpdate: async (notice) => {
    // notice: { resource_type: "CONTACT", action: "ADD" | "UPDATE" | "REMOVE", org_id, id, seq }
    try {
      shown.set(notice.id, await contacts.get(notice.id));
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
      shown.delete(notice.id); // removed
    }
  },
  onReconnect: async () => {
    // Notices sent while the socket was down are lost: read the list again.
    shown.clear();
    for await (const contact of contacts.list()) shown.set(contact.id, contact);
  },
});

// When the list is no longer shown:
subscription.close();
```

Two notices for one contact can come close together, and the first read can answer last: to never keep
the older answer, read one at a time, as the next example does.

`subscribe` resolves once the websocket is open, then reconnects on its own like the
[files' subscriptions](#files) until you close it. A token that isn't a member of the organization
is a `PermissionDeniedError`, at the opening or later in `onError`.

An app that keeps a copy of a list can read it only when it changed. Each list has a change number,
`seq`: one more each time one of its items is added, changed or removed. Every page of `list` has it,
each notice has the number after its change, and `onSeq` gets it at each opening of the websocket
(after `subscribe`, a reconnection, and about every 10 minutes).

```ts
// id → contact: keep it with its number, from one start to the next
const copy = new Map<string, Contacts.Contact>();
let seq = -1; // the copy's number; -1: no good copy

const readAll = async () => {
  for (let tries = 0; tries < 3; tries++) {
    const read: Contacts.Contact[] = [];
    const numbers = new Set<number>();
    let page: Contacts.PageWithSeq<Contacts.Contact> | null = await contacts.list();
    for (; page !== null; page = await page.getNextPage()) {
      read.push(...page.data);
      numbers.add(page.seq);
    }
    copy.clear();
    for (const contact of read) copy.set(contact.id, contact);
    // Pages with different numbers aren't one list: a contact can be missing. Read again.
    seq = numbers.size === 1 ? ([...numbers][0] ?? -1) : -1;
    if (seq !== -1) return;
  }
};

const readOne = async (notice: Contacts.ChangeNotice) => {
  if (notice.seq <= seq) return; // the copy already has it
  try {
    copy.set(notice.id, await contacts.get(notice.id));
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error;
    copy.delete(notice.id);
  }
  // Another number: a notice is missing or late. Keep yours: the next onSeq tells to read the list.
  if (notice.seq === seq + 1) seq = notice.seq;
};

// One read at a time, in the order the calls come: a late answer never replaces a newer one.
let reads: Promise<void> = Promise.resolve();
const next = (read: () => Promise<void>) => {
  reads = reads.then(read).catch(() => {
    seq = -1; // a read failed: the next onSeq reads the list (up to 10 minutes later)
  });
};

// onSeq doesn't come when the numbers can't be read: then read the list anyway.
let told = false;
let waiting: ReturnType<typeof setTimeout> | undefined;
const waitForSeq = () => {
  clearTimeout(waiting);
  waiting = setTimeout(() => next(readAll), 5_000);
};

const subscription = await contacts.subscribe({
  onSeq: ([list]) => {
    told = true;
    clearTimeout(waiting);
    next(async () => {
      if (list?.seq !== seq) await readAll();
    });
  },
  onUpdate: (notice) => next(() => readOne(notice)),
  onReconnect: waitForSeq,
});
if (!told) waitForSeq();
```

## Personal contacts and views

A person's own contacts, which only they see in every organization they belong to, and their
contact views: ordered lists of extensions, organization contacts and personal contacts. They take
the signed-in person's token, which UBIK's apps (the softphone, UBIK's web apps) give through their
`authClient`.

- Accepted: the token of a person signed in to a UBIK app. For now, only UBIK's apps can get one;
  your apps will be able to soon.
- Refused (`PermissionDeniedError`, HTTP 403): an API key or a client, which belongs to the
  organization, not to a person. An agent impersonating someone is refused too.

Reference: [List your personal contacts](https://ubik.io/en/developers/reference/list-personal-contacts)
and [List your contact views](https://ubik.io/en/developers/reference/list-contact-views).

How UBIK's apps give the token:

```ts
// These routes ask for no scope (scopes is []). A view shows the members of the organizations the
// token names with login:{org_id}:rw: add it for each organization your app shows, and no other.
// Saving a view's member_list removes the members you see and don't send back.
const withLogin = (scopes: string[]) => [...new Set([...scopes, "login:your-org-id:rw"])];

const ubik = new UBIK({
  orgId: "your-org-id",
  authClient: {
    // signedInSession is your app's own. With no network, it rejects with
    // new ConnectionError(message, ""), so an open subscription keeps trying to reconnect.
    getAccessToken: async (scopes) => signedInSession.accessToken(withLogin(scopes)),
    invalidate: (scopes) => signedInSession.forget(withLogin(scopes)), // optional: after a 401
  },
});

const mine = ubik.personalContacts(); // search, list, get, add, update, remove, like contacts()
const added = await mine.add({
  fullname: "Isabelle Lavoie",
  phone_number_list: [{ phone_number_e164: "+14185550158", description: "Cell" }],
});

const views = ubik.contactViews(); // list, get, add, update, remove
const view = await views.add({
  description: "Reception",
  member_list: [
    { org_id: "your-org-id", resource_type: "EXTENSION", resource_id: extensionId },
    { org_id: "your-org-id", resource_type: "CONTACT", resource_id: contactId },
    { org_id: "", resource_type: "PERSONAL_CONTACT", resource_id: added.id },
  ],
});
for (const member of view.member_list) {
  member.extension ?? member.contact; // the member's details; both null when it no longer exists
}

// Your favorite view is always there, empty until you save members in it. Only its members change.
// member_list replaces all the members you see: read the view just before, and send each one once.
const favorites = await views.get("favorite");
if (!favorites.member_list.some((member) => member.resource_id === extensionId)) {
  const members = favorites.member_list.map(({ org_id, resource_type, resource_id }) => ({
    org_id,
    resource_type,
    resource_id,
  }));
  members.push({ org_id: "your-org-id", resource_type: "EXTENSION", resource_id: extensionId });
  await views.update("favorite", { member_list: { value: members } });
}

// Notices for your personal contacts and views (resource_type PERSONAL_CONTACT or CONTACT_VIEW,
// org_id empty): read the item again with personalContacts().get() or contactViews().get().
const subscription = await mine.subscribe({
  onUpdate: (notice) => {},
  // The organization's contacts too (resource_type CONTACT), on this same websocket.
  organizationContacts: true,
  // The change number of each list followed, as for contacts(). The views' number covers which
  // members they have, not the members' own names and numbers; and the members you see also depend
  // on the organizations your token names.
  onSeq: (seqList) => {}, // [{ resource_type, org_id, seq }, ...]
});
subscription.close();
```

You have one favorite view, whose id is `favorite`: it can't be added, renamed or removed, and no
other view can be a favorite (HTTP 400). Its `description` is empty, so your app shows its own name
for it, and its `creation_timestamp_milli` is 0, so it comes first in a list with the default order.
Its first save sends an `UPDATE` notice, like every later one.

A view has at most 100 members, each once. You see, and may save, your personal contacts and the
members of the organizations your token is a member of (`login:{org_id}:rw`). Members of
organizations your token can't see are kept in the view, after the ones you see, and count toward
the 100, but are not in `member_list`. A new `member_list` replaces the members you see; a stored
member sent again that no longer exists is dropped. A member that no longer exists has `extension`
and `contact` both null, and leaves the view soon. An update that changes nothing returns the item
and sends no notice.

## Personal CDRs

The CDRs of the signed-in person's own calls: those they made, those sent to one of their phones
and, when one of these was the consultation before a transfer, the call that was transferred. Like
personal contacts, they take the signed-in person's token, which UBIK's apps give through their
`authClient`, asked with the scope `login:{org_id}:rw`.

- Accepted: the token of a person signed in to a UBIK app. For now, only UBIK's apps can get one;
  your apps will be able to soon.
- Refused (`PermissionDeniedError`, HTTP 403): an API key or a client, which belongs to the
  organization, not to a person. For the organization's calls, use [Call history](#call-history).
  An agent impersonating someone can't open missed calls.

Reference: [List your own CDRs](https://ubik.io/en/developers/reference/list-your-own-cdrs).

```ts
const cdrs = ubik.personalCdrs();

// Every call of the last 31 days, newest first. Each item is the same as get() gives.
let newest = 0;
for await (const cdr of cdrs.list()) {
  cdr.from; // who called
  cdr.missed_call_state; // NEW: you missed it and haven't opened it; OPENED; empty: not a missed call for you
  newest = Math.max(newest, cdr.created_timestamp_milli);
}

// The missed calls left to open: total is the count to show on a badge.
const missed = await cdrs.list({
  resource_type: "USER",
  list_query: {
    filter: {
      operation_list: [{ field_name: "missed_call_state", operator: "=", values: ["NEW"] }],
    },
    limit: { nb_per_page: 1, page: 1 },
  },
});
missed.total;

// Open one, or every one up to the newest call you show. For you only, and it cannot be undone.
await cdrs.update(cdrId, { missed_call_state: { value: "OPENED" } });
if (newest > 0) {
  await cdrs.updateAll({
    to_created_timestamp_milli: newest,
    update: { missed_call_state: { value: "OPENED" } },
  });
}

// A recording you can listen to: download_url is a link to the MP3, valid 5 minutes.
const recording = await cdrs.getRecording(cdrId, recordingSessionId);

// A notice when a call has ended (ADD) or its CDR changes (UPDATE): read it again with get(), or
// your list when the id is empty (several changed). After a reconnection, read your list again.
const subscription = await cdrs.subscribe({
  onUpdate: (notice) => {},
  onReconnect: () => {},
});
subscription.close();
```

`missed.total` counts the last 31 days, as every list with no period; `updateAll()` opens the older
calls too.

## Personal voicemail

The messages of the signed-in person's mailboxes: the extensions whose voicemail notifies one of
their phones. Owning an extension, or having a phone that it rings, does not give access to its
voicemail. Like personal contacts, they take the signed-in person's token, which UBIK's apps give
through their `authClient`, asked with the scope `login:{org_id}:rw`.

- Accepted: the token of a person signed in to a UBIK app. For now, only UBIK's apps can get one;
  your apps will be able to soon.
- Refused (`PermissionDeniedError`, HTTP 403): an API key or a client, which belongs to the
  organization, not to a person. An agent impersonating someone is refused too.

Reference: [List your voicemail messages](https://ubik.io/en/developers/reference/list-voicemail-messages).

```ts
const voicemail = ubik.personalVoicemail();

// Your new messages, newest first: total is the count to show on a badge.
const unread = await voicemail.list({
  filter: { operation_list: [{ field_name: "is_archived", operator: "=", values: ["false"] }] },
});
unread.total;
unread.dst_extension_list; // all your mailboxes, by number, even when no message matches

const message = await voicemail.get(unread.data[0].id);
message.transcription.text; // empty when nothing was transcribed
message.dst_extension.number; // the mailbox

const audio = await voicemail.downloadAudio(message.id); // the MP3
await voicemail.update(message.id, { is_archived: { value: true } }); // for everyone with the mailbox

// A notice when a message is added (ADD) or archived, unarchived or its audio deleted (UPDATE),
// and when your mailboxes change. After a reconnection, read the first page and the count again.
const subscription = await voicemail.subscribe({
  onUpdate: async (notice) => {
    if (notice.resource_type === "VOICEMAIL_MESSAGE") {
      await voicemail.get(notice.id);
    } else if (notice.resource_type === "DST_EXTENSION_LIST") {
      await voicemail.list(); // your mailboxes may have changed: the count of new messages too
    }
  },
  onReconnect: () => {},
});
subscription.close();
```

A message stays listed after its audio is deleted at the end of its retention (`voicemail_state`
`EXPIRED`); its audio is then a `UBIKError` with `statusCode` 409. A `dst_extension_id` filter
takes only your mailboxes (HTTP 403 otherwise). To page while messages arrive or are archived, ask
page 1 with `creation_timestamp_milli <=` the oldest message shown, and skip the ids already shown.

## Faxes

The API key needs the right "Fax: Read". Faxes are read only: an API key can't send one.

```ts
const faxes = ubik.faxes();

for await (const fax of faxes.list("SENT", {
  filter: { operation_list: [{ field_name: "status", operator: "=", values: ["FAILED"] }] },
})) {
  fax.failure_reason; // why it wasn't sent, e.g. NO_ANSWER
  fax.sent_by_user?.fullname; // null when the sender can't be named: see the type
}

const fax = await faxes.get(id);
const link = await faxes.getPdfLink(fax.id); // link.download_url, valid 5 minutes
const pdf = await faxes.downloadPdf(fax.id); // the PDF, from a new link
```

`list` takes `SENT` or `RECEIVED` and gives the faxes newest first, or oldest first with `sort`
(always by `creation_timestamp_milli`), up to 100 per page. Without a lower bound on `creation_timestamp_milli`, the API gives the 31 days
before the upper bound (or now); a period is at most 93 days. A received fax is listed once fully
received. The PDF of a sent fax that was deleted is a `UBIKError` with `statusCode` 409.

## Billing

Four modules, one per billing API: `ubik.billingAccount()` (balance, entries, payment proofs),
`ubik.invoices()` (invoices, credit notes, current period, billing schedule, cost history, rates),
`ubik.payments()` (payment state, receipts, payment methods) and `ubik.billingContacts()`. Reading
needs the right "Billing: Read"; replacing the billing contacts needs "Billing: Read / Write".
Amounts are whole cents (`total_cents`); PDFs and web pages come in `fr` or `en`.

```ts
const invoices = ubik.invoices();

for await (const invoice of invoices.list({
  filter: { operation_list: [{ field_name: "status", operator: "!=", values: ["PAID"] }] },
})) {
  invoice.status; // e.g. OVERDUE
  invoice.total_cents - invoice.amount_paid_cents; // what is left to pay, in cents
}

const link = await invoices.getPdfLink(id, "fr"); // link.download_url, short-lived
const pdf = await invoices.downloadPdf(id, "fr"); // the PDF, from a new link

// The invoice split by billing identity; empty when it isn't split.
for (const part of (await invoices.get(id)).billing_identities) {
  part.name; // empty for the costs under no billing identity
  part.total_cents; // its share, taxes included
  await invoices.getDocument(id, "fr", part.id); // its part alone, as a web page
}

// Replaces the WHOLE list: a contact you don't send is removed.
const saved = await ubik.billingContacts().replace({
  contact_list: [
    { email: "accounting@example.com", language: "fr" },
    { email: "billing@example.com", language: "en" },
  ],
});
```

The lists give up to 100 items per page: invoices the latest issued first, account entries the
latest first, payment methods newest first, receipts in the order they were made, unless `sort`
says otherwise. `listEntries` and `listReceipts` take the language first. Every PDF or proof link
is short-lived: ask for a new one each time; the `download…` methods do. A PDF still being made is
a `UBIKError` with `statusCode` 409: try again in a few moments. `replace` takes 1 to 10 different
emails, saves each trimmed and in lowercase, and returns the list as saved; the organization's
administrators receive an email when it changes.

## Webhooks

A webhook sends each event to your server, signed with the webhook's secret. Check the signature
before acting on the event:

```ts
import { cdrAddEvent, WebhookVerificationError, WebhookVerifier } from "@ubik-io/ubik";

const verifier = WebhookVerifier.fromSecret(process.env.UBIK_WEBHOOK_SECRET); // whsec_...

// With fetch (Next.js, Deno, Bun...): the body as text, unparsed.
// With Express: verifier.verify(req.body, req.headers), the route using
// express.raw({ type: "application/json" }) so req.body is the raw bytes.
const event = await verifier.verify(await request.text(), request.headers);

const cdrAdd = cdrAddEvent(event); // undefined for another event type
if (cdrAdd !== undefined) {
  const cdr = await ubik.cdrs().get(cdrAdd.data.id);
}
```

The body must be exactly as received: a body parsed then written again doesn't match its signature.
A request that isn't from UBIK, or is more than 5 minutes old, is a `WebhookVerificationError`:
answer it with a 4xx. The same event can come more than once; its `id` is the same each time.

## Build

```bash
npm ci
npm run check
```

`npm run check` lints, checks the generated API types, builds and runs the tests. The API types are
generated from the OpenAPI files in `test/openapi`: after a change there, run `npm run generate`.

A tag `vX.Y.Z` on `main` releases that version (`.github/workflows/release.yml`): the tests run on
every supported Node, then the version is published on npm through trusted publishing (no npm
token) and its GitHub release is published.

## Documentation

The UBIK API is documented at <https://ubik.io/en/developers/>.

## License

Apache License 2.0. See [LICENSE](LICENSE).
