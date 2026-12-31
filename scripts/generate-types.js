// Writes the API types of each module from the pinned OpenAPI files in
// test/openapi/. The generated files are committed: `npm run generate` after a
// change to an OpenAPI file, then review the diff. `--check` writes nothing and
// fails when a generated file isn't what the OpenAPI file gives (CI runs it).
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = new URL("..", import.meta.url);

const LICENSE = `/*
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
`;

/**
 * One entry per module.
 * - skip: request schemas (written by hand on the core's list types) and the
 *   list answer (the module turns it into pages).
 * - enums: the name of each enum, by "Schema.field" (the OpenAPI file has
 *   them inline). Names are the Java library's. Where Java has none, the name
 *   comes from the schema that holds the enum: CDRFieldName is the file's
 *   Operation.field_name for this list; TotalsResourceType,
 *   OutboundTotalsResourceType, TotalsFieldName, TotalsOperator and
 *   OutboundResourceType come from TotalsRequest, OutboundTotalsRequest,
 *   TotalsOperation and OutboundResourceRef. A response enum is
 *   open: new values can come. A request enum is closed: the API refuses
 *   other values. `core` names a type of src/list.ts that already has the
 *   enum's values: checked against it, not written. `plain`: typed string,
 *   as Java types it (a version string, not a list of kinds). `allow`: values
 *   the file lists that the named enum leaves out (Sort's "", the default
 *   order, which a caller gets by leaving the sort out). A named enum schema
 *   (Org's Activation) is keyed by its own name and keeps it, and its
 *   description.
 * Any schema shape this script can't type exactly stops it.
 * - namespace: the module's class and the file holding it. Its types are
 *   written in types.ts under the file's names, then listed in a namespace of
 *   the class's name, between the markers in that file (PhoneNumbers.Holiday,
 *   Extensions.Holiday): two modules never share a type, not even one of the
 *   same shape, and need no prefix.
 *   The file imports the types as `import type * as Types from "./types.js"`.
 * - snapshots: which snapshot shape each resource type has. The OpenAPI file
 *   says it only in prose (TimelineResource.snapshot's description).
 */
