#!/usr/bin/env node
/**
 * Draft GitHub Release notes from the dev commits since the previous release
 * marker.
 *
 * The public master line is one snapshot commit per version, so GitHub's
 * generated notes cannot summarize the work: the release body has to be
 * curated. This command produces a starting point grouped by conventional
 * commit type; the release owner rewrites it into user-facing language, then
 * passes the file to `git tag -a -F`.
 *
 * Release markers are LOCAL tags (`dev-vX.Y.Z`) on the release tree commit.
 * They bound the next draft without adding a changelog or history archive to
 * the public tree.
 *
 * Usage:
 *   node scripts/release-notes.mjs --version 0.1.2 --previous v0.1.1 > tmp/release-notes.md
 *   node scripts/release-notes.mjs --version 0.1.2 --since dev-v0.1.1
 * @module scripts/release-notes
 */

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import semver from 'semver'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Display order of the draft sections. */
export const SECTIONS = [
  ['breaking', '破坏性变更'],
  ['feat', '新增功能'],
  ['improve', '体验优化'],
  ['fix', '问题修复'],
  ['engineering', '文档与工程'],
  ['other', '其他'],
]

/** Conventional type to section. Unknown types stay in `other`. */
const TYPE_SECTION = new Map([
  ['feat', 'feat'],
  ['fix', 'fix'],
  ['perf', 'improve'],
  ['refactor', 'improve'],
  ['revert', 'fix'],
  ['docs', 'engineering'],
  ['test', 'engineering'],
  ['build', 'engineering'],
  ['ci', 'engineering'],
  ['chore', 'engineering'],
  ['style', 'engineering'],
])

/** Run git and return its trimmed stdout. */
function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
}

/** Commits reachable from HEAD but not from `since`, oldest first. */
export function commitsBetween(since) {
  const format = '%h%x1f%s%x1f%b%x1e'
  const raw = execFileSync('git', ['log', '--no-merges', '--reverse', `--format=${format}`, `${since}..HEAD`], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  return raw
    .split('\x1e')
    .map((record) => record.trim())
    .filter((record) => record !== '')
    .map((record) => {
      const [hash, subject, body = ''] = record.split('\x1f')
      return { hash, subject, body }
    })
}

/**
 * Classify one commit.
 * @returns {{section: string, text: string, scope?: string, hash: string} | null} null for release bumps.
 */
export function classify(commit) {
  const match = /^([a-z]+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/u.exec(commit.subject)
  if (match === null) return { section: 'other', text: commit.subject, hash: commit.hash }
  const [, type, scope, bang, text] = match
  if (type === 'chore' && scope === 'release') return null
  const breaking = bang === '!' || /BREAKING[ -]CHANGE/u.test(commit.body ?? '')
  return {
    section: breaking ? 'breaking' : (TYPE_SECTION.get(type) ?? 'other'),
    text,
    ...(scope === undefined || scope === '' ? {} : { scope }),
    hash: commit.hash,
  }
}

/**
 * Render a draft. This is intentionally a draft: it keeps commit hashes and a
 * notice the release owner must remove while curating.
 */
export function renderDraft({ version, previous, commits, repository }) {
  const groups = new Map(SECTIONS.map(([id]) => [id, []]))
  for (const commit of commits) {
    const entry = classify(commit)
    if (entry === null) continue
    const suffix = entry.scope === undefined ? `(${entry.hash})` : `（${entry.scope}，${entry.hash}）`
    groups.get(entry.section).push(`- ${entry.text} ${suffix}`)
  }
  const lines = [
    `# ${version}`,
    '',
    '> 发布草稿：按用户语言整理分类，补上亮点、兼容性与验证边界，再写入 tag。',
    '',
  ]
  for (const [id, title] of SECTIONS) {
    const entries = groups.get(id)
    if (entries.length === 0) continue
    lines.push(`## ${title}`, '', ...entries, '')
  }
  if (previous !== undefined) {
    const previousVersion = previous.replace(/^v/u, '')
    lines.push(`**完整变更**：${repository}/compare/v${previousVersion}...v${version}`, '')
  }
  return `${lines.join('\n').trimEnd()}\n`
}

/** The public repository URL, normalized from the bundle manifest. */
export function repositoryUrl() {
  const bundle = JSON.parse(readFileSync(join(ROOT, 'packages/bundle/app-harness/package.json'), 'utf8'))
  return String(bundle.repository?.url ?? '')
    .replace(/^git\+/u, '')
    .replace(/\.git$/u, '')
}

/** The highest local `dev-v*` marker below the target version. */
export function markerBefore(version) {
  const versions = git(['tag', '--list', 'dev-v*'])
    .split('\n')
    .map((tag) => tag.replace(/^dev-v/u, ''))
    .filter((value) => semver.valid(value) !== null && semver.lt(value, version))
    .sort(semver.rcompare)
  return versions.length === 0 ? undefined : `dev-v${versions[0]}`
}

/** The highest public `v*` release tag below the target version. */
export function tagBefore(version) {
  const versions = git(['tag', '--list', 'v*'])
    .split('\n')
    .map((tag) => tag.replace(/^v/u, ''))
    .filter((value) => /^\d+\.\d+\.\d+$/u.test(value) && semver.lt(value, version))
    .sort(semver.rcompare)
  return versions.length === 0 ? undefined : `v${versions[0]}`
}

/** Read one `--flag value` pair. */
function valueOf(args, flag) {
  const index = args.indexOf(flag)
  return index === -1 ? undefined : args[index + 1]
}

function main() {
  const args = process.argv.slice(2)
  const version = valueOf(args, '--version')
  if (version === undefined || semver.valid(version) === null || version.includes('-')) {
    process.stderr.write('usage: node scripts/release-notes.mjs --version <X.Y.Z> [--since <ref>] [--previous <vX.Y.Z>]\n')
    process.exit(1)
  }
  const since = valueOf(args, '--since') ?? markerBefore(version)
  if (since === undefined) {
    process.stderr.write(`release-notes: no dev-v* marker below ${version}; create one with \`git tag dev-v<version> <release-commit>\` or pass --since\n`)
    process.exit(1)
  }
  const previous = valueOf(args, '--previous') ?? tagBefore(version)
  if (previous !== undefined && !/^v\d+\.\d+\.\d+$/u.test(previous)) {
    process.stderr.write(`release-notes: --previous must be vX.Y.Z, got ${previous}\n`)
    process.exit(1)
  }
  const commits = commitsBetween(since)
  process.stderr.write(`release-notes: ${String(commits.length)} commit(s) in ${since}..HEAD\n`)
  process.stdout.write(renderDraft({ version, previous, commits, repository: repositoryUrl() }))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
