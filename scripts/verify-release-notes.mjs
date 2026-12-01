#!/usr/bin/env node
/**
 * Validate curated Release notes before they are written into the release tag.
 *
 * The tag annotation is the GitHub Release body's only source, so a malformed
 * or still-draft file would publish an unusable Release. The tag workflow runs
 * this check on the annotation it reads; the release owner runs it locally on
 * the curated file.
 *
 * Usage:
 *   node scripts/verify-release-notes.mjs --version 0.1.2 tmp/release-notes.md
 * @module scripts/verify-release-notes
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** Problems that make notes unfit for a Release body. */
export function notesProblems(text, { version } = {}) {
  const notes = text.trim()
  const problems = []
  if (notes === '') return ['notes are empty']
  if (notes.length < 120) problems.push('notes are too short to describe a release')
  if (!/^##\s+\S+/mu.test(notes)) problems.push('notes have no "##" section')
  if (!/\/compare\/v?\d+\.\d+\.\d+[^\s]*\.\.\.v?\d+\.\d+\.\d+/u.test(notes)) problems.push('notes have no compare link')
  if (/发布草稿|TODO|TBD|FIXME|<!--/u.test(notes)) problems.push('notes still contain a draft placeholder')
  if (version !== undefined && !notes.includes(version)) problems.push(`notes do not mention ${version}`)
  return problems
}

/** Parse `--version X.Y.Z <file>`. */
function parse(args) {
  let version
  let file
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token === '--version') {
      version = args[index + 1]
      index += 1
    } else if (token.startsWith('--')) {
      throw new Error(`unknown argument: ${token}`)
    } else if (file === undefined) {
      file = token
    } else {
      throw new Error(`unexpected argument: ${token}`)
    }
  }
  if (file === undefined) throw new Error('missing notes file')
  return { version, file }
}

function main() {
  let options
  try {
    options = parse(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`verify-release-notes: ${error.message}\nusage: node scripts/verify-release-notes.mjs [--version <X.Y.Z>] <file>\n`)
    process.exit(1)
  }
  const problems = notesProblems(readFileSync(options.file, 'utf8'), { version: options.version })
  if (problems.length > 0) {
    process.stderr.write(`verify-release-notes: FAIL — ${options.file}\n`)
    for (const problem of problems) process.stderr.write(`  - ${problem}\n`)
    process.exit(1)
  }
  process.stdout.write(`verify-release-notes: OK — ${options.file}\n`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