const MODULES = [
  {
    openapi: "test/openapi/call-history.yaml",
    types: "src/cdr/types.ts",
    namespace: { file: "src/cdr/cdrs.ts", name: "Cdrs" },
    snapshotHelpers: "src/cdr/snapshots.ts",
    // The totals requests are typed by hand without org_id, which the client
    // sends, and their list_query on the core's Sort and Limit: their filters
    // are generated.
    skip: [
      "ListCDRRequest",
      "ListQuery",
      "Operation",
      "ListCDRResponse",
      "TotalsRequest",
      "OutboundTotalsRequest",
      // By hand on the core's Sort, which adds the empty field_name.
      "TotalsListQuery",
      // The personal CDRs' requests, by hand without org_id; the socket
      // messages are the subscription engine's.
      "ListMeCDRRequest",
      "MeListQuery",
      "MeOperation",
      "ListMeCDRResponse",
      "UpdateMeCDRRequest",
      "UpdateMeCDRsRequest",
      "SocketMessage",
    ],
    enums: {
      "Operation.field_name": { name: "CDRFieldName", request: true },
      "Operation.operator": { core: "Operator" },
      // "" is the same as leaving resource_type out.
      "TotalsRequest.resource_type": { name: "TotalsResourceType", request: true, allow: [""] },
      "OutboundTotalsRequest.resource_type": {
        name: "OutboundTotalsResourceType",
        request: true,
        allow: [""],
      },
      "TotalsOperation.field_name": { name: "TotalsFieldName", request: true },
      // Not src/list.ts's Operator: the totals filters take only =, >= and <.
      "TotalsOperation.operator": { name: "TotalsOperator", request: true },
      // The sort takes only the start: the totals are not sorted, it changes nothing.
      "TotalsListQuery.sort.field_name": {
        name: "TotalsSortFieldName",
        request: true,
        allow: [""],
      },
      "OutboundResourceRef.resource_type": { name: "OutboundResourceType" },
      "CDRItem.direction": { name: "Direction" },
      "CDRDetail.direction": { name: "Direction" },
      "CDRItem.answered_by": { name: "AnsweredBy" },
      "CDRDetail.answered_by": { name: "AnsweredBy" },
      "CDRDetail.hangup_by": { name: "HangupBy" },
      "LinkItem.kind": { name: "LinkKind" },
      "LinkItem.relation": { name: "LinkRelation" },
      "ResourceRef.resource_type": { name: "ResourceType" },
      "RecordingItem.state": { name: "RecordingState" },
      "RecordingChannel.side": { name: "Side" },
      "Recording.state": { name: "RecordingState" },
      "MeOperation.field_name": { name: "MeCDRFieldName", request: true },
      "MeOperation.operator": { core: "Operator" },
      "MeCDRDetail.direction": { name: "Direction" },
      "MeCDRDetail.answered_by": { name: "AnsweredBy" },
      "MeCDRDetail.hangup_by": { name: "HangupBy" },
      "MeCDRDetail.missed_call_state": { name: "MissedCallState" },
      // The only state a missed call can be given.
      "MissedCallUpdate.missed_call_state.value": { name: "MissedCallUpdateState", request: true },
      // Named as contacts' notice: ChangeNotice's resource_type, and action.
      "ChangeNotice.resource_type": { name: "ChangeNoticeResourceType" },
      "ChangeNotice.action": { name: "Action" },
      "SocketMessage.type": { plain: true },
      "Quality.state": { name: "QualityState" },
      "QualityLeg.side": { name: "QualityLegSide" },
    },
    snapshots: {
      schema: "TimelineResource",
      field: "snapshot",
      shapes: {
        PHONE: "PhoneSnapshot",
        PHONE_NUMBER: "PhoneNumberSnapshot",
        EXTENSION: "ExtensionSnapshot",
        IVR: "IVRSnapshot",
      },
    },
  },
  {
    openapi: "test/openapi/extensions.yaml",
    types: "src/extension/types.ts",
    namespace: { file: "src/extension/extensions.ts", name: "Extensions" },
    skip: [
      "ListExtensionRequest",
      "AddExtensionRequest",
      "UpdateExtensionRequest",
      "ListQuery",
      "Filter",
      "Operation",
      "Sort",
      "Limit",
    ],
    enums: {
      "Operation.field_name": { name: "ExtensionFieldName", request: true },
      "Operation.operator": { core: "Operator" },
      "Sort.field_name": { name: "ExtensionFieldName", request: true, allow: [""] },
      "Holiday.type": { name: "HolidayType" },
      "ExtensionHoliday.type": { name: "HolidayType" },
    },
  },
  {
    openapi: "test/openapi/virtual-receptionists.yaml",
    types: "src/ivr/types.ts",
    namespace: { file: "src/ivr/ivr.ts", name: "IVR" },
    skip: [
      "ListIVRRequest",
      "AddIVRRequest",
      "UpdateIVRRequest",
      "ListQuery",
      "Filter",
      "Operation",
      "Sort",
      "Limit",
    ],
    enums: {
      "Operation.field_name": { name: "IVRFieldName", request: true },
      "Operation.operator": { core: "Operator" },
      "Sort.field_name": { name: "IVRFieldName", request: true, allow: [""] },
      // en or fr, closed in the answer too, as the billing modules' Language.
      "AddIVRRequest.language": { name: "Language", request: true },
      "DescriptorUpdate.language.value": { name: "Language", request: true },
      "GetIVRResponse.language": { name: "Language", request: true },
      // One name for an option's type, sent and read, open as phone numbers'
      // DestinationType: a new kind of destination can come.
      "TransferConfig.type": { name: "TransferType" },
      "IVRTransferConfig.type": { name: "TransferType" },
    },
  },
  {
    openapi: "test/openapi/contacts.yaml",
    types: "src/contact/types.ts",
    namespace: { file: "src/contact/contacts.ts", name: "Contacts" },
    // The requests that carry org_id or wrap update and list_query are
    // written by hand; the socket messages are the subscription engine's.
    skip: [
      "AddContactRequest",
      "UpdateContactRequest",
      "UpdatePersonalContactRequest",
      "UpdateContactViewRequest",
      "ListContactRequest",
      "ListPersonalContactRequest",
      "ListContactViewRequest",
      // The lists' answers, turned into pages. The namespace keeps these two
      // names for what the searches answer, as before the lists had a seq.
      "ListContactResponse",
      "ListPersonalContactResponse",
      "ContactListQuery",
      "ContactOperation",
      "ContactViewListQuery",
      "ContactViewOperation",
      "Operator",
      "Values",
      "Limit",
      "SocketMessage",
    ],
    enums: {
      // The organization and personal contact lists take the same fields.
      "ContactOperation.field_name": { name: "ContactFieldName", request: true },
      "ContactListQuery.sort.field_name": { name: "ContactFieldName", request: true, allow: [""] },
      "ContactViewOperation.field_name": { name: "ContactViewFieldName", request: true },
      "ContactViewListQuery.sort.field_name": {
        name: "ContactViewFieldName",
        request: true,
        allow: [""],
      },
      Operator: { core: "Operator" },
      // One name for a member's kind, sent and read, open as IVR's
      // TransferType: a new kind of member can come. Named after the Member
      // schema (the service's constants are ResourceType*).
      "Member.resource_type": { name: "MemberResourceType" },
      "ViewMember.resource_type": { name: "MemberResourceType" },
      // Other values than a member's (CONTACT_VIEW, no EXTENSION): named
      // after the ChangeNotice schema. action: the service's Action*.
      "ChangeNotice.resource_type": { name: "ChangeNoticeResourceType" },
      "ChangeNotice.action": { name: "Action" },
      "SocketMessage.type": { plain: true },
    },
  },
  {
    openapi: "test/openapi/voicemail.yaml",
    types: "src/voicemail/types.ts",
    namespace: { file: "src/voicemail/personal-voicemail.ts", name: "PersonalVoicemail" },
    // The requests that carry org_id or wrap update and list_query are
    // written by hand (MeOperation is generated: the list's Operation has
    // !=, which this list refuses); the socket messages are the subscription
    // engine's.
    skip: [
      "ListMeVoicemailRequest",
      "UpdateMeMessageRequest",
      "MeListQuery",
      "MeFilter",
      "MeSort",
      "Limit",
      "SocketMessage",
    ],
    enums: {
      "MeOperation.field_name": { name: "VoicemailFieldName", request: true },
      // No != (the list's Operator has it): named as CDR totals' TotalsOperator.
      "MeOperation.operator": { name: "VoicemailOperator", request: true },
      // The sort takes only the creation time (named as InvoiceSortFieldName).
      "MeSort.field_name": { name: "VoicemailSortFieldName", request: true, allow: [""] },
      // The message's voicemail_state, the same in the list and the message.
      "GetMeMessageResponse.voicemail_state": { name: "VoicemailState" },
      "GetMeMessageWithTranscriptionResponse.voicemail_state": { name: "VoicemailState" },
      // Named as contacts' notice: ChangeNotice's resource_type, and action.
      "ChangeNotice.resource_type": { name: "ChangeNoticeResourceType" },
      "ChangeNotice.action": { name: "Action" },
      "SocketMessage.type": { plain: true },
    },
  },
  {
    openapi: "test/openapi/call-conversations.yaml",
    types: "src/call-conversation/types.ts",
    namespace: {
      file: "src/call-conversation/call-conversations.ts",
      name: "CallConversations",
    },
    // The request bodies are inline in the file: AddMessageRequest is written
    // by hand. The socket messages are the subscription engine's.
    skip: ["SocketMessage"],
    enums: {
      // Named as the call history's ResourceRef.resource_type.
      "ResourceRef.resource_type": { name: "ResourceType" },
      // Named as contacts' notice: ChangeNotice's resource_type, and action.
      "ChangeNotice.resource_type": { name: "ChangeNoticeResourceType" },
      "ChangeNotice.action": { name: "Action" },
      "SocketMessage.type": { plain: true },
    },
  },
  {
    openapi: "test/openapi/files.yaml",
    types: "src/storage/types.ts",
    namespace: { file: "src/storage/storage.ts", name: "FileStorage" },
    // The upload's multipart body and the subscribe messages are the
    // library's own work: not types of the API calls.
    skip: [
      "PublicListFileRequest",
      "PublicAddFileRequest",
      "ListFileResponse",
      "ListQuery",
      "Filter",
      "Operation",
      "Sort",
      "Limit",
      "UploadRequest",
      "SubscribeMessage",
    ],
    enums: {
      "Operation.field_name": { name: "FileFieldName", request: true },
      "Operation.operator": { core: "Operator" },
      "Sort.field_name": { name: "FileFieldName", request: true, allow: [""] },
      Status: { name: "Status" },
      "SubscribeMessage.type": { plain: true },
    },
  },
  {
    openapi: "test/openapi/audio-files.yaml",
    types: "src/audio/types.ts",
    namespace: { file: "src/audio/audio.ts", name: "AudioFiles" },
    skip: ["AddAudioFileRequest", "SubscribeMessage"],
    enums: {
      // Always AUDIO_FILE_CONVERTED (or empty in a message): a word, not a kind to switch on.
      "AddAudioFileResponse.context": { plain: true },
      "ConversionUpdateAudioFile.context": { plain: true },
      // The converted audio file's storage status: ringostorage.Status in the
      // service, the files' Status schema (files.yaml), so the same name as
      // FileStorage.Status. The conversion's step (converter.Status) is
      // another enum: ConversionStatus.
      "AddAudioFileResponse.status": { name: "Status" },
      // Empty when the message names the file by id alone.
      "ConversionUpdateAudioFile.status": { name: "Status", allow: [""] },
      "ConversionUpdate.status": { name: "ConversionStatus" },
      "SubscribeMessage.type": { plain: true },
    },
  },
  {
    openapi: "test/openapi/music-on-hold.yaml",
    types: "src/moh/types.ts",
    namespace: { file: "src/moh/moh.ts", name: "Moh" },
    skip: [
      "ListMohRequest",
      "AddMohRequest",
      "UpdateMohRequest",
      "ListQuery",
      "Filter",
      "Operation",
      "Sort",
      "Limit",
    ],
    enums: {
      "Operation.field_name": { name: "MohFieldName", request: true },
      "Operation.operator": { core: "Operator" },
      "Sort.field_name": { name: "MohFieldName", request: true, allow: [""] },
      // One name for a file's type, sent and read, open as IVR's TransferType.
      "AudioFileUpdate.file_type": { name: "AudioFileType" },
      "AudioFile.file_type": { name: "AudioFileType" },
      "SystemAudioFile.id": { name: "SystemAudioFileID" },
    },
  },
  {
    openapi: "test/openapi/phone-numbers.yaml",
    types: "src/phone-number/types.ts",
    namespace: { file: "src/phone-number/phone-numbers.ts", name: "PhoneNumbers" },
    skip: [
      "PublicListPhoneNumberRequest",
      "UpdatePhoneNumberRequest",
      "ValidateEmergencyAddressRequest",
      "PublicListQuery",
      "PublicFilter",
      "PublicOperation",
      "PublicSort",
      "PublicLimit",
    ],
    enums: {
      "PublicOperation.field_name": { name: "PhoneNumberFieldName", request: true },
      "PublicOperation.operator": { core: "Operator" },
      "PublicSort.field_name": { name: "PhoneNumberFieldName", request: true, allow: [""] },
      "GetPhoneNumberResponse.type": { name: "PhoneNumberType" },
      "GetPhoneNumberResponse.status": { name: "PhoneNumberStatus" },
      "PublicIncomingCalls.destination_type": { name: "DestinationType" },
      "PublicHoliday.type": { name: "HolidayType" },
      "Holiday.type": { name: "HolidayType" },
      "Holiday.incoming_calls.destination_type": { name: "DestinationType" },
    },
  },
  {
    openapi: "test/openapi/fax.yaml",
    types: "src/fax/types.ts",
    namespace: { file: "src/fax/faxes.ts", name: "Faxes" },
    skip: ["ListFaxRequest", "ListQuery", "Operation"],
    enums: {
      "Operation.field_name": { name: "FaxFieldName", request: true },
      "Operation.operator": { core: "Operator" },
      Direction: { name: "Direction" },
      Status: { name: "Status" },
      FailureReason: { name: "FailureReason" },
    },
  },
  {
    openapi: "test/openapi/billing-account.yaml",
    types: "src/billing-account/types.ts",
    namespace: { file: "src/billing-account/billing-account.ts", name: "BillingAccount" },
    skip: ["CustomerListEntriesRequest", "CustomerOperator"],
    enums: {
      "CustomerListEntriesRequest.list_query.filter.operation_list[].field_name": {
        name: "EntryFieldName",
        request: true,
      },
      "CustomerListEntriesRequest.list_query.sort.field_name": {
        name: "EntryFieldName",
        request: true,
        allow: [""],
      },
      CustomerOperator: { core: "Operator" },
      Language: { name: "Language", request: true },
      CustomerKind: { name: "CustomerKind" },
      InvoiceKind: { name: "InvoiceKind" },
      CustomerLineType: { name: "CustomerLineType" },
      ReceiptStatus: { name: "ReceiptStatus" },
      ProofKind: { name: "ProofKind" },
      ProofStatus: { name: "ProofStatus" },
    },
  },
  {
    openapi: "test/openapi/billing-invoices.yaml",
    types: "src/invoice/types.ts",
    namespace: { file: "src/invoice/invoices.ts", name: "Invoices" },
    skip: ["CustomerListInvoiceRequest"],
    enums: {
      "CustomerListInvoiceRequest.list_query.filter.operation_list[].field_name": {
        name: "InvoiceFieldName",
        request: true,
      },
      "CustomerListInvoiceRequest.list_query.filter.operation_list[].operator": {
        core: "Operator",
      },
      // The sort takes every field of the filter but status.
      "CustomerListInvoiceRequest.list_query.sort.field_name": {
        name: "InvoiceSortFieldName",
        request: true,
        allow: [""],
      },
      Language: { name: "Language", request: true },
      InvoiceStatus: { name: "InvoiceStatus" },
      InvoiceLineKind: { name: "InvoiceLineKind" },
      InvoiceTaxBasis: { name: "InvoiceTaxBasis" },
      "PeriodDay.kind": { name: "PeriodDayKind" },
      "PeriodChange.subject_type": { name: "SubjectType" },
      "PeriodChange.change": { name: "Change" },
      "CostPeriod.kind": { name: "CostPeriodKind" },
    },
  },
  {
    openapi: "test/openapi/billing-payments.yaml",
    types: "src/payment/types.ts",
    namespace: { file: "src/payment/payments.ts", name: "Payments" },
    skip: ["ListPaymentMethodRequest", "ListReceiptRequest"],
    enums: {
      "ListPaymentMethodRequest.list_query.filter.operation_list[].field_name": {
        name: "PaymentMethodFieldName",
        request: true,
      },
      "ListPaymentMethodRequest.list_query.filter.operation_list[].operator": { core: "Operator" },
      "ListPaymentMethodRequest.list_query.sort.field_name": {
        name: "PaymentMethodFieldName",
        request: true,
        allow: [""],
      },
      "ListReceiptRequest.list_query.filter.operation_list[].field_name": {
        name: "ReceiptFieldName",
        request: true,
      },
      "ListReceiptRequest.list_query.sort.field_name": {
        name: "ReceiptFieldName",
        request: true,
        allow: [""],
      },
      // The receipt list's filters take = only: the file's own Operator, not src/list.ts's.
      Operator: { name: "Operator", request: true },
      Language: { name: "Language", request: true },
      TriggerKind: { name: "TriggerKind" },
      ReceiptStatus: { name: "ReceiptStatus" },
      "PaymentMethodResponse.type": { name: "PaymentMethodType" },
    },
  },
  {
    openapi: "test/openapi/billing-contacts.yaml",
    types: "src/billing-contact/types.ts",
    namespace: { file: "src/billing-contact/billing-contacts.ts", name: "BillingContacts" },
    skip: [],
    enums: {
      Language: { name: "Language", request: true },
      Source: { name: "Source" },
    },
  },
  {
    openapi: "test/openapi/organization.yaml",
    types: "src/org/types.ts",
    namespace: { file: "src/org/org.ts", name: "Org" },
    // The billing identities' list query is src/list.ts's.
    skip: [
      "ListBillingIdentityRequest",
      "BillingIdentityListQuery",
      "BillingIdentityOperation",
      "Operator",
      "Values",
      "Limit",
    ],
    enums: {
      Activation: { name: "Activation" },
      "BillingIdentityOperation.field_name": { name: "BillingIdentityFieldName", request: true },
      "BillingIdentityListQuery.sort.field_name": {
        name: "BillingIdentityFieldName",
        request: true,
        allow: [""],
      },
      Operator: { core: "Operator" },
    },
  },
  {
    openapi: "test/openapi/phones.yaml",
    types: "src/phone/types.ts",
    namespace: { file: "src/phone/phones.ts", name: "Phones" },
    skip: [
      "PublicListPhoneRequest",
      "AddPhoneRequest",
      "UpdatePhoneRequest",
      "PublicPhoneListQuery",
      "PublicPhoneFilter",
      "PublicPhoneOperation",
      "PublicPhoneSort",
      "Limit",
      "Operator",
    ],
    enums: {
      "PublicPhoneOperation.field_name": { name: "PhoneFieldName", request: true },
      Operator: { core: "Operator" },
      "PublicPhoneSort.field_name": { name: "PhoneFieldName", request: true, allow: [""] },
      "UpdateAddressValue.value.country_code": {
        name: "EmergencyAddressCountryCode",
        request: true,
      },
    },
  },
  {
    openapi: "test/openapi/users.yaml",
    types: "src/user/types.ts",
    namespace: { file: "src/user/users.ts", name: "Users" },
    // The list query is src/list.ts's.
    skip: ["ListUserRequest", "ListQuery", "Filter", "Operation", "Sort", "Limit"],
    enums: {
      "Operation.field_name": { name: "UserFieldName", request: true },
      "Operation.operator": { core: "Operator" },
      "Sort.field_name": { name: "UserFieldName", request: true, allow: [""] },
    },
  },
  {
    openapi: "test/openapi/authentication.yaml",
    types: "src/login-account/types.ts",
    namespace: { file: "src/login-account/login-accounts.ts", name: "LoginAccounts" },
    // The token schemas are the AuthClient's (src/auth-client.ts), written by hand.
    skip: [
      "GetTokenRequest",
      "GetTokenSuccessResponse",
      "GetTokenErrorResponsePayload",
      "ListUserRequest",
      "SearchUserRequest",
      "ListQuery",
      "Filter",
      "Operation",
      "Sort",
      "Limit",
      // The groups' list query is src/list.ts's.
      "ListGroupRequest",
      "GroupListQuery",
      "GroupFilter",
      "GroupOperation",
      "GroupSort",
    ],
    enums: {
      "GroupOperation.field_name": { name: "GroupFieldName", request: true },
      "GroupOperation.operator": { core: "Operator" },
      "GroupSort.field_name": { name: "GroupFieldName", request: true, allow: [""] },
      "Operation.field_name": { name: "UserFieldName", request: true },
      "Operation.operator": { core: "Operator" },
      "Sort.field_name": { name: "UserFieldName", request: true, allow: [""] },
      "GetUserResponse.picture_source": { name: "PictureSource" },
      "MFAConfig.method": { name: "MFAMethod" },
      // The token schemas' enums: checked, not written (the AuthClient's).
      "GetTokenRequest.grant_type": { plain: true },
      "GetTokenSuccessResponse.token_type": { plain: true },
      "GetTokenErrorResponsePayload.error": { plain: true },
    },
  },
  {
    openapi: "test/openapi/webhooks.yaml",
    types: "src/webhook/types.ts",
    namespace: { file: "src/webhook/events.ts", name: "Webhooks" },
    skip: [],
    enums: {
      "CDRAddEvent.type": { name: "WebhookEventType" },
      "CDRAddEvent.api_version": { plain: true },
    },
  },
];

