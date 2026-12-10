// Compiled by test/cdr-types.test.mjs against the built package: what an app
// writes with the fax types. A line marked @ts-expect-error must fail.
import type { Faxes, UBIK } from "@ubik-io/ubik";

export async function app(ubik: UBIK): Promise<number> {
  const faxes = ubik.faxes();

  const query: Faxes.ListFaxQuery = {
    filter: {
      operation_list: [{ field_name: "status", operator: "=", values: ["FAILED"] }],
    },
    sort: { field_name: "creation_timestamp_milli", is_ascending: false },
    limit: { nb_per_page: 100, page: 1 },
  };
  const badFilter: Faxes.ListFaxQuery = {
    // @ts-expect-error: the list filters on the API's fields only
    filter: { operation_list: [{ field_name: "file_id", operator: "=", values: [] }] },
  };
  const badSort: Faxes.ListFaxQuery = {
    // @ts-expect-error: faxes are always sorted by creation_timestamp_milli
    sort: { field_name: "dst", is_ascending: true },
  };
  // @ts-expect-error: list takes SENT or RECEIVED only
  void faxes.list("BOTH");
  const direction: Faxes.ListFaxDirection = "RECEIVED";
  let pages = 0;
  for await (const fax of faxes.list("SENT", query)) {
    pages += fax.pages;
  }

  const fax: Faxes.FaxResponse = await faxes.get("3f6a9c2e-5b8d-4e1a-9c7f-4b2d6e8a0c02");
  const sender: Faxes.SentByUser | null = fax.sent_by_user;
  // A response enum is open: a new status reads as a string.
  const status: Faxes.Status = fax.status;
  const known: string = status;
  const reason: Faxes.FailureReason = fax.failure_reason;
  const link: Faxes.GetFaxDownloadResponse = await faxes.getPdfLink(fax.id);
  const pdf: ReadableStream<Uint8Array> = await faxes.downloadPdf(fax.id);
  // @ts-expect-error: get takes the fax's id, a string
  await faxes.get({ id: fax.id });

  void [badFilter, badSort, direction, sender, known, reason, link, pdf];
  return pages;
}
