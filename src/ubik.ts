/*
 * Copyright 2026 UBIK inc.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { ApiKeyCredentials } from "./api-key-credentials.js";
import { AudioFiles } from "./audio/audio.js";
import type { AuthClient } from "./auth-client.js";
import { BillingAccount } from "./billing-account/billing-account.js";
import { BillingContacts } from "./billing-contact/billing-contacts.js";
import { CallConversations } from "./call-conversation/call-conversations.js";
import { Cdrs } from "./cdr/cdrs.js";
import { PersonalCdrs } from "./cdr/personal-cdrs.js";
import { Recordings } from "./cdr/recordings.js";
import { ContactViews } from "./contact/contact-views.js";
import { Contacts } from "./contact/contacts.js";
import { PersonalContacts } from "./contact/personal-contacts.js";
import { Extensions } from "./extension/extensions.js";
import { Faxes } from "./fax/faxes.js";
import { FetchHttpClient, type HttpClient } from "./http-client.js";
import { AccessTokenRefresher } from "./internal/access-token-refresher.js";
import { nodeProcess } from "./internal/runtime.js";
import { Transport } from "./internal/transport.js";
import { Invoices } from "./invoice/invoices.js";
import { IVR } from "./ivr/ivr.js";
import { Groups } from "./login-account/groups.js";
import { LoginAccounts } from "./login-account/login-accounts.js";
import { Moh } from "./moh/moh.js";
import { BillingIdentities } from "./org/billing-identities.js";
import { Org } from "./org/org.js";
import { Payments } from "./payment/payments.js";
import { Phones } from "./phone/phones.js";
import { PhoneNumbers } from "./phone-number/phone-numbers.js";
import { FileStorage } from "./storage/storage.js";
import { Users } from "./user/users.js";
import { VERSION } from "./version.js";
import { PersonalVoicemail } from "./voicemail/personal-voicemail.js";
import {
  BrowserWebSocketClient,
  NodeWebSocketClient,
  type NodeWebSocketConstructor,
  type WebSocketClient,
  type WebSocketConstructor,
} from "./websocket-client.js";

/** The environment variable naming the API key file, read in Node when no credentials are given. */
const API_KEY_FILE_ENV = "UBIK_API_KEY_FILE";

export interface UBIKOptions {
  /** Required. The organization the client works in. */
  orgId: string;
  /**
   * The API key the client signs in with. Default, in Node: the key file
   * named by the UBIK_API_KEY_FILE environment variable. Not with authClient.
   */
  credentials?: ApiKeyCredentials;
  /** The app's own token code, instead of credentials. */
  authClient?: AuthClient;
  /** Sends the requests. Default: UBIK.createFetchHttpClient(). */
  httpClient?: HttpClient;
  /**
   * Opens the websockets that follow a file or a conversion. Default, in
   * Node: UBIK.createNodeWebSocketClient(). In a browser there is none: pass
   * UBIK.createBrowserWebSocketClient().
   */
  webSocketClient?: WebSocketClient;
  /** The UBIK API's address. Default: https://ubik.io. */
  host?: string;
  /** Timeout of each API call, in milliseconds. Default: 60 000. File uploads and downloads get 10 minutes. */
  timeoutMs?: number;
}

const transports = new WeakMap<UBIK, Transport>();

/**
 * A UBIK API client for one organization. Create it once and share it: it
 * keeps its access tokens.
 */
export class UBIK {
  /** The UBIK API's address. */
  static readonly DEFAULT_HOST = "https://ubik.io";
  /** The default timeout of each API call, in milliseconds: the UBIK servers' own. */
  static readonly DEFAULT_TIMEOUT_MS = 60_000;

  /** The organization the client works in. */
  readonly orgId: string;
  /** The UBIK API's address, without a trailing slash. */
  readonly host: string;

