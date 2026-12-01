#!/usr/bin/env node
/**
 * Run the release gate in a throwaway DSH home/profile/workspace.
 *
 * The default `release:check` uses the caller's `DSH_HOME`; a daily profile can
 * carry unrelated drift and make a platform step fail for a reason that is not
 * in the tree. This wrapper creates temporary paths outside the repository,
 * bootstraps the `application-harness` profile, sets `GIT_CONFIG_COUNT=0`, and
 * runs the normal gate. Pass `--keep` to retain the paths for inspection.
 *
 * Usage:
 *   node scripts/release-check-isolated.mjs
 *   node scripts/release-check-isolated.mjs --keep
 * @module scripts/release-check-isolated
 */

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PROFILE = 'application-harness'

/** The environment every child in the isolated run sees. */
export function isolatedEnv(home, workspace, base = process.env) {
  return {
    ...base,
    DSH_HOME: home,
    DSH_WORKSPACE: workspace,
    // Never adopt a daily world or the developer's Git config.
    DSH_WORKSPACE_LEGACY: '',
    GIT_CONFIG_COUNT: '0',
  }
}

/** Create the temporary home and workspace, outside the repository. */
export function temporaryPaths() {
  return {
    home: mkdtempSync(join(tmpdir(), 'dsh-release-home-')),
    workspace: mkdtempSync(join(tmpdir(), 'dsh-release-ws-')),
  }
}

/** Run one child and throw on a non-zero exit. */
function run(command, args, env, cwd = ROOT) {
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited ${String(result.status)}`)
}

/**
 * The complete isolated run.
 * @param options - `{ keep, root, runner }`; runner is injectable for tests.
 * @returns the temporary paths (also printed by the CLI).
 */
export function runIsolated({ keep = false, root = ROOT, runner = run } = {}) {
  const paths = temporaryPaths()
  const env = isolatedEnv(paths.home, paths.workspace)
  try {
    process.stdout.write(`release-check-isolated: home=${paths.home}\nrelease-check-isolated: workspace=${paths.workspace}\n`)
    runner(process.execPath, [join(root, 'scripts', 'setup.mjs'), '--profile', PROFILE], env, root)
    runner('pnpm', ['run', 'release:check'], env, root)
    process.stdout.write('release-check-isolated: PASS\n')
    return paths
  } finally {
    if (keep) process.stdout.write(`release-check-isolated: kept ${paths.home} and ${paths.workspace}\n`)
    else {
      rmSync(paths.home, { recursive: true, force: true })
      rmSync(paths.workspace, { recursive: true, force: true })
    }
  }
}

/** CLI entry. */
function main(argv = process.argv.slice(2)) {
  if (argv.includes('-h') || argv.includes('--help')) {
    process.stdout.write('usage: node scripts/release-check-isolated.mjs [--keep]\n')
    return 0
  }
  try {
    runIsolated({ keep: argv.includes('--keep') })
    return 0
  } catch (error) {
    process.stderr.write(`release-check-isolated: FAIL — ${error instanceof Error ? error.message : String(error)}\n`)
    return 1
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main()
}