const OPEN_OBJECT = "{ [key: string]: unknown }";

function fail(message) {
  throw new Error(`generate-types: ${message}`);
}

function refName(ref) {
  const prefix = "#/components/schemas/";
  if (!ref.startsWith(prefix)) {
    fail(`unexpected $ref ${ref}`);
  }
  return ref.slice(prefix.length);
}

function comment(text, indent = "") {
  if (typeof text !== "string" || text.trim() === "") {
    return "";
  }
  const lines = text.trim().replaceAll("*/", "*\\/").split("\n");
  return `${indent}/**\n${lines.map((line) => `${indent} *${line === "" ? "" : ` ${line}`}`).join("\n")}\n${indent} */\n`;
}

function isNullable(schema) {
  return schema.nullable === true;
}

function generate(module) {
  const document = parse(readFileSync(new URL(module.openapi, root), "utf8"));
  const schemas = document.components?.schemas ?? fail("no components.schemas");
  const enums = new Map(); // name → {values, request, description}
  const used = new Set();

  const typeOf = (schema, where) => {
    if (schema.const !== undefined) {
      fail(`${where}: const isn't handled`);
    }
    let type;
    if (schema.$ref !== undefined) {
      type = refName(schema.$ref);
    } else if (schema.allOf !== undefined) {
      if (schema.allOf.length !== 1 || schema.allOf[0].$ref === undefined) {
        fail(`${where}: only allOf with one $ref is handled`);
      }
      type = refName(schema.allOf[0].$ref);
    } else if (schema.anyOf !== undefined || schema.oneOf !== undefined) {
      const snapshots = module.snapshots;
      if (where !== `${snapshots?.schema}.${snapshots?.field}`) {
        fail(`${where}: anyOf/oneOf is only handled for the snapshot field`);
      }
      type = OPEN_OBJECT;
    } else if (schema.enum !== undefined) {
      const entry = module.enums[where] ?? fail(`${where}: enum without a name in MODULES`);
      used.add(where);
      if (!schema.enum.every((value) => typeof value === "string")) {
        fail(`${where}: only string enum values are handled`);
      }
      const values = schema.enum.filter((value) => !(entry.allow ?? []).includes(value));
      for (const value of entry.allow ?? []) {
        if (!schema.enum.includes(value)) {
          fail(`${where}: allows ${JSON.stringify(value)}, which isn't in the file`);
        }
      }
      if (entry.plain === true) {
        return isNullable(schema) ? "string | null" : "string";
      }
      if (entry.core !== undefined) {
        if (!inSkipped) {
          fail(`${where}: a core enum is only handled in a skipped schema`);
        }
        const core = coreValues(entry.core);
        if (core.slice().sort().join("|") !== values.slice().sort().join("|")) {
          fail(`${where}: the file's ${values.join(" ")} aren't src/list.ts's ${entry.core}`);
        }
        return entry.core;
      }
      const known = enums.get(entry.name);
      if (known !== undefined && known.values.join("|") !== values.join("|")) {
        fail(`${where}: ${entry.name} has other values elsewhere`);
      }
      enums.set(entry.name, { values, request: entry.request === true });
      type = entry.name;
    } else {
      switch (schema.type) {
        case "string":
          type = "string";
          break;
        case "integer":
        case "number":
          type = "number";
          break;
        case "boolean":
          type = "boolean";
          break;
        case "array": {
          const item = typeOf(schema.items ?? fail(`${where}: array without items`), `${where}[]`);
          type = /[ |]/.test(item) && item !== OPEN_OBJECT ? `(${item})[]` : `${item}[]`;
          break;
        }
        case "object":
          if (![undefined, true, false].includes(schema.additionalProperties)) {
            fail(`${where}: additionalProperties as a schema isn't handled`);
          }
          type =
            schema.properties === undefined
              ? OPEN_OBJECT
              : `{\n${members(schema, where, "    ").join("")}  }`;
          break;
        default:
          fail(`${where}: unknown type ${JSON.stringify(schema.type)}`);
      }
    }
    return isNullable(schema) ? `${type} | null` : type;
  };

  /** The fields of an object schema, one declaration each. */
  const members = (schema, where, indent) => {
    const required = new Set(schema.required ?? []);
    const list = Object.entries(schema.properties ?? {}).map(([field, property]) => {
      const description = property.description ?? schemaDescription(schemas, property);
      const optional = required.has(field) ? "" : "?";
      return `${comment(description, indent)}${indent}${field}${optional}: ${typeOf(property, `${where}.${field}`)};\n`;
    });
    if (schema.additionalProperties === true) {
      list.push(`${indent}/** Other fields can appear. */\n${indent}[key: string]: unknown;\n`);
    }
    return list;
  };

  let inSkipped = false;
  const declarations = [];
  for (const [name, schema] of Object.entries(schemas)) {
    if (module.skip.includes(name)) {
      // Not written (typed by hand), but every enum in it, at any depth, is checked.
      inSkipped = true;
      typeOf(schema, name);
      inSkipped = false;
      continue;
    }
    if (schema.type === "string") {
      if (schema.enum !== undefined) {
        const entry =
          module.enums[name] ?? fail(`${name}: a named enum schema without its name in MODULES`);
        if (entry.name !== name) {
          fail(`${name}: a named enum schema keeps its own name, not ${entry.name}`);
        }
        if (entry.plain === true || entry.core !== undefined) {
          fail(`${name}: a named enum schema is written under its name, never plain or core`);
        }
        typeOf(schema, name);
        enums.get(name).description = schema.description;
        continue;
      }
      declarations.push(`${comment(schema.description)}export type ${name} = string;\n`);
      continue;
    }
    if (schema.type === "array") {
      declarations.push(
        `${comment(schema.description)}export type ${name} = ${typeOf(schema, name)};\n`,
      );
      continue;
    }
    if (schema.type !== "object") {
      fail(`${name}: type ${schema.type} not handled`);
    }
    if (![undefined, true, false].includes(schema.additionalProperties)) {
      fail(`${name}: additionalProperties as a schema isn't handled`);
    }
    declarations.push(
      `${comment(schema.description)}export interface ${name} {\n${members(schema, name, "  ").join("")}}\n`,
    );
  }

  for (const where of Object.keys(module.enums)) {
    if (!used.has(where)) {
      fail(`${where} is in MODULES but isn't an enum in ${module.openapi}`);
    }
  }

  const enumDeclarations = [...enums].map(([name, { values, request, description }]) => {
    const union = values.map((value) => JSON.stringify(value)).join(" | ");
    const known = request
      ? "The values the API accepts."
      : "The values known to this library; new values can come, as they are.";
    const type = request ? union : `${union} | (string & {})`;
    if (description !== undefined) {
      return `${comment(`${description.trim()}\n\n${known}`)}export type ${name} = ${type};\n`;
    }
    return `/** ${known} */\nexport type ${name} = ${type};\n`;
  });

  const typesText = [...enumDeclarations, ...declarations].join("\n");
  const header = `${LICENSE}\n// Generated by scripts/generate-types.js from ${module.openapi}. Do not edit:\n// change the OpenAPI file, then run \`npm run generate\`.\n\n`;
  const outputs = [{ path: module.types, text: header + typesText }];
  if (module.namespace !== undefined) {
    const names = [...typesText.matchAll(/^export (?:type|interface) (\w+)/gm)].map((m) => m[1]);
    outputs.push({
      path: module.namespace.file,
      text: withNamespace(module, names),
    });
  }
  if (module.snapshotHelpers !== undefined) {
    outputs.push({
      path: module.snapshotHelpers,
      text: header + snapshotHelpers(module, schemas),
    });
  }
  return outputs;
}