  /**
   * @throws Error when an option is missing or wrong
   */
  constructor(options: UBIKOptions) {
    if (typeof options?.orgId !== "string" || options.orgId === "") {
      throw new Error("orgId is required");
    }
    if (options.credentials !== undefined && options.authClient !== undefined) {
      throw new Error("Set credentials or authClient, not both");
    }
    const timeoutMs = options.timeoutMs ?? UBIK.DEFAULT_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new Error("timeoutMs must be a positive number");
    }
    this.orgId = options.orgId;
    this.host = parseHost(options.host ?? UBIK.DEFAULT_HOST);

    const process = nodeProcess();
    const userAgent =
      process === undefined
        ? undefined
        : `ubik-typescript/${VERSION} (Node ${process.versions.node})`;
    const httpClient = options.httpClient ?? UBIK.createFetchHttpClient();
    const webSocketClient =
      options.webSocketClient ??
      (process === undefined ? undefined : UBIK.createNodeWebSocketClient());
    const authClient =
      options.authClient ??
      new AccessTokenRefresher(
        options.credentials ?? defaultCredentials(),
        this.host,
        httpClient,
        userAgent,
      );
    transports.set(
      this,
      new Transport({
        host: this.host,
        orgId: this.orgId,
        httpClient,
        webSocketClient,
        authClient,
        usesApiKey: options.authClient === undefined,
        timeoutMs,
        userAgent,
      }),
    );
  }

  /** The organization's call history (CDRs). */
  cdrs(): Cdrs {
    return new Cdrs(transportOf(this));
  }

  /**
   * The conversations of the organization's calls: each call's steps,
   * voicemail and recordings, and the messages people write about it. An API
   * key reads them; writing takes the token of a person signed in to a UBIK
   * app (for now, only UBIK's apps can get one; your apps will be able to
   * soon).
   */
  callConversations(): CallConversations {
    return new CallConversations(transportOf(this));
  }

  /** The files of the CDRs' recordings. */
  recordings(): Recordings {
    return new Recordings(transportOf(this));
  }

  /** The organization's extensions. */
  extensions(): Extensions {
    return new Extensions(transportOf(this));
  }

  /** The organization's virtual receptionists. */
  ivr(): IVR {
    return new IVR(transportOf(this));
  }

  /** The organization's music on hold, and the system music UBIK provides. */
  moh(): Moh {
    return new Moh(transportOf(this));
  }

  /**
   * The organization's files: add, upload, follow, get, list and remove.
   * To make a greeting or an announcement, use audio().upload().
   */
  storage(): FileStorage {
    return new FileStorage(transportOf(this));
  }

  /**
   * The organization's audio files: upload() turns a file into an audio file
   * the phone system can play, whose id virtual receptionists, extensions and
   * phones take.
   */
  audio(): AudioFiles {
    return new AudioFiles(transportOf(this));
  }

  /** The organization's phone numbers. */
  phoneNumbers(): PhoneNumbers {
    return new PhoneNumbers(transportOf(this));
  }

  /** The organization's phones. */
  phones(): Phones {
    return new Phones(transportOf(this));
  }

  /**
   * The organization's users: the people its phones belong to.
   * The login accounts people sign in to UBIK with are loginAccounts().
   */
  users(): Users {
    return new Users(transportOf(this));
  }

  /** The organization's faxes, sent and received: read only. */
  faxes(): Faxes {
    return new Faxes(transportOf(this));
  }

  /** The organization's billing account: its balance, entries and payment proofs. */
  billingAccount(): BillingAccount {
    return new BillingAccount(transportOf(this));
  }

  /**
   * The organization's invoices and credit notes, and what its billing costs:
   * current period, billing schedule, cost history, rates.
   */
  invoices(): Invoices {
    return new Invoices(transportOf(this));
  }

  /** The organization's payments: payment state, receipts, payment methods. */
  payments(): Payments {
    return new Payments(transportOf(this));
  }

  /** The emails that receive the organization's billing emails. */
  billingContacts(): BillingContacts {
    return new BillingContacts(transportOf(this));
  }

  /** The organization's billing identities, which its invoices are split between. */
  billingIdentities(): BillingIdentities {
    return new BillingIdentities(transportOf(this));
  }

  /** The organization's contacts, which every member sees. */
  contacts(): Contacts {
    return new Contacts(transportOf(this));
  }

  /**
   * The signed-in person's own contacts. The authClient gives the token of a
   * person signed in to a UBIK app (for now, only UBIK's apps can get one;
   * your apps will be able to soon): an API key or a client is refused
   * (PermissionDeniedError, 403).
   */
  personalContacts(): PersonalContacts {
    return new PersonalContacts(transportOf(this));
  }

  /**
   * The signed-in person's contact views: ordered lists of extensions and
   * contacts. The authClient gives the token of a person signed in to a UBIK
   * app (for now, only UBIK's apps can get one; your apps will be able to
   * soon): an API key or a client is refused (PermissionDeniedError, 403).
   */
  contactViews(): ContactViews {
    return new ContactViews(transportOf(this));
  }

  /**
   * The CDRs of the signed-in person's own calls. The authClient gives the
   * token of a person signed in to a UBIK app (for now, only UBIK's apps can
   * get one; your apps will be able to soon): an API key or a client is
   * refused (PermissionDeniedError, 403).
   */
  personalCdrs(): PersonalCdrs {
    return new PersonalCdrs(transportOf(this));
  }

  /**
   * The signed-in person's voicemail: the messages of their mailboxes. The
   * authClient gives the token of a person signed in to a UBIK app (for now,
   * only UBIK's apps can get one; your apps will be able to soon): an API key
   * or a client is refused (PermissionDeniedError, 403).
   */
  personalVoicemail(): PersonalVoicemail {
    return new PersonalVoicemail(transportOf(this));
  }

  /** The organization itself. */
  org(): Org {
    return new Org(transportOf(this));
  }

  /**
   * The organization's login accounts: what people sign in to UBIK with. The
   * people its phones belong to are users().
   */
  loginAccounts(): LoginAccounts {
    return new LoginAccounts(transportOf(this));
  }

  /** The organization's groups of login accounts, which can own users, phones, extensions and so on. */
  groups(): Groups {
    return new Groups(transportOf(this));
  }

  /**
   * The default HttpClient, built on fetch.
   *
   * @param fetchFn another fetch function; default: the global fetch
   */
  static createFetchHttpClient(fetchFn?: typeof fetch): HttpClient {
    return new FetchHttpClient(fetchFn);
  }

  /**
   * The default WebSocketClient in Node: its built-in WebSocket (Node 22.3 or
   * later), the token in the Authorization header, never in a URL.
   *
   * @param webSocket another WebSocket constructor that takes headers;
   *   default: the global WebSocket
   */
  static createNodeWebSocketClient(webSocket?: NodeWebSocketConstructor): WebSocketClient {
    return new NodeWebSocketClient(webSocket);
  }

  /**
   * A WebSocketClient for a web page, never the default: a browser can't put
   * headers on a websocket, so the token goes in the access_token URL
   * parameter, the subscribe routes' second way to take it. Only pages on
   * UBIK's own site pass the routes' Origin check.
   *
   * @param webSocket another WebSocket constructor; default: the global WebSocket
   */
  static createBrowserWebSocketClient(webSocket?: WebSocketConstructor): WebSocketClient {
    return new BrowserWebSocketClient(webSocket);
  }
}

/** The client's transport, for the modules. Not part of the public API. */
export function transportOf(ubik: UBIK): Transport {
  const transport = transports.get(ubik);
  if (transport === undefined) {
    throw new Error("Not a UBIK client");
  }
  return transport;
}

function parseHost(host: string): string {
  const trimmed = host.replace(/\/+$/, "");
  if (!trimmed.startsWith("https://") && !trimmed.startsWith("http://")) {
    throw new Error("host must start with https://");
  }
  return trimmed;
}

function defaultCredentials(): ApiKeyCredentials {
  const process = nodeProcess();
  if (process === undefined) {
    throw new Error("Set credentials or authClient");
  }
  const path = process.env[API_KEY_FILE_ENV];
  if (path === undefined || path === "") {
    throw new Error(
      `Set credentials or authClient, or the ${API_KEY_FILE_ENV} environment variable`,
    );
  }
  return ApiKeyCredentials.fromFile(path);
}
