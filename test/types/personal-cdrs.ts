// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the personal CDR types. A line marked @ts-expect-error must fail.
import {
  type Cdrs,
  NotFoundError,
  type PersonalCdrs,
  type Subscription,
  type UBIK,
} from "@ubik-io/ubik";

export async function personalCdrs(ubik: UBIK): Promise<void> {
  const cdrs: PersonalCdrs = ubik.personalCdrs();
  const missed: PersonalCdrs.ListPersonalCDRRequest = {
    resource_type: "USER",
    list_query: {
      filter: {
        operation_list: [{ field_name: "missed_call_state", operator: "=", values: ["NEW"] }],
      },
      limit: { nb_per_page: 1, page: 1 },
    },
  };
  const badge: number = (await cdrs.list(missed)).total;
  void badge;
  const query: PersonalCdrs.ListPersonalCDRQuery = {
    filter: {
      operation_list: [{ field_name: "call_conversation_id", operator: "=", values: ["id"] }],
    },
    sort: { field_name: "", is_ascending: false },
  };
  const otherField: PersonalCdrs.ListPersonalCDRQuery = {
    // @ts-expect-error: the list doesn't filter on src
    filter: { operation_list: [{ field_name: "src", operator: "=", values: ["x"] }] },
  };
  void otherField;
  const otherSort: PersonalCdrs.ListPersonalCDRQuery = {
    // @ts-expect-error: the list sorts only by start_timestamp_milli
    sort: { field_name: "missed_call_state", is_ascending: true },
  };
  void otherSort;

  let newest = 0;
  for await (const cdr of cdrs.list({ list_query: query })) {
    const state: Cdrs.MissedCallState = cdr.missed_call_state;
    newest = Math.max(newest, cdr.created_timestamp_milli);
    if (state === "NEW") {
      const update: Cdrs.MissedCallUpdate = { missed_call_state: { value: "OPENED" } };
      const opened: Cdrs.MeCDRDetail = await cdrs.update(cdr.id, update);
      void opened;
    }
    // @ts-expect-error: a missed call can only be opened
    await cdrs.update(cdr.id, { missed_call_state: { value: "NEW" } });
    // @ts-expect-error: an update names the change
    await cdrs.update(cdr.id, {});
    for (const { recording_session_id } of cdr.recording_session_list ?? []) {
      const recording: Cdrs.Recording = await cdrs.getRecording(cdr.id, recording_session_id);
      void recording.download_url;
    }
  }
  const all: PersonalCdrs.UpdatePersonalCDRsRequest = {
    to_created_timestamp_milli: newest,
    update: { missed_call_state: { value: "OPENED" } },
  };
  const done: Promise<void> = cdrs.updateAll(all);
  await done;
  // @ts-expect-error: opening every call needs a time
  await cdrs.updateAll({ update: { missed_call_state: { value: "OPENED" } } });

  const subscription: Subscription = await cdrs.subscribe({
    onUpdate: async (notice: Cdrs.ChangeNotice) => {
      const kind: Cdrs.ChangeNoticeResourceType = notice.resource_type;
      const action: Cdrs.Action = notice.action;
      void kind;
      void action;
      if (notice.id === "") {
        await cdrs.list();
        return;
      }
      try {
        await cdrs.get(notice.id);
      } catch (error) {
        if (!(error instanceof NotFoundError)) {
          throw error;
        }
      }
    },
  });
  subscription.close();
}