const START = "// generate-types:namespace:start";
const END = "// generate-types:namespace:end";

/**
 * The class's file with, between its markers, the namespace listing every type
 * of types.ts under the class's name.
 */
function withNamespace(module, names) {
  const { file, name } = module.namespace;
  const source = readFileSync(new URL(file, root), "utf8");
  const start = source.indexOf(START);
  const end = source.indexOf(END);
  if (start === -1 || end === -1 || end < start) {
    fail(`${file}: no ${START} … ${END} markers`);
  }
  if (source.lastIndexOf(START) !== start || source.lastIndexOf(END) !== end) {
    fail(`${file}: more than one ${START} … ${END} block`);
  }
  if (!source.includes('import type * as Types from "./types.js";')) {
    fail(`${file}: needs import type * as Types from "./types.js"`);
  }
  const block = `${START}
// Generated by scripts/generate-types.js from ${module.openapi}: its types,
// as ${name}.<type>. Do not edit: run \`npm run generate\`.
export declare namespace ${name} {
${names.map((n) => `  export type ${n} = Types.${n};`).join("\n")}
}
`;
  return source.slice(0, start) + block + source.slice(end);
}

/** The description of a field whose schema is a $ref or allOf: the target's. */
function schemaDescription(schemas, property) {
  const ref = property.$ref ?? property.allOf?.[0]?.$ref;
  return ref === undefined ? undefined : schemas[refName(ref)]?.description;
}

