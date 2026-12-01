#!/usr/bin/env node
/**
 * Fast facts for a DSH platform-line upgrade: declared vs installed line,
 * platform packages off the line, and the generated-artifact checks that
 * usually drift first.
 *
 * It is advisory by default. `--strict` makes drift or a failed check exit 1;
 * `--json` is for agents/reports; `--no-artifacts` skips the child checks.
 * @module scripts/dsh-upgrade-scan
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { load as parseYaml } from 'js-yaml'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DEPLOYMENT = join('packages', 'bundle', 'app-harness', 'deployment.yml')

/** Read one JSON file, or undefined when it is absent/broken. */
function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return undefined }
}

/** The deployment's declared platform line. */
export function declaredLineOf(root = ROOT) {
  const path = join(root, DEPLOYMENT)
  if (!existsSync(path)) return undefined
  try { return parseYaml(readFileSync(path, 'utf8'))?.platform?.declaredLine } catch { return undefined }
}

/** One installed package's version. */
function installedVersion(root, name) {
  const path = join(root, 'node_modules', name, 'package.json')
  return readJson(path)?.version
}

/** The installed platform packages and the ones off the declared line. */
export function installedState(root = ROOT) {
  const declared = declaredLineOf(root)
  const installed = installedVersion(root, '@deepseek-ai/dsh')
  const base = join(root, 'node_modules', '@deepseek-ai')
  const packages = []
  if (existsSync(base)) {
    for (const entry of readdirSync(base, { withFileTypes: true })) {
      // cordis/cosmokit/schemastery have their own semver; only `dsh*` follows the line.
      if (!/^dsh(?:-|$)/u.test(entry.name)) continue
      const pkg = readJson(join(base, entry.name, 'package.json'))
      if (typeof pkg?.version !== 'string') continue
      packages.push({ name: entry.name, version: pkg.version })
    }
  }
  const mismatched = packages.filter(pkg => pkg.version !== declared)
  return { declared, installed, packages, mismatched }
}

/** The generated-artifact checks the upgrade normally touches. */
export function artifactCommands() {
  return [
    { id: 'platform-line', script: 'scripts/platform-line.mjs', args: ['--check'] },
    { id: 'platform-fixture', script: 'scripts/sync-platform-fixture.mjs', args: ['--check'] },
    { id: 'bundle-patch', script: 'scripts/generate-bundle-patch.mjs', args: ['--check'] },
    { id: 'api-snapshot', script: 'scripts/verify-api-snapshot.mjs', args: [] },
    { id: 'build-role', script: 'scripts/verify-build-role.mjs', args: [] },
    { id: 'platform-modules', script: 'scripts/verify-platform-modules.mjs', args: [] },
  ]
}

/**
 * Run the artifact checks.
 * @param root - repository root.
 * @param run - injectable spawnSync-compatible runner (tests).
 * @returns one status row per check.
 */
export function artifactChecks(root = ROOT, run = spawnSync) {
  return artifactCommands().map((check) => {
    const path = join(root, check.script)
    if (!existsSync(path)) return { ...check, status: 'skipped', output: 'script not present' }
    const result = run(process.execPath, [path, ...check.args], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_COUNT: '0' },
    })
    const output = `${String(result.stdout ?? '')}${String(result.stderr ?? '')}`.trim()
    return { ...check, status: result.status === 0 ? 'pass' : 'fail', output: output.split('\n').slice(-8).join('\n') }
  })
}

/** Build the scan result. */
export function scan(root = ROOT, { artifacts = true, run = spawnSync } = {}) {
  const state = installedState(root)
  const checks = artifacts ? artifactChecks(root, run) : []
  const versionDrift = state.declared === undefined || state.installed === undefined || state.declared !== state.installed
  const packageDrift = state.mismatched.length > 0
  const artifactDrift = checks.some(check => check.status === 'fail')
  return { ...state, versionDrift, packageDrift, artifactDrift, checks }
}

/** Render one scan as text. */
export function render(result) {
  const lines = [
    'dsh-upgrade-scan',
    `  declared: ${String(result.declared ?? 'MISSING')}`,
    `  installed: ${String(result.installed ?? 'MISSING')}`,
    `  platform packages: ${String(result.packages.length)} (${String(result.mismatched.length)} off the declared line)`,
  ]
  if (result.mismatched.length > 0) {
    for (const pkg of result.mismatched.slice(0, 20)) lines.push(`    ${pkg.name}: ${pkg.version}`)
    if (result.mismatched.length > 20) lines.push(`    … ${String(result.mismatched.length - 20)} more`)
  }
  if (result.checks.length === 0) lines.push('  artifact checks: skipped')
  else {
    lines.push('  artifact checks:')
    for (const check of result.checks) lines.push(`    ${check.status.toUpperCase().padEnd(7)} ${check.id}${check.status === 'skipped' ? ` (${check.output})` : ''}`)
  }
  const drift = result.versionDrift || result.packageDrift || result.artifactDrift
  lines.push(drift ? '  state: DRIFT — resolve the items above before trusting a green gate' : '  state: aligned')
  return lines.join('\n')
}

/** Print usage. */
function usage() {
  process.stdout.write([
    'usage: node scripts/dsh-upgrade-scan.mjs [--json] [--no-artifacts] [--strict]',
    '',
    '  --json          machine-readable result',
    '  --no-artifacts  skip the generated-artifact child checks',
    '  --strict        exit 1 on version/package/artifact drift',
    '',
  ].join('\n'))
}

/** CLI entry. */
function main(argv = process.argv.slice(2)) {
  if (argv.includes('-h') || argv.includes('--help')) { usage(); return 0 }
  const result = scan(ROOT, { artifacts: !argv.includes('--no-artifacts') })
  if (argv.includes('--json')) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  else process.stdout.write(`${render(result)}\n`)
  const drift = result.versionDrift || result.packageDrift || result.artifactDrift
  return argv.includes('--strict') && drift ? 1 : 0
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main()
}
