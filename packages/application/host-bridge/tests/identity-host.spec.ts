// Directory-derived identity: classification, the capability fence and the
// listing marks rebuilt from the Workspace registry. There is no registration
// API; tests seed the in-memory marks directly.
import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sourceCheckoutRoot } from '../src/index.ts'
import { demoApp, host, seedConversation, seedDevelopment } from './harness.ts'

describe('directory-scoped capability', () => {
  it('classifies a listed Session by its live directory', async () => {
    const root = sourceCheckoutRoot(import.meta.url)!
    const notes = join(root, 'apps', 'notes')
    const conversation = mkdtempSync(join(tmpdir(), 'identity-host-conversation-'))
    const outside = mkdtempSync(join(tmpdir(), 'identity-host-outside-'))
    const sessions = new Map([['s-conv', conversation], ['s-dev', notes], ['s-out', outside]])
    try {
      const { bridge } = await host([demoApp('notes')], {}, { identity: { sessions } })
      await bridge.setConversationWorkspace(conversation)
      const bridgeAny = bridge as unknown as {
        classifyIfKnown: (id: string) => unknown
        developmentAppOf: (id: string) => string | undefined
      }
      expect(bridgeAny.classifyIfKnown('s-conv')).toEqual({ kind: 'conversation' })
      expect(bridgeAny.classifyIfKnown('s-dev')).toEqual({ kind: 'development', appId: 'notes' })
      expect(bridgeAny.classifyIfKnown('s-out')).toEqual({ kind: 'ordinary' })
      expect(bridgeAny.developmentAppOf('s-dev')).toBe('notes')
      expect(bridgeAny.developmentAppOf('s-conv')).toBeUndefined()
    } finally {
      rmSync(conversation, { recursive: true, force: true })
      rmSync(outside, { recursive: true, force: true })
    }
  })

  it('denies an application tool once the Session leaves its directory, and allows it again on return', async () => {
    const root = sourceCheckoutRoot(import.meta.url)!
    const notes = join(root, 'apps', 'notes')
    const outside = mkdtempSync(join(tmpdir(), 'identity-host-move-'))
    const sessions = new Map([['s-dev', notes]])
    try {
      const { bridge } = await host([demoApp('notes')], {}, { identity: { sessions } })
      seedDevelopment(bridge, 's-dev', 'notes')
      const guard = (bridge as unknown as {
        denyOutOfDirectory: (execution: { name: string; agent?: { session: { id: string } } }) => unknown
      }).denyOutOfDirectory
      const execution = () => ({ name: 'applications', agent: { session: { id: 's-dev' } } })
      expect(guard.call(bridge, execution())).toBeUndefined()
      sessions.set('s-dev', outside)
      expect(guard.call(bridge, execution())).toMatchObject({ info: { code: 'applications/out-of-scope' } })
      expect(guard.call(bridge, { name: 'bash', agent: { session: { id: 's-dev' } } })).toBeUndefined()
      expect(guard.call(bridge, { name: 'applications' })).toBeUndefined()
      sessions.set('s-dev', notes)
      expect(guard.call(bridge, execution())).toBeUndefined()
    } finally { rmSync(outside, { recursive: true, force: true }) }
  })

  it('rebuilds the listing marks from the Workspace registry', async () => {
    const root = sourceCheckoutRoot(import.meta.url)!
    const notes = join(root, 'apps', 'notes')
    const conversation = mkdtempSync(join(tmpdir(), 'identity-host-marks-'))
    try {
      const { bridge, ctx } = await host([demoApp('notes')], {}, {
        identity: {
          workspaces: [
            { path: conversation, sessionIds: ['s-conv'] },
            { path: notes, sessionIds: ['s-dev'] },
          ],
        },
      })
      await bridge.setConversationWorkspace(conversation)
      ctx.provide('appTools', { mark: () => {}, markDevelopment: () => {} } as never)
      await (bridge as unknown as { rebuildFromWorkspaces: () => Promise<void> }).rebuildFromWorkspaces()
      expect((await bridge.appAreaSessions()).conversations).toContain('s-conv')
      expect((await bridge.appAreaSessions()).development).toEqual([{ sessionId: 's-dev', appId: 'notes' }])
    } finally { rmSync(conversation, { recursive: true, force: true }) }
  })

  it('handles the guard fallbacks for unmarked and listed Sessions', async () => {
    const root = sourceCheckoutRoot(import.meta.url)!
    const notes = join(root, 'apps', 'notes')
    const conversation = mkdtempSync(join(tmpdir(), 'identity-host-clear-marks-'))
    const sessions = new Map([['s-conv', conversation], ['s-dev', notes], ['s-empty', '']])
    try {
      const { bridge } = await host([demoApp('notes')], {}, { identity: { sessions } })
      await bridge.setConversationWorkspace(conversation)
      seedConversation(bridge, 's-conv')
      const guard = (bridge as unknown as {
        denyOutOfDirectory: (execution: { name: string; agent?: { session: { id: string } } }) => unknown
        classifyIfKnown: (id: string) => unknown
      }).denyOutOfDirectory
      // Unmarked, conversation and no-identity marks each fall through.
      expect(guard.call(bridge, { name: 'applications', agent: { session: { id: 's-none' } } })).toBeUndefined()
      seedConversation(bridge, 's-conv')
      expect(guard.call(bridge, { name: 'applications', agent: { session: { id: 's-conv' } } })).toBeUndefined()
      seedDevelopment(bridge, 's-ghost', 'notes')
      seedDevelopment(bridge, 's-other', 'notes')
      await bridge.shareDraft('s-none', 'draft')
      expect(guard.call(bridge, { name: 'applications', agent: { session: { id: 's-ghost' } } })).toBeUndefined()
      expect(guard.call(bridge, { name: 'applications', agent: { session: { id: 's-none' } } })).toBeUndefined()
      sessions.set('s-nocwd', undefined as unknown as string)
      sessions.set('s-emptycwd', '')
      expect((bridge as unknown as { classifyIfKnown: (id: string) => unknown }).classifyIfKnown('s-nocwd')).toBeUndefined()
      expect((bridge as unknown as { classifyIfKnown: (id: string) => unknown }).classifyIfKnown('s-emptycwd')).toBeUndefined()
      seedDevelopment(bridge, 's-orphan', 'missing')
      expect((bridge as unknown as { developmentPrompt: (id: string) => string }).developmentPrompt('s-orphan')).toContain('version unknown')
      expect((bridge as unknown as { classifyIfKnown: (id: string) => unknown }).classifyIfKnown('s-empty')).toBeUndefined()
    } finally { rmSync(conversation, { recursive: true, force: true }) }
  })

  it('registers the guard with the tool registry', async () => {
    let wired: unknown
    const { bridge } = await host([demoApp('notes')], {}, { identity: { guard: (guard) => { wired = guard; return () => {} } } })
    expect(typeof wired).toBe('function')
    expect(await bridge.applicationSettings()).toBeDefined()
  })
})