function snapshotHelpers(module, schemas) {
  const { schema, field, shapes } = module.snapshots;
  const property = schemas[schema]?.properties?.[field] ?? fail(`no ${schema}.${field}`);
  const listed = (property.anyOf ?? fail(`${schema}.${field} isn't an anyOf`)).map((s) =>
    refName(s.$ref),
  );
  const mapped = Object.values(shapes);
  if (listed.slice().sort().join() !== mapped.slice().sort().join()) {
    fail(`${schema}.${field} lists ${listed.join(", ")}; MODULES maps ${mapped.join(", ")}`);
  }
  const imports = [...mapped, schema].sort();
  const functions = Object.entries(shapes).map(([type, shape]) => {
    const fn = shape.charAt(0).toLowerCase() + shape.slice(1);
    const name = fn.replace(/^iVR/, "ivr");
    return `/**
 * The ${type} resource as it was during the call: set when its type is ${type},
 * undefined otherwise.
 */
export function ${name}(resource: ${schema}): ${shape} | undefined {
  return resource.type === ${JSON.stringify(type)} ? objectOf(resource.${field}) as ${shape} | undefined : undefined;
}
`;
  });
  return `import type { ${imports.join(", ")} } from "./types.js";

${functions.join("\n")}
function objectOf(value: unknown): object | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
`;
}

