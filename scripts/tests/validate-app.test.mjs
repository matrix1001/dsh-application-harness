import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hasView, missingBuildArtifacts, parseValidateArgs, validationPaths, webUrlOf } from '../validate-app.mjs'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'validate-app.mjs')

test('parseValidateArgs accepts the isolated validation flags', () => {
  assert.deepEqual(parseValidateArgs(['--app', 'notes', '--port', '3200', '--keep']), {
    app: 'notes', port: 3200, keep: true, check: false, help: false,
  })
  assert.equal(parseValidateArgs(['--app', 'notes', '--check']).check, true)
  // `--check` composes with the other flags: it only shortens what runs.
  assert.deepEqual(
    { check: parseValidateArgs(['--app', 'notes', '--keep', '--check']).check, keep: parseValidateArgs(['--app', 'notes', '--keep', '--check']).keep },
    { check: true, keep: true },
  )
  assert.equal(parseValidateArgs(['--app', 'notes', '--root', 'tmp/x']).root, resolve('tmp/x'))
  assert.equal(parseValidateArgs(['--help']).help, true)
})

test('parseValidateArgs rejects missing or malformed values', () => {
  assert.throws(() => parseValidateArgs(['--app']), /needs a value/u)
  assert.throws(() => parseValidateArgs(['--app', 'Notes']), /stable application id/u)
  assert.throws(() => parseValidateArgs(['--app', 'notes', '--port', 'x']), /integer/u)
  assert.throws(() => parseValidateArgs(['--app', 'notes', '--port', '-1']), /integer/u)
  assert.throws(() => parseValidateArgs(['--app', 'notes', '--other']), /unknown argument/u)
})

test('webUrlOf extracts the listening URL and ignores other lines', () => {
  assert.equal(webUrlOf('dsh web: http://127.0.0.1:3200/?token=x'), 'http://127.0.0.1:3200/?token=x')
  assert.equal(webUrlOf('starting'), undefined)
})

test('validationPaths stays under the configured root', () => {
  const paths = validationPaths('/srv/root', 'notes')
  assert.equal(paths.base, '/srv/root/validation-notes')
  assert.equal(paths.home, '/srv/root/validation-notes/home')
  assert.equal(paths.workspace, '/srv/root/validation-notes/workspace')
})

// ---- built-artifact pre-flight --------------------------------------------
// The instance used to boot on the host's lib/index.js alone: a view package
// that was never rebuilt produced a live URL for an application with no page,
// which is precisely the state the isolated instance claims to disprove.

/** A temp repository root carrying the named files (an empty body is enough). */
function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-validate-app-'))
  for (const rel of files) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), '')
  }
  return root
}

/** The host artifact a candidate must have built. */
const hostEntry = (root, app) => join(root, 'apps', app, 'host', 'lib/index.js')

/** The browser artifact a view-bearing candidate must have built. */
const viewEntry = (root, app) => join(root, 'apps', app, 'view', 'lib/client.js')

/** A descriptor text shaped like the real one: `applications` plus a `client:` roster. */
function deploymentText(app, { view = false } = {}) {
  return `applications:
  - id: ${app}
    package: '@matrix1001/dsh-application-harness-${app}'

client:
  packages:
    - '@matrix1001/dsh-application-harness-client-applications'
${view ? `    - '@matrix1001/dsh-application-harness-${app}-view'\n` : ''}  inlined:
    - '@matrix1001/dsh-application-harness-client-chrome'
`
}

