import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = join(ROOT, 'scripts', 'tag-release.mjs')

function notes(version) {
  return `## 新增功能

- 这是一条足够长的用户语言说明，用来验证受保护的发布 tag 包装脚本能够接受整理后的 release notes，而不是占位草稿。

**完整变更**：https://github.com/matrix1001/dsh-application-harness/compare/v9.9.8...v${version}
`
}

function tempRepo(version = '9.9.9') {
  mkdirSync(join(ROOT, 'tmp'), { recursive: true })
  const dir = mkdtempSync(join(ROOT, 'tmp', 'tag-release-'))
  const git = (args) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  git(['init', '-b', 'master'])
  git(['config', 'user.name', 'Test'])
  git(['config', 'user.email', 'test@example.com'])
  mkdirSync(join(dir, 'packages/bundle/app-harness'), { recursive: true })
  writeFileSync(join(dir, 'packages/bundle/app-harness/package.json'), JSON.stringify({
    name: '@matrix1001/dsh-application-harness',
    version,
  }))
  writeFileSync(join(dir, 'notes.md'), notes(version))
  git(['add', '.'])
  git(['commit', '-m', 'snapshot'])
  return dir
}

function run(dir, args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8' })
}

function readTag(dir, tag) {
  return execFileSync('git', ['tag', '-l', '--format=%(contents)', tag], { cwd: dir, encoding: 'utf8' })
}

test('tag-release creates the verbatim annotation on master', () => {
  const dir = tempRepo()
  try {
    const result = run(dir, ['--version', '9.9.9', '--notes', join(dir, 'notes.md'), '--root', dir])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /tag-release: OK/u)
    assert.match(readTag(dir, 'v9.9.9'), /## 新增功能/u)
    const tagCommit = execFileSync('git', ['rev-parse', 'v9.9.9^{commit}'], { cwd: dir, encoding: 'utf8' }).trim()
    const master = execFileSync('git', ['rev-parse', 'master'], { cwd: dir, encoding: 'utf8' }).trim()
    assert.equal(tagCommit, master)
    assert.equal(execFileSync('git', ['cat-file', '-t', 'v9.9.9'], { cwd: dir, encoding: 'utf8' }).trim(), 'tag')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tag-release refuses drafts, an existing tag, and a bundle mismatch', () => {
  const dir = tempRepo()
  try {
    const draft = join(dir, 'draft.md')
    writeFileSync(draft, '发布草稿：还没有整理')
    assert.notEqual(run(dir, ['--version', '9.9.9', '--notes', draft, '--root', dir]).status, 0)
    assert.equal(execFileSync('git', ['tag', '--list', 'v9.9.9'], { cwd: dir, encoding: 'utf8' }).trim(), '')

    const mismatch = join(dir, 'mismatch.md')
    writeFileSync(mismatch, notes('8.8.8'))
    assert.notEqual(run(dir, ['--version', '8.8.8', '--notes', mismatch, '--root', dir]).status, 0)

    assert.notEqual(run(dir, ['--version', '9.9.9', '--notes', join(dir, 'notes.md'), '--dryrun', '--root', dir]).status, 0)
    assert.notEqual(run(dir, ['--version']).status, 0)

    const ok = run(dir, ['--version', '9.9.9', '--notes', join(dir, 'notes.md'), '--root', dir])
    assert.equal(ok.status, 0, ok.stderr)
    assert.notEqual(run(dir, ['--version', '9.9.9', '--notes', join(dir, 'notes.md'), '--root', dir]).status, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tag-release dry run does not create a tag', () => {
  const dir = tempRepo()
  try {
    const result = run(dir, ['--version', '9.9.9', '--notes', join(dir, 'notes.md'), '--root', dir, '--dry-run'])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /dry run OK/u)
    assert.equal(execFileSync('git', ['tag', '--list', 'v9.9.9'], { cwd: dir, encoding: 'utf8' }).trim(), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
