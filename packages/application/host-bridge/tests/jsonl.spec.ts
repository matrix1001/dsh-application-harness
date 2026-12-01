/**
 * The shared JSONL helper: bounded tail reads (the startup path), malformed
 * line tolerance, and rotation that keeps three generations and reports the
 * records it drops.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { appendRotated, readJsonl } from '../src/jsonl.ts'

const dirs: string[] = []
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'application-harness-jsonl-'))
  dirs.push(dir)
  return dir
}

const parse = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined

describe('readJsonl', () => {
  it('reads the newest lines from the tail and tolerates a missing final newline', async () => {
    const path = join(temp(), 'records.jsonl')
    writeFileSync(path, ['one', 'two', 'three'].map(value => JSON.stringify(value)).join('\n'))
    await expect(readJsonl(path, parse, () => {}, 'records', 2)).resolves.toEqual({ records: ['two', 'three'], bad: 0 })
    await expect(readJsonl(path, parse, () => {}, 'records', 0)).resolves.toEqual({ records: [], bad: 0 })
    await expect(readJsonl(path, parse, () => {}, 'records')).resolves.toEqual({ records: ['one', 'two', 'three'], bad: 0 })
  })

  it('counts malformed lines and reports a missing file without a report', async () => {
    const path = join(temp(), 'records.jsonl')
    writeFileSync(path, `${JSON.stringify('one')}\nnot-json\n${JSON.stringify('two')}\n`)
    await expect(readJsonl(path, parse, () => {}, 'records', 10)).resolves.toEqual({ records: ['one', 'two'], bad: 1 })
    const reports: string[] = []
    await expect(readJsonl(join(temp(), 'missing.jsonl'), parse, line => reports.push(line), 'records', 10))
      .resolves.toEqual({ records: [], bad: 0 })
    expect(reports).toEqual([])
  })

  it('drops the partial first line when the tail starts mid-file', async () => {
    const path = join(temp(), 'records.jsonl')
    const filler = 'x'.repeat(70 * 1024)
    writeFileSync(path, `${JSON.stringify(filler)}\n${JSON.stringify('first')}\n${JSON.stringify('second')}\n`)
    await expect(readJsonl(path, parse, () => {}, 'records', 2)).resolves.toEqual({ records: ['first', 'second'], bad: 0 })
  })

  it('returns empty when the tail window contains no complete line', async () => {
    const path = join(temp(), 'records.jsonl')
    writeFileSync(path, 'x'.repeat(70 * 1024))
    await expect(readJsonl(path, parse, () => {}, 'records', 1)).resolves.toEqual({ records: [], bad: 1 })
  })

  it('reports a path that cannot be read as a file', async () => {
    const path = join(temp(), 'directory.jsonl')
    mkdirSync(path)
    const reports: string[] = []
    await expect(readJsonl(path, parse, line => reports.push(line), 'records', 10)).resolves.toEqual({ records: [], bad: 0 })
    expect(reports.join('\n')).toContain('cannot be read')
  })

  it('covers the whole-file path: empty lines, malformed records and unreadable paths', async () => {
    const path = join(temp(), 'records.jsonl')
    writeFileSync(path, `\n${JSON.stringify('one')}\nnot-json\nnull\n`)
    await expect(readJsonl(path, parse, () => {}, 'records')).resolves.toEqual({ records: ['one'], bad: 2 })
    const reports: string[] = []
    await expect(readJsonl(join(temp(), 'missing.jsonl'), parse, line => reports.push(line), 'records'))
      .resolves.toEqual({ records: [], bad: 0 })
    expect(reports).toEqual([])
    const directory = join(temp(), 'directory.jsonl')
    mkdirSync(directory)
    await expect(readJsonl(directory, parse, line => reports.push(line), 'records')).resolves.toEqual({ records: [], bad: 0 })
    expect(reports.join('\n')).toContain('cannot be read')
  })
})

describe('appendRotated', () => {
  it('rotates three generations and reports the oldest dropped records', async () => {
    const path = join(temp(), 'records.jsonl')
    const reports: string[] = []
    await appendRotated(path, 'one\n', 3, { report: line => reports.push(line), label: 'records' })
    await appendRotated(path, 'two\n', 3, { report: line => reports.push(line), label: 'records' })
    await appendRotated(path, 'three\n', 3, { report: line => reports.push(line), label: 'records' })
    expect(readFileSync(path, 'utf8')).toBe('three\n')
    expect(readFileSync(`${path}.1`, 'utf8')).toBe('two\n')
    await appendRotated(path, 'four\n', 3, { report: line => reports.push(line), label: 'records' })
    expect(readFileSync(`${path}.2`, 'utf8')).toBe('two\n')
    expect(reports.join('\n')).toContain('rotated out 1 record(s)')
  })

  it('truncates instead of keeping a generation when generations is one', async () => {
    const path = join(temp(), 'records.jsonl')
    await appendRotated(path, 'one\n', 3, { generations: 1 })
    await appendRotated(path, 'two\n', 3, { generations: 1 })
    expect(readFileSync(path, 'utf8')).toBe('two\n')
  })

  it('uses the default report label when none is supplied', async () => {
    const path = join(temp(), 'records.jsonl')
    const reports: string[] = []
    await appendRotated(path, 'one\n', 3, { report: line => reports.push(line) })
    await appendRotated(path, 'two\n', 3, { report: line => reports.push(line) })
    await appendRotated(path, 'three\n', 3, { report: line => reports.push(line) })
    await appendRotated(path, 'four\n', 3, { report: line => reports.push(line) })
    expect(reports.join('\n')).toContain('jsonl: rotated out')
  })
})
