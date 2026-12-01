/** The isolated release wrapper: temp paths, env isolation and two child steps. */
import { existsSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isolatedEnv, runIsolated } from '../release-check-isolated.mjs'

test('isolatedEnv pins the throwaway home/workspace and clean git config', () => {
  const env = isolatedEnv('/tmp/home', '/tmp/workspace', { KEEP: 'yes', DSH_HOME: '/daily' })
  assert.equal(env.DSH_HOME, '/tmp/home')
  assert.equal(env.DSH_WORKSPACE, '/tmp/workspace')
  assert.equal(env.DSH_WORKSPACE_LEGACY, '')
  assert.equal(env.GIT_CONFIG_COUNT, '0')
  assert.equal(env.KEEP, 'yes')
})

test('runIsolated bootstraps the profile then runs the gate, then cleans up', () => {
  const calls = []
  const paths = runIsolated({
    root: '/repo',
    runner: (command, args, env, cwd) => { calls.push({ command, args, env, cwd }) },
  })
  assert.deepEqual(calls.map(call => call.args.join(' ')), ['/repo/scripts/setup.mjs --profile application-harness', 'run release:check'])
  assert.equal(calls[0].args[1], '--profile')
  assert.equal(calls[1].command, 'pnpm')
  assert.equal(calls[1].env.DSH_HOME, paths.home)
  assert.equal(calls[1].cwd, '/repo')
  assert.equal(existsSync(paths.home), false)
  assert.equal(existsSync(paths.workspace), false)
})
