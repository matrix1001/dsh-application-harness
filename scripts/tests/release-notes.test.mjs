import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classify, renderDraft } from '../release-notes.mjs'
import { notesProblems } from '../verify-release-notes.mjs'

const REPO = 'https://github.com/matrix1001/dsh-application-harness'

test('classify maps conventional commits and keeps breaking changes separate', () => {
  assert.equal(classify({ hash: 'a1', subject: 'feat(client): add the dock', body: '' }).section, 'feat')
  assert.equal(classify({ hash: 'b2', subject: 'fix: keep the tab', body: '' }).section, 'fix')
  assert.equal(classify({ hash: 'c3', subject: 'perf: shorten the boot', body: '' }).section, 'improve')
  assert.equal(classify({ hash: 'd4', subject: 'docs: record the boundary', body: '' }).section, 'engineering')
  assert.equal(classify({ hash: 'e5', subject: 'feat!: drop the legacy entry', body: '' }).section, 'breaking')
  assert.equal(classify({ hash: 'f6', subject: 'fix: change the wire', body: 'BREAKING CHANGE: new shape' }).section, 'breaking')
  assert.equal(classify({ hash: 'g7', subject: 'an unconventional subject', body: '' }).section, 'other')
})

test('classify drops release bumps from the draft', () => {
  assert.equal(classify({ hash: 'h8', subject: 'chore(release): start 0.1.2-dev.0', body: '' }), null)
})

test('renderDraft groups entries and carries the compare link', () => {
  const draft = renderDraft({
    version: '0.1.2',
    previous: 'v0.1.1',
    repository: REPO,
    commits: [
      { hash: 'a1', subject: 'feat(client): add the dock', body: '' },
      { hash: 'b2', subject: 'fix: keep the tab', body: '' },
      { hash: 'c3', subject: 'chore(release): start 0.1.2-dev.0', body: '' },
      { hash: 'd4', subject: 'feat!: drop the legacy entry', body: '' },
    ],
  })
  assert.match(draft, /## 新增功能/u)
  assert.match(draft, /add the dock/u)
  assert.match(draft, /## 破坏性变更/u)
  assert.match(draft, /drop the legacy entry/u)
  assert.doesNotMatch(draft, /start 0\.1\.2-dev\.0/u)
  assert.match(draft, new RegExp(`${REPO.replaceAll('.', '\\.')}/compare/v0\\.1\\.1\\.\\.\\.v0\\.1\\.2`, 'u'))
})

test('notesProblems accepts curated notes', () => {
  const notes = `## 新增功能

- 应用区按会话组织标签页，页面上下文随会话切换，切换后仍保留原来的阅读位置。

## 问题修复

- 修复权限失败时重复提示的问题，错误原因收进状态面板，页面只保留一个恢复入口。

**完整变更**：${REPO}/compare/v0.1.1...v0.1.2
`
  assert.deepEqual(notesProblems(notes, { version: '0.1.2' }), [])
})

test('notesProblems rejects drafts, empty bodies and missing links', () => {
  const notes = `## 新增功能

- 一部分足够长的用户语言说明，用来让发布说明看起来像真正的说明而不是占位文本。

**完整变更**：${REPO}/compare/v0.1.1...v0.1.2
`
  assert.ok(notesProblems('', {}).includes('notes are empty'))
  assert.ok(notesProblems('发布草稿：这里还没有整理', {}).length > 0)
  assert.ok(notesProblems(notes.replace(/\/compare\/\S+/u, ''), { version: '0.1.2' }).some((problem) => problem.includes('compare')))
  assert.ok(notesProblems(notes, { version: '0.1.3' }).some((problem) => problem.includes('0.1.3')))
  assert.ok(notesProblems(notes.replace('## 新增功能', '新增功能'), {}).some((problem) => problem.includes('##')))
})
