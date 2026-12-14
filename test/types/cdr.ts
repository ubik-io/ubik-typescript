// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the CDR types. A line marked @ts-expect-error must fail.
import {
  type Cdrs,
  cdrAddEvent,
  phoneSnapshot,
  type UBIK,
  type Webhooks,
  WebhookVerifier,
} from "@ubik-io/ubik";

declare const process: { env: Record<string, string | undefined> };

export async function app(ubik: UBIK): Promise<string> {
  const cdr: Cdrs.CDRDetail = await ubik.cdrs().get("id");
  // A value this library doesn't know yet is still a Cdrs.Direction.
  const later: Cdrs.Direction = "SOMETHING_NEW";
  const known: Cdrs.Direction = "INBOUND_PSTN";

  // An exhaustive switch needs a default for the values to come.
  function label(direction: Cdrs.Direction): string {
    switch (direction) {
      case "INBOUND_PSTN":
        return "in";
      default: {
        // @ts-expect-error: a Cdrs.Direction can be a value this library doesn't know
        const never: never = direction;
        return never;
      }
    }
  }

  const request: Cdrs.ListCDRRequest = {
    resource_type: "EXTENSION",
    list_query: {
      filter: { operation_list: [{ field_name: "direction", operator: "=", values: ["x"] }] },
    },
  };
  const bad: Cdrs.ListCDRRequest = {
    // @ts-expect-error: the list filters on the API's fields only
    list_query: { filter: { operation_list: [{ field_name: "src", operator: "=", values: [] }] } },
  };
  const badSort: Cdrs.ListCDRRequest = {
    // @ts-expect-error: CDRs are sorted by the call's start time only
    list_query: { sort: { field_name: "direction", is_ascending: true } },
  };

  // Every field is always sent: an empty object is null, not a missing key.
  const resource: Cdrs.TimelineResource | null | undefined = cdr.timeline[0]?.resource;
  const phone = resource == null ? undefined : phoneSnapshot(resource);
  // @ts-expect-error: a step's resource can be null, checking undefined is not enough
  const notNull: Cdrs.TimelineResource | undefined = cdr.timeline[0]?.resource;
  const from: Cdrs.ResourceRef | null = cdr.from;
  // @ts-expect-error: from is always sent, null when the call has no known caller
  const fromMissing: Cdrs.ResourceRef | undefined = cdr.from;
  const answeredBy: string = cdr.answered_by;
  const step: Cdrs.TimelineEntry | undefined = cdr.timeline[0];
  // end_timestamp_milli is always sent (0 when the end is unknown).
  const end: number = step === undefined ? 0 : step.end_timestamp_milli;
  const description: string | undefined = phone?.description;
  const extra: unknown = phone?.not_in_the_file;

  for await (const item of ubik.cdrs().list(request)) {
    const id: string = item.id;
    void id;
  }
  const stream: ReadableStream<Uint8Array> = await ubik
    .recordings()
    .downloadMixdownFile("cdr", "file");
  const quality = await ubik.cdrs().getQuality(cdr.id);
  const state: Cdrs.QualityState = quality.state;
  const leg = quality.legs[0];
  const pageRequest: Cdrs.GetCDRQualityPageRequest = { page: 0, bucket_milli: 1000 };
  // @ts-expect-error: page is a number, as in the API
  const badPage: Cdrs.GetCDRQualityPageRequest = { page: "0" };
  const slices =
    leg === undefined
      ? []
      : (await ubik.cdrs().getQualityPage(cdr.id, leg.leg_id, pageRequest)).buckets;
  // A slice with no measure has null, not 0.
  const network: number | null = slices[0]?.network_milli ?? null;
  const recording: Cdrs.Recording = await ubik.recordings().get(cdr.id, "session");
  const ready: boolean = recording.state === "PROCESSED";

  const period: Cdrs.TotalsOperation[] = [
    { field_name: "start_timestamp_milli", operator: ">=", values: ["1790827200000"] },
    { field_name: "start_timestamp_milli", operator: "<", values: ["1790913600000"] },
  ];
  const totalsRequest: Cdrs.TotalsRequest = {
    resource_type: "EXTENSION",
    list_query: {
      filter: {
        operation_list: [...period, { field_name: "resource_id", operator: "=", values: ["e"] }],
      },
    },
  };
  // A standard list query: the webapps' defaults (empty sort, 100 per page) type-check.
  const listQuery: Cdrs.TotalsListQuery = {
    filter: { operation_list: period },
    sort: { field_name: "", is_ascending: true },
    limit: { nb_per_page: 100, page: 1 },
  };
  const sortedByStart: Cdrs.TotalsListQuery = {
    filter: { operation_list: period },
    sort: { field_name: "start_timestamp_milli", is_ascending: false },
  };
  const badTotalsSort: Cdrs.TotalsListQuery = {
    filter: { operation_list: period },
    // @ts-expect-error: the totals take a sort by the call's start only
    sort: { field_name: "direction", is_ascending: true },
  };
  await ubik.cdrs().getOutboundTotals({ list_query: listQuery });
  await ubik.cdrs().getTotals({ list_query: sortedByStart });
  void badTotalsSort;
  const totals: Cdrs.TotalsResponse = await ubik.cdrs().getTotals(totalsRequest);
  const row: Cdrs.TotalRow | undefined = totals.total_list[0];
  const held: number = row?.hold_call_count ?? 0;
  const badTotals: Cdrs.TotalsRequest = {
    // @ts-expect-error: the incoming totals take PHONE_NUMBER, EXTENSION or USER only
    resource_type: "PHONE",
    list_query: totalsRequest.list_query,
  };
  const badOperator: Cdrs.TotalsOperation = {
    field_name: "resource_id",
    // @ts-expect-error: the totals filters take =, >= and < only
    operator: "!=",
    values: [],
  };
  // @ts-expect-error: list_query, with the period, is required
  const noPeriod: Cdrs.OutboundTotalsRequest = { resource_type: "USER" };
  const outbound: Cdrs.OutboundTotalsResponse = await ubik.cdrs().getOutboundTotals({
    resource_type: "PHONE",
    list_query: { filter: { operation_list: period } },
  });
  const caller: Cdrs.OutboundResourceRef | undefined = outbound.user_total_list[0]?.resource;
  // A resource type this library doesn't know yet is still an OutboundResourceType.
  const callerType: Cdrs.OutboundResourceType = caller?.resource_type ?? "SOMETHING_NEW";

  // The README's webhook line compiles as written.
  const verifier = WebhookVerifier.fromSecret(process.env.UBIK_WEBHOOK_SECRET);
  const event = await verifier.verify("{}", {});
  const cdrAdd: Webhooks.CDRAddEvent | undefined = cdrAddEvent(event);
  const eventType: Webhooks.WebhookEventType | undefined = cdrAdd?.type;
  void [
    later,
    known,
    bad,
    badSort,
    extra,
    stream,
    verifier,
    state,
    badPage,
    network,
    ready,
    eventType,
    notNull,
    from,
    fromMissing,
    answeredBy,
    end,
    held,
    badTotals,
    badOperator,
    noPeriod,
    callerType,
  ];
  return `${label(cdr.direction)} ${description ?? ""}`;
}
