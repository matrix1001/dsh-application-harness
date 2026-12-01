#!/usr/bin/env node
/**
 * Start one isolated validation instance for an application candidate.
 *
 * The instance owns a fresh `HOME`, `DSH_HOME`, `application-harness` profile, workspace
 * and port under the OS temp directory (`<tmp>/dsh-app-validation/validation-<app>/`); it never reads or writes the daily
 * world. The platform CLI is the installed line's binary, so the candidate is
 * whatever this worktree has just built. Nothing is applied to the daily
 * deployment: promotion is a separate, explicit deployment action.
 *
 * Usage:
 *   node scripts/validate-app.mjs --app notes [--port 0]
 *   node scripts/validate-app.mjs --app notes --keep   # leave the temp world
 *   node scripts/validate-app.mjs --app notes --check  # checks only: no world, no instance
 *
 * The URL is printed once dsh reports it; the process keeps running until
 * Ctrl-C. `--port 0` lets the OS choose a free port.
 *
 * `--check` answers the pre-flight question by itself: it runs the argument,
 * declaration and build-artifact checks only, prints the candidate with the
 * artifacts it verified, and exits 0. It creates no world, resolves no platform
 * CLI and starts no instance, so it is cheap enough to run before every build.
 *
 * Before booting anything it refuses an unbuilt candidate: the host's
 * `lib/index.js` must exist, and when the application ships a view (declared in
 * the descriptor's `client.packages`, or present as `apps/<app>/view`) so must
 * that view's `lib/client.js`. Checking only the host booted a real profile
 * whose page was missing, which is exactly the failure the instance exists to
 * disprove.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { installedDshBin } from './launch-apps.mjs'

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const PROFILE = 'application-harness'

/**
 * Parse the validation command line.
 * @param {string[]} argv - arguments after the script name.
 * @returns {{ app: string, port: number, keep: boolean, check: boolean, root?: string, help: boolean }} options.
 */
