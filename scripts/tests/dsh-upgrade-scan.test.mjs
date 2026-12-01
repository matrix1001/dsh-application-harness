/** The upgrade scanner: declared/installed facts, drift and render states. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { artifactChecks, declaredLineOf, installedState, render, scan } from '../dsh-upgrade-scan.mjs'

function workspace(body) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-upgrade-scan-'))
  try { return body(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

function write(root, rel, text) {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

test('reads the declared line from the deployment descriptor', () => {
  workspace((root) => {
    write(root, 'packages/bundle/app-harness/deployment.yml', 'platform:\n  declaredLine: 1.2.3-alpha.1\n')
    assert.equal(declaredLineOf(root), '1.2.3-alpha.1')
    assert.equal(declaredLineOf(join(root, 'missing')), undefined)
  })
})

test('reports the installed line and packages off it', () => {
  workspace((root) => {
    write(root, 'packages/bundle/app-harness/deployment.yml', 'platform:\n  declaredLine: 1.2.3\n')
    write(root, 'node_modules/@deepseek-ai/dsh/package.json', JSON.stringify({ version: '1.2.3' }))
    write(root, 'node_modules/@deepseek-ai/dsh-runtime/package.json', JSON.stringify({ version: '1.2.3' }))
    write(root, 'node_modules/@deepseek-ai/dsh-old/package.json', JSON.stringify({ version: '1.2.2' }))
    const state = installedState(root)
    assert.equal(state.declared, '1.2.3')
    assert.equal(state.installed, '1.2.3')
    assert.deepEqual(state.mismatched.map(pkg => pkg.name), ['dsh-old'])
  })
})

test('runs present artifact checks and skips absent ones', () => {
  workspace((root) => {
    write(root, 'scripts/platform-line.mjs', '')
    const calls = []
    const runner = (_command, args) => {
      calls.push(args[0])
      return { status: 0, stdout: 'ok', stderr: '' }
    }
    const checks = artifactChecks(root, runner)
    assert.equal(checks.find(check => check.id === 'platform-line')?.status, 'pass')
    assert.equal(checks.find(check => check.id === 'api-snapshot')?.status, 'skipped')
    assert.equal(calls.length, 1)
  })
})

test('renders aligned and drifted states', () => {
  const aligned = {
    declared: '1.2.3', installed: '1.2.3', packages: [], mismatched: [],
    versionDrift: false, packageDrift: false, artifactDrift: false, checks: [],
  }
  assert.match(render(aligned), /state: aligned/u)
  assert.match(render({ ...aligned, installed: '1.2.2', versionDrift: true, mismatched: [{ name: 'dsh', version: '1.2.2' }] }), /state: DRIFT/u)
})

test('scan without artifacts is serializable and drift-aware', () => {
  workspace((root) => {
    write(root, 'packages/bundle/app-harness/deployment.yml', 'platform:\n  declaredLine: 1.2.3\n')
    write(root, 'node_modules/@deepseek-ai/dsh/package.json', JSON.stringify({ version: '1.2.2' }))
    const result = scan(root, { artifacts: false })
    assert.equal(result.versionDrift, true)
    assert.equal(result.artifactDrift, false)
    assert.deepEqual(JSON.parse(JSON.stringify(result)).declared, '1.2.3')
  })
})
