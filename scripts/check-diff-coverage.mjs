#!/usr/bin/env node
/**
 * The new-code gate: the lines this change adds must be covered.
 *
 * Whole-tree percentages hide the case this gate exists for — a brand-new file
 * that no test imports, drowned by a 99% repository average. Coverage is
 * measured against the lines in `git diff <base> HEAD` (two dots), so a change pays only
 * for what it touches:
 *
 * - instrumented locations that START on an added line are counted;
 * - an added line with no instrumented location (comment, blank, type-only) is
 *   ignored;
 * - files outside the coverage report are ignored (not measured by policy);
 * - the aggregate over all added lines must reach the threshold (default 90%).
 *
 * The base is diffed with two dots: this repository's `master` is a public
 * snapshot commit with no merge base against the development line, so the
 * tree-to-tree diff (everything that differs from the release) is the honest
 * "new code" question.
 *
 * Per file, a change that touches many locations must not be flattened by an
 * unrelated file at 100%: once a file has {@link PER_FILE_MIN_LOCATIONS}
 * changed locations, it must clear {@link PER_FILE_THRESHOLD} on its own.
 *
 * The committed diff is the default: a dirty worktree stops the run instead of
 * judging a tree the CI will never see. `--worktree` judges the working tree
 * (tracked changes only; `git add -N` an untracked file to include it).
 *
 * Usage: node scripts/check-diff-coverage.mjs [--base <ref>] [--coverage <dir>]
 *                                             [--threshold <pct>] [--worktree]
 * @module scripts/check-diff-coverage
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Changed locations a file needs before the per-file floor applies. */
export const PER_FILE_MIN_LOCATIONS = 5

/** The floor a file must clear once it has enough changed locations. */
export const PER_FILE_THRESHOLD = 60

/**
 * Why a dirty worktree blocks the committed diff, or `undefined` when clean.
 * @param {string} status - `git status --porcelain` output.
 * @returns {string | undefined} the refusal message.
 */
export function dirtyTreeHint(status) {
  const dirty = status.split('\n').filter(line => line.trim() !== '')
  if (dirty.length === 0) return undefined
  return `working tree has ${dirty.length} uncommitted path(s); commit them, or pass --worktree to judge the working tree`
}

/**
 * Parse `git diff -U0` output into added line numbers per file.
 * @param {string} text - the diff text.
 * @returns {Map<string, Set<number>>} root-relative POSIX path → added lines.
 */
export function parseAddedLines(text) {
  const files = new Map()
  let current
  for (const line of text.split('\n')) {
    if (line.startsWith('+++ b/')) {
      current = line.slice('+++ b/'.length)
      files.set(current, new Set())
      continue
    }
    if (current === undefined) continue
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/u.exec(line)
    if (hunk === null) continue
    const start = Number(hunk[1])
    const count = hunk[2] === undefined ? 1 : Number(hunk[2])
    for (let offset = 0; offset < count; offset += 1) files.get(current).add(start + offset)
  }
  for (const [file, lines] of files) if (lines.size === 0) files.delete(file)
  return files
}

/**
 * Collect the instrumented locations of one istanbul entry that start on a set
 * of lines.
 * @param {object} entry - the istanbul coverage entry.
 * @param {Set<number>} lines - the changed line numbers.
 * @returns {{ covered: number, total: number }} the counts.
 */
export function countLocations(entry, lines) {
  let covered = 0
  let total = 0
  const hit = (loc) => Number.isFinite(loc?.start?.line) && lines.has(loc.start.line)
  for (const [id, loc] of Object.entries(entry.statementMap ?? {})) {
    if (!hit(loc)) continue
    total += 1
    if ((entry.s?.[id] ?? 0) > 0) covered += 1
  }
  for (const [id, loc] of Object.entries(entry.fnMap ?? {})) {
    if (!hit(loc?.loc)) continue
    total += 1
    if ((entry.f?.[id] ?? 0) > 0) covered += 1
  }
  for (const [id, counts] of Object.entries(entry.b ?? {})) {
    const branch = entry.branchMap?.[id]
    if (branch === undefined) continue
    counts.forEach((count, index) => {
      if (!hit(branch.locations?.[index] ?? branch.loc)) return
      total += 1
      if (count > 0) covered += 1
    })
  }
  return { covered, total }
}

