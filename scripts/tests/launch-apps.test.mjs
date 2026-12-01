import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dshChildEnvironment } from '../launch-apps.mjs'

const OPTION = '--report-exclude-network'

test('adds the report network exclusion when NODE_OPTIONS is absent or empty', () => {
  assert.equal(dshChildEnvironment({ PATH: '/bin' }).NODE_OPTIONS, OPTION)
  assert.equal(dshChildEnvironment({ NODE_OPTIONS: '   ' }).NODE_OPTIONS, OPTION)
})

test('keeps existing Node options and appends the exclusion once', () => {
  assert.equal(
    dshChildEnvironment({ NODE_OPTIONS: '--enable-source-maps' }).NODE_OPTIONS,
    `--enable-source-maps ${OPTION}`,
  )
})

test('does not duplicate an option already present', () => {
  assert.equal(
    dshChildEnvironment({ NODE_OPTIONS: `--trace-warnings ${OPTION}` }).NODE_OPTIONS,
    `--trace-warnings ${OPTION}`,
  )
  assert.equal(
    dshChildEnvironment({ NODE_OPTIONS: `${OPTION}=true` }).NODE_OPTIONS,
    `${OPTION}=true`,
  )
})

test('copies the environment instead of mutating the caller object', () => {
  const env = { PATH: '/bin', NODE_OPTIONS: '--enable-source-maps' }
  const child = dshChildEnvironment(env)
  assert.notEqual(child, env)
  assert.equal(env.NODE_OPTIONS, '--enable-source-maps')
  assert.equal(child.PATH, '/bin')
})
