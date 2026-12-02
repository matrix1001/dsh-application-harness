/**
 * The launch preflight's composition reading: which patch rows count as mounted
 * packages, and therefore which artifacts must exist before a launch.
 *
 * The two shapes this file pins are the ones a real profile carries and the
 * reader used to misread (2026-12-01): a GROUP row (`group: true` /
 * `name: cordis:group`) mounts its `config` entries and is not itself a
 * package, and an agent-preset row mounts the rows under `config.plugins` as
 * well as itself. Reading a group's name as a package failed every profile
 * whose bundle stack contains one — the platform's terminal bundle ships
 * exactly that shape.
 *
 * The fixtures are a temp install root + profile; no live home or profile is
 * read.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  missingCompositionArtifacts, mergedPatchRowNames, parsePatchYaml, patchRowNames,
} from '../deployment-packages.mjs'

/** Run `body` with a fresh temp dir, removed afterwards. */
function withFixture(body) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-composition-'))
  try {
    return body(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Write one installed package whose single export entry exists. */
function packageAt(installRoot, name) {
  const dir = join(installRoot, 'node_modules', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name,
    exports: { '.': { types: './lib/index.d.ts', default: './lib/index.js' } },
  }))
  mkdirSync(join(dir, 'lib'), { recursive: true })
  writeFileSync(join(dir, 'lib', 'index.js'), 'export {}\n')
}

/**
 * Build one install root with a bundle whose patch is `patch`, and a profile
 * that lists only that bundle.
 * @returns the two roots the preflight reads.
 */
function fixture(dir, patch, packages) {
  const installRoot = join(dir, 'install')
  const profileDir = join(dir, 'profile')
  const bundleDir = join(installRoot, 'node_modules', 'fixture-bundle')
  mkdirSync(bundleDir, { recursive: true })
  mkdirSync(profileDir, { recursive: true })
  writeFileSync(join(bundleDir, 'package.json'), JSON.stringify({
    name: 'fixture-bundle',
    dsh: { bundle: { patch: 'cordis.patch.yml' } },
  }))
  writeFileSync(join(bundleDir, 'cordis.patch.yml'), patch)
  for (const name of packages) packageAt(installRoot, name)
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
    dsh: { profile: { bundles: ['fixture-bundle'] } },
  }))
  return { installRoot, profileDir }
}

test('a group row contributes its config rows, never the group name', () => {
  const document = parsePatchYaml([
    '- insert:',
    '    - id: terminal-group',
    '      name: cordis:group',
    '      group: true',
    '      config:',
    '        - id: terminal',
    "          name: '@fixture/terminal'",
    '    - id: preset',
    "      name: '@fixture/preset'",
    '      config:',
    '        plugins:',
    '          - id: persona',
    "            name: '@fixture/persona'",
    '',
  ].join('\n'))
  assert.deepEqual(patchRowNames(document), ['@fixture/terminal', '@fixture/preset', '@fixture/persona'])
})

test('the stack composes a re-enabled row and keeps group children', () => {
  const layers = [
    parsePatchYaml([
      '- id: flip',
      "  name: '@fixture/flip'",
      '  disabled: true',
      '- insert:',
      '    - id: preset',
      "      name: '@fixture/preset'",
      '      config:',
      '        plugins:',
      '          - id: persona',
      "            name: '@fixture/persona'",
      '',
    ].join('\n')),
    parsePatchYaml([
      '- id: flip',
      '  disabled: false',
      '',
    ].join('\n')),
  ]
  assert.deepEqual(mergedPatchRowNames(layers), ['@fixture/flip', '@fixture/preset', '@fixture/persona'])
})

test('a disabled group does not demand its children', () => {
  const document = parsePatchYaml([
    '- insert:',
    '    - id: group',
    '      name: cordis:group',
    '      group: true',
    '      disabled: true',
    '      config:',
    '        - name: cordis:group',
    '',
  ].join('\n'))
  assert.deepEqual(patchRowNames(document), [])
})

test('the preflight demands group children and preset plugins but not the group', () => {
  withFixture((dir) => {
    const { installRoot, profileDir } = fixture(dir, [
      '- insert:',
      '    - id: terminal-group',
      '      name: cordis:group',
      '      group: true',
      '      config:',
      '        - id: terminal',
      "          name: '@fixture/terminal'",
      '        - id: absent-terminal',
      "          name: '@fixture/absent-terminal'",
      '    - id: preset',
      "      name: '@fixture/preset'",
      '      config:',
      '        plugins:',
      '          - id: persona',
      "            name: '@fixture/persona'",
      '          - id: absent-persona',
      "            name: '@fixture/absent-persona'",
      '',
    ].join('\n'), ['@fixture/terminal', '@fixture/preset', '@fixture/persona'])
    const { missing } = missingCompositionArtifacts({ installRoot, profileDir, repoRoot: installRoot })
    assert.deepEqual(missing.map(problem => problem.name), ['@fixture/absent-terminal', '@fixture/absent-persona'])
    assert.ok(missing.every(problem => problem.hint === 'row package not installed — run: node scripts/deps.mjs'))
  })
})