test('a host-only application needs only the host entry point', () => {
  const root = fixture(['apps/demo/host/package.json', 'apps/demo/host/lib/index.js'])
  try {
    assert.deepEqual(missingBuildArtifacts(root, 'demo', deploymentText('demo')), [])
    // Another application's view is not this application's view.
    assert.equal(hasView(root, 'demo', deploymentText('other', { view: true })), false)
    // A view name outside the `client:` block declares nothing: only that
    // roster feeds the deployment (its `applications` entries name hosts).
    const elsewhere = `applications:
  - id: demo
    package: '@matrix1001/dsh-application-harness-demo'
    - '@matrix1001/dsh-application-harness-demo-view'

client:
  packages:
    - '@matrix1001/dsh-application-harness-client-applications'
`
    assert.equal(hasView(root, 'demo', elsewhere), false)
    // An unbuilt host is reported, never silently skipped.
    assert.deepEqual(missingBuildArtifacts(root, 'solo', deploymentText('solo')), [hostEntry(root, 'solo')])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an application with a view is complete when both entry points exist', () => {
  const root = fixture([
    'apps/demo/host/lib/index.js',
    'apps/demo/view/lib/index.js',
    'apps/demo/view/lib/client.js',
  ])
  try {
    assert.equal(hasView(root, 'demo', deploymentText('demo', { view: true })), true)
    assert.deepEqual(missingBuildArtifacts(root, 'demo', deploymentText('demo', { view: true })), [])
    // The view directory alone marks the view half, so a freshly scaffolded
    // app is checked before its descriptor entry exists.
    assert.equal(hasView(root, 'demo', deploymentText('demo')), true)
    assert.deepEqual(missingBuildArtifacts(root, 'demo', deploymentText('demo')), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a view without its built client bundle is refused before booting', () => {
  const root = fixture([
    'apps/declared/host/lib/index.js',
    'apps/onDisk/host/lib/index.js',
    'apps/onDisk/view/src/client/index.ts',
    'apps/bare/view/src/client/index.ts',
  ])
  try {
    // Declared in the descriptor's client roster, view package not even present.
    assert.deepEqual(
      missingBuildArtifacts(root, 'declared', deploymentText('declared', { view: true })),
      [viewEntry(root, 'declared')],
    )
    // View package on disk (sources only) but its bundle was never built.
    assert.deepEqual(
      missingBuildArtifacts(root, 'onDisk', deploymentText('onDisk')),
      [viewEntry(root, 'onDisk')],
    )
    // Both halves unbuilt: the report names both, host first.
    assert.deepEqual(
      missingBuildArtifacts(root, 'bare', deploymentText('bare', { view: true })),
      [hostEntry(root, 'bare'), viewEntry(root, 'bare')],
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// ---- --check: the pre-flight without a world ------------------------------
// Check mode exists so a dirty checkout can ask "is this candidate declared and
// built?" without paying for a profile. It must never create the isolated world
// a full run owns — that is the assertion the last line of the first case makes.

test('--check verifies a real candidate without creating its isolated world', () => {
  const world = join(tmpdir(), 'dsh-app-validation', 'validation-notes')
  // A leftover world would make the "created nothing" claim unprovable; tmp/ is
  // disposable, so the fix is to remove it rather than to weaken the check.
  assert.equal(existsSync(world), false, 'the temp validation world is left over from an earlier run — remove it and re-run')
  // The artifacts the real workspace ships; an unbuilt checkout must fail here
  // with the reason rather than as a bare exit-code mismatch below.
  for (const artifact of ['apps/notes/host/lib/index.js', 'apps/notes/view/lib/client.js']) {
    assert.ok(existsSync(join(ROOT, artifact)), `${artifact} is missing — run \`pnpm run build:dev\` before the script-plane tests`)
  }
  const run = spawnSync(process.execPath, [SCRIPT, '--app', 'notes', '--check'], { encoding: 'utf8', cwd: ROOT })
  const output = `${run.stdout}${run.stderr}`
  assert.equal(run.status, 0, output)
  // The candidate's name and the artifacts it verified are the report.
  assert.match(output, /validate-app: notes\b/u)
  assert.match(output, /apps\/notes\/host\/lib\/index\.js/u)
  assert.match(output, /apps\/notes\/view\/lib\/client\.js/u)
  // No world, no instance: neither the base directory nor its home child exists.
  assert.equal(existsSync(world), false)
  assert.equal(existsSync(join(world, 'home')), false)
})

test('--check keeps the failure exit code of the checks it runs', () => {
  const world = join(tmpdir(), 'dsh-app-validation', 'validation-nosuchapp')
  const run = spawnSync(process.execPath, [SCRIPT, '--app', 'nosuchapp', '--check'], { encoding: 'utf8', cwd: ROOT })
  assert.equal(run.status, 2)
  assert.match(run.stderr, /not declared in packages\/bundle\/app-harness\/deployment\.yml/u)
  assert.equal(existsSync(world), false)
})
