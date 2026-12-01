/**
 * Shared JSONL helpers for the host's bounded control-plane files: one line
 * per record, a 2 MB rotation sibling, and malformed lines that are counted
 * rather than aborting the whole load.
 * @module
 */

import { appendFile, mkdir, open, readFile, rename, rm, stat, type FileHandle } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isMissingFile, reasonOf } from '@matrix1001/dsh-application-harness-store/atomic'
import type { Caller } from './types.ts'

/** Read one JSONL file, counting malformed lines; a missing file is empty. */
export async function readJsonl<T>(
  path: string,
  parse: (value: unknown) => T | undefined,
  report: (problem: string) => void,
  label: string,
  maxLines?: number,
): Promise<{ records: T[]; bad: number }> {
  if (maxLines !== undefined) return await readJsonlTail(path, parse, report, label, maxLines)
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error: unknown) {
    if (!isMissingFile(error)) report(`${label}: ${path} cannot be read: ${reasonOf(error)}`)
    return { records: [], bad: 0 }
  }
  const records: T[] = []
  let bad = 0
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try {
      const record = parse(JSON.parse(line))
      if (record === undefined) bad += 1
      else records.push(record)
    } catch {
      bad += 1
    }
  }
  return { records, bad }
}

/** Read only the newest `maxLines` lines, from the end in bounded chunks. */
async function readJsonlTail<T>(
  path: string,
  parse: (value: unknown) => T | undefined,
  report: (problem: string) => void,
  label: string,
  maxLines: number,
): Promise<{ records: T[]; bad: number }> {
  if (maxLines <= 0) return { records: [], bad: 0 }
  let handle: FileHandle
  try {
    handle = await open(path, 'r')
  } catch (error: unknown) {
    if (!isMissingFile(error)) report(`${label}: ${path} cannot be read: ${reasonOf(error)}`)
    return { records: [], bad: 0 }
  }
  try {
    try {
      const info = await handle.stat()
      let position = info.size
      const chunks: Buffer[] = []
      let newlines = 0
      while (position > 0 && newlines <= maxLines) {
        const length = Math.min(64 * 1024, position)
        position -= length
        const buffer = Buffer.alloc(length)
        await handle.read(buffer, 0, length, position)
        chunks.unshift(buffer)
        for (const byte of buffer) if (byte === 0x0a) newlines += 1
      }
      let text = Buffer.concat(chunks).toString('utf8')
      if (position > 0) {
      // The oldest chunk starts mid-line; drop that partial line.
      const firstBreak = text.indexOf('\n')
      /* v8 ignore next -- without a newline the loop would have drained to the file start */
      text = firstBreak === -1 ? '' : text.slice(firstBreak + 1)
      }
      const lines = text.split('\n').filter(line => line.trim() !== '').slice(-maxLines)
      const records: T[] = []
      let bad = 0
      for (const line of lines) {
        try {
          const record = parse(JSON.parse(line))
          if (record === undefined) bad += 1
          else records.push(record)
        } catch {
          bad += 1
        }
      }
      return { records, bad }
    } catch (error: unknown) {
      report(`${label}: ${path} cannot be read: ${reasonOf(error)}`)
      return { records: [], bad: 0 }
    }
  } finally {
    await handle.close()
  }
}

/** Count the records in one JSONL file; a missing file has none. */
async function lineCount(path: string): Promise<number> {
  try {
    return (await readFile(path, 'utf8')).split('\n').filter(line => line.trim() !== '').length
  } catch {
    return 0
  }
}

/** Rename a rotation sibling, ignoring the absent generation. */
async function renameIfPresent(from: string, to: string): Promise<void> {
  try { await rename(from, to) } catch { /* the generation is not there yet */ }
}

/**
 * Append one batch, rotating the current file and shifting older generations
 * first when `limit` would be exceeded. The default keeps `.1`/`.2`; dropping
 * the oldest generation is reported because it is a silent data loss otherwise.
 */
export async function appendRotated(
  path: string,
  text: string,
  limit: number,
  options: { generations?: number; report?: (problem: string) => void; label?: string } = {},
): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const size = await stat(path).then(info => info.size).catch(() => 0)
  if (size > 0 && size + Buffer.byteLength(text) > limit) {
    const generations = Math.max(1, options.generations ?? 3)
    if (generations === 1) {
      await rm(path, { force: true })
    } else {
      const oldest = `${path}.${String(generations - 1)}`
      const dropped = await lineCount(oldest)
      await rm(oldest, { force: true })
      for (let index = generations - 2; index >= 1; index -= 1) {
        await renameIfPresent(`${path}.${String(index)}`, `${path}.${String(index + 1)}`)
      }
      await rename(path, `${path}.1`)
      if (dropped > 0) options.report?.(`${options.label ?? 'jsonl'}: rotated out ${String(dropped)} record(s) from ${oldest}`)
    }
  }
  await appendFile(path, text)
}

/** Whether a value is a plain object (never an array or null). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Validate one stored caller. */
export function callerOf(value: unknown): Caller | undefined {
  if (!isRecord(value)) return undefined
  if (value.kind === 'human') return { kind: 'human' }
  if (value.kind === 'app' || value.kind === 'background') {
    return typeof value.appId === 'string' && value.appId !== '' ? { kind: value.kind, appId: value.appId } : undefined
  }
  if (value.kind !== 'ai') return undefined
  return {
    kind: 'ai',
    ...(typeof value.sessionId === 'string' ? { sessionId: value.sessionId } : {}),
    ...(typeof value.turnId === 'string' ? { turnId: value.turnId } : {}),
  }
}
