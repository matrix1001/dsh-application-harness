/**
 * Shared helpers for the record-per-row application layout: pages of keyed
 * records read in insertion order, the object diff a save writes, and the
 * bounded request receipts both notes and todo keep.
 *
 * They live in the store package because the gated collection is the thing
 * being walked; an application owns its record shape and CAS conflict policy,
 * not the cursor/diff mechanics.
 * @module @matrix1001/dsh-application-harness-store/records
 */

import type { GatedCollection } from './gated.ts'

/** One collection row as a repository reads it. */
export interface RecordRow<T> {
  readonly key: string
  readonly value: T
  readonly seq: number
}

/**
 * Read every row of one collection, following the store's cursor.
 * @param collection - the gated collection.
 * @returns the rows in the store's page order.
 */
export async function readRecordRows<T>(collection: GatedCollection): Promise<RecordRow<T>[]> {
  const rows: RecordRow<T>[] = []
  let after: string | undefined
  for (;;) {
    const page = await collection.list<T>({ limit: 500, ...(after === undefined ? {} : { after }) })
    rows.push(...page.items.map(item => ({ key: item.key, value: item.value, seq: item.seq })))
    if (!page.hasMore) return rows
    after = page.next
    /* v8 ignore next -- the store promises a cursor while hasMore is true */
    if (after === undefined) return rows
  }
}

/**
 * The records whose objects changed or disappeared between two in-memory
 * snapshots. Objects are compared by identity: a repository replaces the
 * object on every change, so an unchanged record is the same reference.
 * @param before - the snapshot the repository loaded/wrote last.
 * @param after - the document about to be written.
 * @returns the changed objects and the removed ids.
 */
export function diffRecordRows<T extends { id: string }>(before: readonly T[], after: readonly T[]): { changed: T[]; removed: string[] } {
  const previous = new Map(before.map(record => [record.id, record]))
  const changed: T[] = []
  for (const record of after) {
    if (previous.get(record.id) !== record) changed.push(record)
    previous.delete(record.id)
  }
  return { changed, removed: [...previous.keys()] }
}

/** One keyed record's changed keys and removed keys. */
export function diffRecord<T>(before: Readonly<Record<string, T>> | undefined, after: Readonly<Record<string, T>> | undefined): { put: Array<[string, T]>; remove: string[] } {
  const previous = before ?? {}
  const next = after ?? {}
  const put: Array<[string, T]> = []
  for (const [key, value] of Object.entries(next)) {
    if (previous[key] !== value) put.push([key, value])
  }
  return { put, remove: Object.keys(previous).filter(key => !Object.hasOwn(next, key)) }
}

/**
 * Keep one request-id record bounded to its newest entries. Insertion order is
 * the record's age; the oldest keys are the ones a retry can no longer replay.
 * @param record - the current receipt record (absent on the first write).
 * @param limit - the maximum number of entries to keep.
 * @returns the record, trimmed to the newest `limit` entries.
 */
export function cappedRecord<T>(record: Readonly<Record<string, T>> | undefined, limit = 1000): Record<string, T> {
  const source = record ?? {}
  const keys = Object.keys(source)
  if (keys.length <= limit) return { ...source }
  return Object.fromEntries(keys.slice(-limit).map(key => [key, source[key]!]))
}
