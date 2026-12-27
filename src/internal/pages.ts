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

import type { Filter, Limit, ListQuery, Page, Sort } from "../list.js";

/** The list_query sent: every part filled in. */
export interface FullListQuery {
  filter: Filter;
  sort: Sort;
  limit: Limit;
}

/** What a list's page P has besides the items, the total and the paging. */
type OwnFields<T, P extends Page<T>> = Omit<P, keyof Page<T>>;

/** A list route's answer. */
export type ListAnswer<T, P extends Page<T> = Page<T>> = {
  data: T[] | null;
  total: number;
} & OwnFields<T, P>;

/** Requests one page. */
export type FetchPage<T, P extends Page<T> = Page<T>> = (
  query: FullListQuery,
) => Promise<ListAnswer<T, P>>;

/** The defaults of the UBIK web app's list queries. */
export function fullListQuery(query: ListQuery | undefined): FullListQuery {
  return {
    filter: query?.filter ?? { operation_list: [] },
    sort: query?.sort ?? { field_name: "", is_ascending: true },
    limit: query?.limit ?? { nb_per_page: 100, page: 1 },
  };
}

/** The first page of a list, also usable with `for await`. */
export function listPages<T, P extends Page<T> = Page<T>>(
  fetchPage: FetchPage<T, P>,
  query: ListQuery | undefined,
): Promise<P> & AsyncIterable<T> {
  const first = loadPage(fetchPage, fullListQuery(query));
  return Object.assign(first, {
    async *[Symbol.asyncIterator](): AsyncIterator<T> {
      let page: Page<T> | null = await first;
      while (page !== null) {
        yield* page.data;
        page = await page.getNextPage();
      }
    },
  });
}

async function loadPage<T, P extends Page<T>>(
  fetchPage: FetchPage<T, P>,
  query: FullListQuery,
): Promise<P> {
  const answer = await fetchPage(query);
  const data = answer.data ?? [];
  const total = answer.total;
  const hasNextPage = (): boolean =>
    data.length > 0 && query.limit.page * query.limit.nb_per_page < total;
  const page: Page<T> = {
    data,
    total,
    hasNextPage,
    getNextPage: () =>
      hasNextPage()
        ? loadPage(fetchPage, { ...query, limit: { ...query.limit, page: query.limit.page + 1 } })
        : Promise.resolve(null),
  };
  return { ...answer, ...page } as P;
}
