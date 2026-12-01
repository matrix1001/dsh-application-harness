import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { buildPlan } from '../build-app.mjs'

/** A fixture checkout with one host-only app and one host+view app. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'build-app-'))
  for (const [app, view] of [['solo', false], ['paired', true]]) {
    const host = join(root, 'apps', app, 'host')
    mkdirSync(host, { recursive: true })
    writeFileSync(join(host, 'package.json'), JSON.stringify({ name: `@matrix1001/dsh-application-harness-${app}` }))
    if (!view) continue
    const viewDir = join(root, 'apps', app, 'view')
    mkdirSync(viewDir, { recursive: true })
    writeFileSync(join(viewDir, 'package.json'), JSON.stringify({ name: `@matrix1001/dsh-application-harness-${app}-view` }))
  }
  return root
}

test('a host-only application builds its TypeScript project and bundle', () => {
  const root = fixture()
  try {
    const plan = buildPlan(root, 'solo')
    assert.equal(plan.hostPackage, '@matrix1001/dsh-application-harness-solo')
    assert.equal(plan.viewPackage, undefined)
    assert.deepEqual(plan.commands, [
      ['exec', 'tsc', '-b', 'apps/solo/host'],
      ['exec', 'tsdown', '-F', '@matrix1001/dsh-application-harness-solo'],
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an application with a view builds the view bundle as its own step', () => {
  const root = fixture()
  try {
    const plan = buildPlan(root, 'paired')
    assert.equal(plan.viewPackage, '@matrix1001/dsh-application-harness-paired-view')
    assert.deepEqual(plan.commands.at(-1), ['--filter', '@matrix1001/dsh-application-harness-paired-view', 'bundle'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an invalid id or a missing host package is refused', () => {
  const root = fixture()
  try {
    assert.throws(() => buildPlan(root, 'Bad Id'), /stable application id/u)
    assert.throws(() => buildPlan(root, 'missing'), /no host package/u)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
