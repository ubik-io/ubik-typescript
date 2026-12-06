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

/** A filter's comparison. */
export type Operator = "=" | "!=" | ">" | ">=" | "<" | "<=";

/** One condition of a filter. F: the fields the list accepts. */
export interface Operation<F extends string = string> {
  field_name: F;
  operator: Operator;
  values: string[];
}

/** Every item matches all the operations. */
export interface Filter<F extends string = string> {
  operation_list: Operation<F>[];
}

/** The order. An empty field_name keeps the list's own order. */
export interface Sort<F extends string = string> {
  field_name: F | "";
  is_ascending: boolean;
}

/** Which page, and how many items per page. Pages start at 1. */
export interface Limit {
  nb_per_page: number;
  page: number;
}

/**
 * What a list call returns: the API's list_query. Every part is optional:
 * no filter, the list's own order, 100 items per page, page 1.
 */
export interface ListQuery<F extends string = string> {
  filter?: Filter<F>;
  sort?: Sort<F>;
  limit?: Limit;
}

/** One page of a list. */
export interface Page<T> {
  /** The items of this page. */
  readonly data: T[];
  /** How many items match, all pages together. */
  readonly total: number;
  /** True when a page follows this one. */
  hasNextPage(): boolean;
  /** The next page, from a new request; null when this is the last one. */
  getNextPage(): Promise<Page<T> | null>;
}

/**
 * The first page of a list call. Used with `for await`, it gives every item,
 * requesting each further page as the loop reaches it: an item added or
 * removed during the loop can shift the pages.
 */
export interface PagePromise<T> extends Promise<Page<T>>, AsyncIterable<T> {}