export function parseValidateArgs(argv) {
  const options = { app: '', port: 0, keep: false, check: false, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') { options.help = true; continue }
    if (arg === '--keep') { options.keep = true; continue }
    if (arg === '--check') { options.check = true; continue }
    if (arg === '--app' || arg === '--port' || arg === '--root') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} needs a value`)
      index += 1
      if (arg === '--app') options.app = value
      else if (arg === '--port') {
        const port = Number(value)
        if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('--port must be an integer between 0 and 65535')
        options.port = port
      }
      else options.root = resolve(value)
      continue
    }
    throw new Error(`unknown argument ${arg}`)
  }
  if (!options.help && !/^[a-z][a-z0-9-]*$/u.test(options.app)) throw new Error('--app must be a stable application id (lower-case letters, digits, dash)')
  return options
}

/** The URL dsh prints once the web app is listening. */
export function webUrlOf(line) {
  const match = /dsh web:\s+(https?:\/\/\S+)/u.exec(line)
  return match?.[1]
}

/** The per-app isolated world directory. */
export function validationPaths(root = join(tmpdir(), 'dsh-app-validation'), app) {
  const base = join(root, `validation-${app}`)
  return { base, home: join(base, 'home'), userHome: join(base, 'user-home'), workspace: join(base, 'workspace') }
}

/** Escape a literal string for use inside a RegExp body. */
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

/**
 * The `client:` block of the deployment descriptor — the only place a client
 * plugin package (including a view) is declared. The block ends at the next
 * top-level key, so a name that happens to appear elsewhere in the file cannot
 * be mistaken for a declared client package.
 * @param {string} deploymentText - `deployment.yml`'s text.
 * @returns {string} the block's text (empty when the file declares no `client:` section).
 */
function clientSectionOf(deploymentText) {
  const lines = deploymentText.split('\n')
  const start = lines.findIndex((line) => /^client:\s*$/u.test(line))
  if (start < 0) return ''
  const block = []
  for (const line of lines.slice(start + 1)) {
    if (/^\S/u.test(line)) break
    block.push(line)
  }
  return block.join('\n')
}

/**
 * Whether an application ships a view half. Two independent signals, either of
 * which is enough: the descriptor lists `@matrix1001/dsh-application-harness-<app>-view`
 * in `client.packages`, or the view package directory exists on disk (a freshly
 * scaffolded app may not be wired into the descriptor yet).
 * @param {string} root - the repository root.
 * @param {string} app - the application id.
 * @param {string} deploymentText - `deployment.yml`'s text.
 * @returns {boolean} true when the application has a view.
 */
export function hasView(root, app, deploymentText) {
  if (existsSync(join(root, 'apps', app, 'view'))) return true
  const name = `@matrix1001/dsh-application-harness-${app}-view`
  return new RegExp(`^\\s+-\\s+'?${escapeRegExp(name)}'?\\s*$`, 'mu').test(clientSectionOf(deploymentText))
}

/**
 * The build artifacts the named application must ship, present or not.
 *
 * The host entry is `apps/<app>/host/lib/index.js`; an application with a view
 * ({@link hasView}) additionally needs `apps/<app>/view/lib/client.js` — the
 * browser half the shell's page registry loads. One list feeds both the
 * pre-flight ({@link missingBuildArtifacts}) and the `--check` report, so a
 * verified artifact can never differ from an enforced one.
 * @param {string} root - the repository root.
 * @param {string} app - the application id.
 * @param {string} deploymentText - `packages/bundle/app-harness/deployment.yml`'s text.
 * @returns {string[]} the expected artifacts' absolute paths (host first).
 */
export function expectedBuildArtifacts(root, app, deploymentText) {
  const artifacts = [join(root, 'apps', app, 'host', 'lib/index.js')]
  if (hasView(root, app, deploymentText)) artifacts.push(join(root, 'apps', app, 'view', 'lib/client.js'))
  return artifacts
}

/**
 * The expected build artifacts ({@link expectedBuildArtifacts}) that are
 * missing. A pure predicate over the tree and the descriptor text: it reads
 * existence, never writes, logs or exits, so the pre-flight can be tested
 * without booting a profile. An unbuilt view boots a profile with no page,
 * which is the state this check exists to refuse.
 * @param {string} root - the repository root.
 * @param {string} app - the application id.
 * @param {string} deploymentText - `packages/bundle/app-harness/deployment.yml`'s text.
 * @returns {string[]} the missing artifacts' absolute paths (host first; empty = complete).
 */
export function missingBuildArtifacts(root, app, deploymentText) {
  return expectedBuildArtifacts(root, app, deploymentText).filter((artifact) => !existsSync(artifact))
}

function main() {
  let options
  try { options = parseValidateArgs(process.argv.slice(2)) } catch (error) {
    console.error(`validate-app: ${String(error.message ?? error)}`)
    process.exit(2)
  }
  if (options.help) {
    console.log('usage: node scripts/validate-app.mjs --app <id> [--check] [--port <n>] [--keep] [--root <dir>]')
    return
  }
  const paths = validationPaths(options.root, options.app)
  // `--app` must name an application this repo actually deploys; otherwise the
  // command boots a full profile and prints a URL that proves nothing about the
  // named candidate.
  const deployment = readFileSync(join(REPOSITORY_ROOT, 'packages/bundle/app-harness/deployment.yml'), 'utf8')
  if (!new RegExp(`^\\s*- id: ${options.app}$`, 'mu').test(deployment)) {
    console.error(`validate-app: ${options.app} is not declared in packages/bundle/app-harness/deployment.yml`)
    process.exit(2)
  }
  // Refuse an unbuilt candidate BEFORE creating a world: booting a profile for
  // a half-built application yields a real-looking instance with no page.
  const missing = missingBuildArtifacts(REPOSITORY_ROOT, options.app, deployment)
  if (missing.length > 0) {
    console.error(`validate-app: ${options.app} has no built output for ${missing.map((path) => relative(REPOSITORY_ROOT, path)).join(', ')} — run: pnpm run build:dev`)
    process.exit(2)
  }
  // `--check` stops HERE: the arguments, the descriptor entry and the build
  // artifacts are exactly what it promises to check. No world, no CLI
  // resolution, no instance — so it is safe to run in a dirty checkout and
  // before the build it is meant to precede.
  if (options.check) {
    console.log(`validate-app: ${options.app} — candidate is declared and built`)
    for (const artifact of expectedBuildArtifacts(REPOSITORY_ROOT, options.app, deployment)) {
      console.log(`  ✔ ${relative(REPOSITORY_ROOT, artifact)}`)
    }
    console.log('validate-app: --check created no isolated world and started no instance')
    return
  }
  for (const dir of [paths.home, paths.userHome, paths.workspace]) mkdirSync(dir, { recursive: true })
  const resolved = { bin: installedDshBin(REPOSITORY_ROOT), source: 'install' }
  if (!existsSync(resolved.bin)) {
    console.error(`validate-app: the installed platform CLI is missing (${resolved.bin}) — run: node scripts/deps.mjs`)
    process.exit(2)
  }
  const env = {
    ...process.env,
    HOME: paths.userHome,
    DSH_HOME: paths.home,
    DSH_WORKSPACE: paths.workspace,
  }
  console.log(`validate-app: ${options.app} -> ${paths.base}`)
  const setup = spawnSync(process.execPath, [join(REPOSITORY_ROOT, 'scripts', 'setup.mjs'), '--no-build', '--no-install', '--profile', PROFILE], {
    env, stdio: 'inherit', cwd: REPOSITORY_ROOT,
  })
  if (setup.status !== 0) process.exit(setup.status ?? 1)
  const child = spawn(process.execPath, [resolved.bin, '--profile', PROFILE, '--no-open', '--port', String(options.port)], {
    env, cwd: paths.workspace, stdio: ['ignore', 'pipe', 'pipe'],
  })
  const cleanup = () => { if (!options.keep) rmSync(paths.base, { recursive: true, force: true }) }
  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    child.kill('SIGTERM')
    cleanup()
    process.exit(130)
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  let printed = false
  const show = (chunk, stream) => {
    const text = String(chunk)
    stream.write(text)
    if (!printed) {
      const url = webUrlOf(text)
      if (url !== undefined) {
        printed = true
        console.log(`validate-app: isolated URL ${url}`)
        console.log('validate-app: the daily deployment and data were not touched')
      }
    }
  }
  child.stdout.on('data', (chunk) => { show(chunk, process.stdout) })
  child.stderr.on('data', (chunk) => { show(chunk, process.stderr) })
  child.on('exit', (code) => {
    if (!options.keep) cleanup()
    else console.log(`validate-app: kept ${paths.base}`)
    process.exit(code ?? 0)
  })
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