function format(path, text) {
  const biome = fileURLToPath(new URL("node_modules/@biomejs/biome/bin/biome", root));
  return execFileSync(process.execPath, [biome, "format", `--stdin-file-path=${path}`], {
    cwd: fileURLToPath(root),
    input: text,
    encoding: "utf8",
  });
}

/** The values of `export type <name> = "a" | "b";` in src/list.ts. */
function coreValues(name) {
  const source = readFileSync(new URL("src/list.ts", root), "utf8");
  const match = new RegExp(`export type ${name} =\\s*([^;]+);`).exec(source);
  if (match === null) {
    fail(`no type ${name} in src/list.ts`);
  }
  return match[1]
    .split("|")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((part) => JSON.parse(part));
}

export { generate, MODULES };

// Run, not imported (tests import generate). Real paths: a symlinked path
// must still run.
if (
  process.argv[1] !== undefined &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
) {
  main();
}

function main() {
  const check = process.argv.includes("--check");
  let stale = 0;
  for (const module of MODULES) {
    for (const { path, text } of generate(module)) {
      const formatted = format(path, text);
      const file = new URL(path, root);
      if (check) {
        let current = "";
        try {
          current = readFileSync(file, "utf8");
        } catch {}
        if (current !== formatted) {
          console.error(`${path} isn't what ${module.openapi} gives: run npm run generate`);
          stale++;
        }
      } else {
        writeFileSync(file, formatted);
        console.log(`wrote ${path}`);
      }
    }
  }
  if (stale > 0) {
    process.exit(1);
  }
  if (check) {
    console.log("generated files are up to date");
  }
}
