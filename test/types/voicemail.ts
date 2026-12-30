// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the voicemail types. A line marked @ts-expect-error must fail.
import {
  NotFoundError,
  type PersonalVoicemail,
  type Subscription,
  type UBIK,
  UBIKError,
} from "@ubik-io/ubik";

export async function voicemail(ubik: UBIK): Promise<void> {
  const mailboxes = ubik.personalVoicemail();
  const unread: PersonalVoicemail.ListPersonalVoicemailQuery = {
    filter: { operation_list: [{ field_name: "is_archived", operator: "=", values: ["false"] }] },
  };
  const count: number = (await mailboxes.list(unread)).total;
  void count;
  const page: PersonalVoicemail.PersonalVoicemailPage = await mailboxes.list(unread);
  const own: PersonalVoicemail.DstExtension[] = page.dst_extension_list;
  void own;
  const next: PersonalVoicemail.PersonalVoicemailPage | null = await page.getNextPage();
  void next?.dst_extension_list;
  const numbers: PersonalVoicemail.MailboxSeq[] = page.seq_list;
  void numbers;
  const query: PersonalVoicemail.ListPersonalVoicemailQuery = {
    filter: {
      operation_list: [
        { field_name: "creation_timestamp_milli", operator: ">=", values: ["1765000000000"] },
      ],
    },
    sort: { field_name: "creation_timestamp_milli", is_ascending: true },
    limit: { page: 1, nb_per_page: 100 },
  };
  const newestFirst: PersonalVoicemail.ListPersonalVoicemailQuery = {
    sort: { field_name: "", is_ascending: false },
  };
  void newestFirst;
  const notEqual: PersonalVoicemail.ListPersonalVoicemailQuery = {
    // @ts-expect-error: the voicemail list has no != operator
    filter: { operation_list: [{ field_name: "is_archived", operator: "!=", values: ["true"] }] },
  };
  void notEqual;
  const otherField: PersonalVoicemail.ListPersonalVoicemailQuery = {
    // @ts-expect-error: the list doesn't filter on caller_id
    filter: { operation_list: [{ field_name: "caller_id", operator: "=", values: ["x"] }] },
  };
  void otherField;
  const otherSort: PersonalVoicemail.ListPersonalVoicemailQuery = {
    // @ts-expect-error: the list sorts only by creation_timestamp_milli
    sort: { field_name: "is_archived", is_ascending: true },
  };
  void otherSort;

  for await (const message of mailboxes.list(query)) {
    const state: PersonalVoicemail.VoicemailState = message.voicemail_state;
    const conversation: string = message.conversation_id;
    void conversation;
    const full: PersonalVoicemail.GetMeMessageWithTranscriptionResponse = await mailboxes.get(
      message.id,
    );
    const text: string = full.transcription.text;
    void text;
    const archive: PersonalVoicemail.MeDescriptorUpdate = { is_archived: { value: true } };
    const updated: PersonalVoicemail.GetMeMessageResponse = await mailboxes.update(
      message.id,
      archive,
    );
    void updated;
    // @ts-expect-error: an update names the change
    await mailboxes.update(message.id, {});
    // @ts-expect-error: a field to change is { value }
    await mailboxes.update(message.id, { is_archived: true });
    if (state === "PROCESSED") {
      try {
        const audio: ReadableStream<Uint8Array> = await mailboxes.downloadAudio(message.id);
        void audio;
      } catch (error) {
        if (!(error instanceof UBIKError) || error.statusCode !== 409) {
          throw error;
        }
      }
    }
  }

  const subscription: Subscription = await mailboxes.subscribe({
    onSeq: ({ dst_extension_list, seq_list }: PersonalVoicemail.SeqList) => {
      for (const { dst_extension_id, seq } of seq_list) {
        void [dst_extension_id, seq];
      }
      void dst_extension_list;
    },
    onUpdate: async (notice: PersonalVoicemail.ChangeNotice) => {
      const kind: PersonalVoicemail.ChangeNoticeResourceType = notice.resource_type;
      const action: PersonalVoicemail.Action = notice.action;
      void kind;
      void action;
      if (notice.resource_type === "DST_EXTENSION_LIST") {
        await mailboxes.list();
        return;
      }
      try {
        await mailboxes.get(notice.id);
      } catch (error) {
        if (!(error instanceof NotFoundError)) {
          throw error;
        }
      }
    },
  });
  await subscription.close();
}
