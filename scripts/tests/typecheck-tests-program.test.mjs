/**
 * The tests typecheck program must keep covering the apps' test files.
 *
 * The apps' own host/view programs include `src` only, so `tsconfig.tests.json`
 * is the only typecheck program that names their test files. The include guard
 * parses the config through the TypeScript API (no second tsc run) and fails
 * when the program names no app test file; these tests exercise it directly.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const GATE = join(ROOT, 'scripts', 'typecheck-tests.mjs')

/** Run the include guard without tsc. */
function guard(...args) {
  return spawnSync(process.execPath, [GATE, '--assert-tests-program', ...args], { cwd: ROOT, encoding: 'utf8' })
}

test('the repo tests program includes the apps test files', () => {
  const result = guard()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /tests program includes \d+ app test file\(s\)/)
})

test('a tests program without apps test files fails the gate', () => {
  mkdirSync(join(ROOT, 'tmp'), { recursive: true })
  const dir = mkdtempSync(join(ROOT, 'tmp', 'typecheck-tests-'))
  try {
    const config = join(dir, 'tsconfig.json')
    writeFileSync(config, `${JSON.stringify({
      include: ['../../packages/application/runtime/tests/*.spec.ts'],
    }, undefined, 2)}\n`)
    const result = guard(`--tests-config=${config}`)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /tests program must include apps\/\*\/\*\/tests\/\*\*/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
