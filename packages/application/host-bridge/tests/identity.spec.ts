// Directory-derived identity: only a validated application source root or the
// configured conversation directory classifies; everything else is ordinary.
import { describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classifyDirectory, type AppRootCacheEntry, type IdentityInputs } from '../src/identity.ts'

function appRow(root: string, appId: string, declared = appId): void {
  const host = join(root, 'apps', appId, 'host')
  mkdirSync(host, { recursive: true })
  writeFileSync(join(host, 'package.json'), JSON.stringify({ name: `@scope/${appId}`, dsh: { appRow: { id: declared, name: `@scope/${appId}` } } }))
}

function inputs(root: string, conversation: string, registered: readonly string[] = ['notes']): IdentityInputs {
  return {
    sourceRoot: () => root,
    conversationRoot: () => conversation,
    registered: appId => registered.includes(appId),
  }
}

describe('directory-derived identity', () => {
  it('classifies the conversation directory and its subdirectories', () => {
    const dir = mkdtempSync(join(tmpdir(), 'identity-conversation-'))
    const conversation = join(dir, 'app-conversation')
    const nested = join(conversation, 'nested')
    mkdirSync(nested, { recursive: true })
    try {
      const cache = new Map<string, AppRootCacheEntry>()
      expect(classifyDirectory(conversation, inputs(dir, conversation), cache)).toEqual({ kind: 'conversation' })
      expect(classifyDirectory(nested, inputs(dir, conversation), cache)).toEqual({ kind: 'conversation' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('classifies a validated application source root and its subdirectories', () => {
    const dir = mkdtempSync(join(tmpdir(), 'identity-development-'))
    appRow(dir, 'notes')
    const app = join(dir, 'apps', 'notes')
    const host = join(app, 'host')
    try {
      const cache = new Map<string, AppRootCacheEntry>()
      expect(classifyDirectory(app, inputs(dir, join(dir, 'conversation')), cache)).toEqual({ kind: 'development', appId: 'notes' })
      expect(classifyDirectory(host, inputs(dir, join(dir, 'conversation')), cache)).toEqual({ kind: 'development', appId: 'notes' })
      // A second read hits the cached validation.
      expect(classifyDirectory(app, inputs(dir, join(dir, 'conversation')), cache)).toEqual({ kind: 'development', appId: 'notes' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('refuses a missing directory, a missing app root, an unregistered app and a mismatched appRow', () => {
    const dir = mkdtempSync(join(tmpdir(), 'identity-ordinary-'))
    appRow(dir, 'notes')
    appRow(dir, 'todo', 'other')
    try {
      const cache = new Map<string, AppRootCacheEntry>()
      expect(classifyDirectory(join(dir, 'missing'), inputs(dir, join(dir, 'conversation')), cache)).toEqual({ kind: 'ordinary' })
      expect(classifyDirectory(join(dir, 'apps', 'missing'), inputs(dir, join(dir, 'conversation')), cache)).toEqual({ kind: 'ordinary' })
      expect(classifyDirectory(join(dir, 'apps', 'notes'), inputs(dir, join(dir, 'conversation'), []), cache)).toEqual({ kind: 'ordinary' })
      expect(classifyDirectory(join(dir, 'apps', 'todo'), inputs(dir, join(dir, 'conversation'), ['todo']), cache)).toEqual({ kind: 'ordinary' })
      // A path outside `apps/` is not an application.
      expect(classifyDirectory(join(dir, 'packages'), inputs(dir, join(dir, 'conversation')), cache)).toEqual({ kind: 'ordinary' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('refuses a file, a missing host package, an unreadable package and a stale source root', () => {
    const dir = mkdtempSync(join(tmpdir(), 'identity-broken-'))
    const file = join(dir, 'file')
    writeFileSync(file, 'x')
    mkdirSync(join(dir, 'apps', 'notes'), { recursive: true })
    mkdirSync(join(dir, 'apps', 'todo', 'host'), { recursive: true })
    writeFileSync(join(dir, 'apps', 'todo', 'host', 'package.json'), '{ not json')
    mkdirSync(join(dir, 'packages'), { recursive: true })
    try {
      const cache = new Map<string, AppRootCacheEntry>()
      const area = join(dir, 'conversation')
      expect(classifyDirectory(file, inputs(dir, area), cache)).toEqual({ kind: 'ordinary' })
      expect(classifyDirectory(join(dir, 'apps', 'notes'), inputs(dir, area, ['notes']), cache)).toEqual({ kind: 'ordinary' })
      expect(classifyDirectory(join(dir, 'apps', 'todo'), inputs(dir, area, ['todo']), cache)).toEqual({ kind: 'ordinary' })
      expect(classifyDirectory(join(dir, 'packages'), inputs(dir, area), cache)).toEqual({ kind: 'ordinary' })
      expect(classifyDirectory(dir, { ...inputs(dir, area), sourceRoot: () => join(dir, 'missing') }, cache)).toEqual({ kind: 'ordinary' })
      expect(classifyDirectory(dir, inputs(join(dir, 'other'), area), cache)).toEqual({ kind: 'ordinary' })
      // The unreadable package is cached as invalid: a second read answers the same.
      expect(classifyDirectory(join(dir, 'apps', 'todo'), inputs(dir, area, ['todo']), cache)).toEqual({ kind: 'ordinary' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('answers ordinary when there is no source checkout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'identity-no-source-'))
    try {
      const noSource: IdentityInputs = { sourceRoot: () => undefined, conversationRoot: () => join(dir, 'conversation'), registered: () => true }
      expect(classifyDirectory(dir, noSource, new Map())).toEqual({ kind: 'ordinary' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
