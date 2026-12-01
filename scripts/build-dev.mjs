#!/usr/bin/env node
/**
 * The development build: typecheck and emit against the installed platform
 * line, then bundle JavaScript.
 * @module scripts/build-dev
 */
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { staleEmittedPackages } from './build-dev-freshness.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// The release gate runs `typecheck` as its own step immediately before the
// build. Re-running it here would duplicate the same project graph; a direct
// `pnpm run build` (no flag) keeps the check.
const SKIP_TYPECHECK = process.argv.includes('--skip-typecheck')
// A cold build: re-emit every project instead of trusting `.tsbuildinfo`.
// `pnpm run build -- --force` is the explicit entry; the gate stays warm.
const FORCE_TYPECHECK = process.argv.includes('--force')

/** Run one step and stop at the first failure. */
function run(label, command, args, env = process.env) {
  process.stdout.write(`build:dev: ${label}\n`)
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', env })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

if (!SKIP_TYPECHECK) run('typecheck', process.execPath, [join(ROOT, 'scripts', 'typecheck.mjs'), ...(FORCE_TYPECHECK ? ['--force'] : [])])
else {
  const stale = await staleEmittedPackages(ROOT)
  if (stale.length > 0) {
    for (const entry of stale) process.stderr.write(`build:dev: stale emitted types for ${entry.packageRoot}\n`)
    process.stderr.write('build:dev: run `pnpm run typecheck` before using --skip-typecheck\n')
    process.exit(1)
  }
  process.stdout.write('build:dev: typecheck skipped — emitted types are fresh\n')
}
run('bundle host', process.execPath, [join(ROOT, 'node_modules', 'tsdown', 'dist', 'run.mjs')])
run('bundle client', process.execPath, [join(ROOT, 'node_modules', 'tsdown', 'dist', 'run.mjs')], { ...process.env, DSH_BUILD_FACE: 'client' })