/**
 * Judge changed lines against a coverage report.
 * @param {Record<string, object>} report - istanbul file map (absolute paths).
 * @param {Map<string, Set<number>>} files - changed files (root-relative).
 * @param {string} root - the repo root.
 * @param {number} threshold - the required aggregate percentage.
 * @param {number} perFileThreshold - the floor for a file with enough changed locations.
 * @param {number} perFileMinLocations - how many changed locations trigger that floor.
 * @returns {{ problems: string[], covered: number, total: number, files: { file: string, covered: number, total: number }[] }} the verdict.
 */
export function judgeDiff(report, files, root = ROOT, threshold = 90, perFileThreshold = PER_FILE_THRESHOLD, perFileMinLocations = PER_FILE_MIN_LOCATIONS) {
  const byRelative = new Map()
  for (const [file, entry] of Object.entries(report)) byRelative.set(relative(root, file).split('\\').join('/'), entry)
  const problems = []
  const perFile = []
  let covered = 0
  let total = 0
  for (const [file, lines] of [...files].sort(([left], [right]) => left.localeCompare(right))) {
    const entry = byRelative.get(file)
    if (entry === undefined) continue
    const counts = countLocations(entry, lines)
    if (counts.total === 0) continue
    perFile.push({ file, ...counts })
    covered += counts.covered
    total += counts.total
    if (counts.covered === 0) problems.push(`${file}: ${counts.total} changed location(s), none covered`)
    else if (counts.total >= perFileMinLocations) {
      const filePct = (counts.covered / counts.total) * 100
      if (filePct < perFileThreshold) problems.push(`${file}: ${filePct.toFixed(2)}% of ${counts.total} changed location(s) < ${perFileThreshold}%`)
    }
  }
  const pct = total === 0 ? 100 : (covered / total) * 100
  if (total > 0 && pct < threshold) problems.push(`changed lines: ${pct.toFixed(2)}% < ${threshold}% (${covered}/${total})`)
  return { problems, covered, total, files: perFile }
}

function main() {
  const args = process.argv.slice(2)
  const valueOf = (flag, fallback) => {
    const index = args.indexOf(flag)
    return index === -1 ? fallback : args[index + 1]
  }
  const base = valueOf('--base', process.env.DIFF_BASE ?? 'origin/master')
  const dir = resolve(valueOf('--coverage', join(ROOT, 'coverage')))
  const threshold = Number(valueOf('--threshold', '90'))
  const worktree = args.includes('--worktree')
  if (!worktree) {
    let status = ''
    try {
      status = execFileSync('git', ['status', '--porcelain'], {
        cwd: ROOT, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_COUNT: '0' },
      })
    } catch {
      // The diff below reports an unusable repository; a probe failure is not a verdict here.
    }
    const hint = dirtyTreeHint(status)
    if (hint !== undefined) {
      console.error(`diff-coverage: ${hint}`)
      process.exit(1)
    }
  }
  const diffArgs = ['diff', '-U0', '--no-color', base, ...(worktree ? [] : ['HEAD']), '--', '.']
  let diff
  try {
    diff = execFileSync('git', diffArgs, {
      cwd: ROOT, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, env: { ...process.env, GIT_CONFIG_COUNT: '0' },
    })
  } catch (error) {
    console.error(`diff-coverage: cannot diff against ${base} (${String(error.message ?? error)})`)
    console.error('  pass --base <ref> or set DIFF_BASE; CI needs fetch-depth: 0')
    process.exit(1)
  }
  let report
  try {
    report = JSON.parse(readFileSync(join(dir, 'coverage-final.json'), 'utf8'))
  } catch (error) {
    console.error(`diff-coverage: no readable report in ${dir} (${String(error.message ?? error)})`)
    process.exit(1)
  }
  const files = parseAddedLines(diff)
  const { problems, covered, total, files: perFile } = judgeDiff(report, files, ROOT, threshold)
  if (total === 0) {
    console.log(`diff-coverage: no instrumented lines changed against ${base} — nothing to judge`)
    return
  }
  const pct = ((covered / total) * 100).toFixed(2)
  console.log(`diff-coverage: ${files.size} changed file(s) against ${base}${worktree ? ' (working tree)' : ''} — ${covered}/${total} changed location(s) covered (${pct}%, threshold ${threshold}%)`)
  const worst = perFile.filter(entry => entry.covered / entry.total < threshold).sort((left, right) => left.covered / left.total - right.covered / right.total).slice(0, 10)
  for (const entry of worst) console.log(`  ${entry.file}: ${entry.covered}/${entry.total}`)
  if (problems.length === 0) {
    console.log('diff-coverage: OK')
    return
  }
  console.error(`diff-coverage: FAIL — ${problems.length} problem(s)`)
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) main()
