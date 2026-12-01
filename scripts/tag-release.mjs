#!/usr/bin/env node
/**
 * Create the release tag from curated notes, with the checks that are easy to
 * miss by hand.
 *
 * The tag annotation is the GitHub Release body. This wrapper refuses a draft
 * or malformed notes file, requires `master` to carry the target bundle
 * version, creates the annotated tag with `--cleanup=verbatim` (Git otherwise
 * strips Markdown headings as comments), and reads the annotation back. A tag
 * it created is removed again if the read-back fails.
 *
 * `--root` is a test seam for a temporary repository; normal releases use the
 * checkout this script lives in.
 *
 * Usage:
 *   node scripts/tag-release.mjs --version 0.1.3 --notes tmp/release-notes.md
 *   node scripts/tag-release.mjs --version 0.1.3 --notes tmp/release-notes.md --dry-run
 * @module scripts/tag-release
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { notesProblems } from './verify-release-notes.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Run git in one root and return trimmed stdout. */
function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
}

function fail(message) {
  process.stderr.write(`tag-release: ${message}\n`)
  process.exit(1)
}

function main() {
  const args = process.argv.slice(2)
  const values = new Map()
  let dryRun = false
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token === '--dry-run') {
      dryRun = true
      continue
    }
    if (token === '--version' || token === '--notes' || token === '--root') {
      const value = args[index + 1]
      if (value === undefined || value.startsWith('--')) fail(`${token} needs a value`)
      values.set(token, value)
      index += 1
      continue
    }
    fail(`unknown argument: ${token}`)
  }
  const version = values.get('--version')
  const notes = values.get('--notes')
  const root = resolve(values.get('--root') ?? ROOT)
  if (version === undefined || semver.valid(version) === null || version.includes('-') || notes === undefined) {
    fail('usage: node scripts/tag-release.mjs --version <X.Y.Z> --notes <file> [--dry-run]')
  }
  const tag = `v${version}`

  let text
  try {
    text = readFileSync(resolve(notes), 'utf8')
  } catch {
    fail(`cannot read notes file: ${notes}`)
  }
  const noteProblems = notesProblems(text, { version })
  if (noteProblems.length > 0) {
    process.stderr.write(`tag-release: notes are not ready — ${notes}\n`)
    for (const problem of noteProblems) process.stderr.write(`  - ${problem}\n`)
    process.exit(1)
  }

  let target
  try {
    target = git(root, ['rev-parse', 'master^{commit}'])
  } catch {
    fail('master is not available in this repository')
  }
  let bundle
  try {
    bundle = JSON.parse(git(root, ['show', `${target}:packages/bundle/app-harness/package.json`]))
  } catch {
    fail('the bundle manifest is missing on master')
  }
  if (bundle.version !== version) {
    fail(`master carries bundle ${String(bundle.version)}, expected ${version}; publish the snapshot before tagging`)
  }
  if (git(root, ['tag', '--list', tag]) !== '') {
    fail(`tag ${tag} already exists locally; refusing to replace it`)
  }

  if (dryRun) {
    process.stdout.write(`tag-release: dry run OK — ${tag} -> ${target}\n`)
    return
  }

  let created = false
  try {
    git(root, ['tag', '-a', tag, '--cleanup=verbatim', '-F', resolve(notes), target])
    created = true
    const annotation = git(root, ['tag', '-l', '--format=%(contents)', tag])
    const roundTrip = notesProblems(annotation, { version })
    if (roundTrip.length > 0) throw new Error(`tag annotation failed validation: ${roundTrip.join('; ')}`)
    if (git(root, ['cat-file', '-t', tag]) !== 'tag') throw new Error('tag is not annotated')
    if (git(root, ['rev-parse', `${tag}^{commit}`]) !== target) throw new Error('tag does not point at master')
  } catch (error) {
    if (created) {
      try { git(root, ['tag', '-d', tag]) } catch { /* leave the original failure visible */ }
    }
    fail(error.message)
  }

  process.stdout.write(`tag-release: OK — ${tag} -> ${target}\n`)
  process.stdout.write(`tag-release: push with: git push origin refs/tags/${tag}:refs/tags/${tag}\n`)
}

main()
