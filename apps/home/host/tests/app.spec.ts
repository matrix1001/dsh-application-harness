import { describe, expect, it } from 'vitest'
import { AppError, ApplicationRuntime } from '@matrix1001/dsh-application-harness-runtime'
import type { AppDeclaration, CallOutcome, CapabilityGrant, GrantStorePort, OperationContext } from '@matrix1001/dsh-application-harness-runtime'
import type { ModelPort } from '@matrix1001/dsh-application-harness-host-bridge'
import {
  cardFailure, cardFailureKindOf, clearDocument, deriveChanges, deriveWeekly, emptyDocument, HOME_SCHEMA_VERSION,
  HomeApp, homeDeclaration, isHomeDocument, localDate, MAX_CARD_FAILURE_CODE, MAX_CARD_FAILURE_MESSAGE,
  migrateDocument, parseBriefing, PREVIEW_LIMIT,
} from '../src/index.ts'
import { HomeRepository } from '../src/index.ts'
import type { HomeStorePort, Overview } from '../src/index.ts'

const at = '2026-01-01T00:00:00.000Z'
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const NOW = Date.parse('2026-01-15T12:00:00Z')
const TODAY = localDate(NOW)
const YESTERDAY = localDate(NOW - DAY)

/** One in-memory document namespace; the repository only needs get/put. */
function memoryStore(): HomeStorePort {
  const docs = new Map<string, { value: unknown; revision: number }>()
  const row = <T>(scope: string): { value: T; revision: number; schemaVersion: number; updatedAt: number } | undefined => {
    const stored = docs.get(scope)
    return stored === undefined ? undefined : { value: stored.value as T, revision: stored.revision, schemaVersion: HOME_SCHEMA_VERSION, updatedAt: 0 }
  }
  return {
    documents: {
      get: async <T>(scope: string) => row<T>(scope),
      put: async <T>(scope: string, value: T) => {
        const revision = (docs.get(scope)?.revision ?? 0) + 1
        docs.set(scope, { value, revision })
        return { value, revision, schemaVersion: HOME_SCHEMA_VERSION, updatedAt: 0 }
      },
    },
  }
}

/** A grant store holding one table. */
function grantStore(grants: CapabilityGrant[]): GrantStorePort {
  const state = { grants: [...grants] }
  return { list: async () => [...state.grants], save: async (next) => { state.grants = [...next] } }
}

/** A store seeded with one already-stored document (revision 3). */
function seededStore(value: unknown): HomeStorePort {
  return {
    documents: {
      get: async <T>() => ({ value: value as T, revision: 3, schemaVersion: 1, updatedAt: 0 }),
      put: async <T>(_scope: string, next: T) => ({ value: next, revision: 4, schemaVersion: HOME_SCHEMA_VERSION, updatedAt: 0 }),
    },
  }
}

/** The inbox peer: a grouped read plus the event home subscribes to. */
function inboxPeer(groups = defaultGroups()): AppDeclaration {
  return {
    id: 'inbox', name: 'Inbox', description: 'publisher', version: '1.0.0',
    events: { 'entry.created': { description: 'new entries were written', subscription: 'open' } },
    ops: {
      listGroups: {
        description: 'grouped entries', params: {}, result: { type: 'json' }, effect: 'read',
        exposure: { peers: 'open' },
        execute: () => ({
          groups,
          total: groups.reduce((sum, group) => sum + (group['entries'] as unknown[]).length, 0),
          filteredUnread: 3,
          totalGroups: groups.length,
          counts: { unseen: 2, unread: 3, needRead: 2, saved: 1, all: 2 },
        }) as never,
      },
    },
  }
}

function defaultGroups(): Array<Record<string, unknown>> {
  return [
    { sourceId: 's1', name: 'Source A', removed: false, enabled: true, total: 1, unread: 1, latestAt: NOW - 1000, hasMore: false, entries: [{ id: 'e1', title: 'Entry one', summary: 'Summary one', fetchedAt: NOW - 1000, publishedAt: NOW - 2000, needRead: true }] },
    { sourceId: 's2', name: 'Source B', removed: false, enabled: true, total: 1, unread: 1, latestAt: NOW - 2000, hasMore: false, entries: [{ id: 'e2', title: 'Entry two', summary: 'Summary two', fetchedAt: NOW - 2000, needRead: false }] },
  ]
}

/** The todo peer: a mutable list so cache invalidation can be exercised. */
function todoPeer(tasks = defaultTasks()): { peer: AppDeclaration; tasks: Array<Record<string, unknown>> } {
  const state = tasks
  return {
    tasks: state,
    peer: {
      id: 'todo', name: 'Todo', description: 'peer', version: '1.0.0',
      ops: {
        listTasks: {
          description: 'list tasks', params: {}, result: { type: 'json' }, effect: 'read',
          exposure: { peers: 'open' },
          execute: () => state as never,
        },
      },
    },
  }
}

function defaultTasks(): Array<Record<string, unknown>> {
  return [
    { id: 't1', title: 'Due today', dueDate: TODAY, priority: 1, completedAt: null, createdAt: NOW - 10 * DAY, updatedAt: NOW - HOUR },
    { id: 't2', title: 'Overdue', dueDate: YESTERDAY, priority: 2, completedAt: null, createdAt: NOW - 9 * DAY, updatedAt: NOW - 2 * HOUR },
    { id: 't3', title: 'Someday', dueDate: null, priority: 3, completedAt: null, createdAt: NOW - 8 * DAY, updatedAt: NOW - 6 * DAY },
    { id: 't4', title: 'Done today', dueDate: null, priority: 2, completedAt: NOW - 3 * HOUR, createdAt: NOW - 7 * DAY, updatedAt: NOW - 3 * HOUR },
    { id: 't5', title: 'Old done', dueDate: null, priority: 2, completedAt: NOW - 8 * DAY, createdAt: NOW - 20 * DAY, updatedAt: NOW - 8 * DAY },
  ]
}

/** The notes peer: pinned order and two summaries. */
function notesPeer(notes = defaultNotes()): AppDeclaration {
  return {
    id: 'notes', name: 'Notes', description: 'peer', version: '1.0.0',
    ops: {
      list: {
        description: 'list notes', params: {}, result: { type: 'json' }, effect: 'read',
        exposure: { peers: 'open' },
        execute: () => notes as never,
      },
    },
  }
}

function defaultNotes(): Array<Record<string, unknown>> {
  return [
    { id: 'n1', title: 'Note one', tags: ['ai'], pinned: true, createdAt: NOW - 2 * DAY, updatedAt: NOW - HOUR },
    { id: 'n2', title: 'Note two', tags: [], pinned: false, createdAt: NOW - 10 * DAY, updatedAt: NOW - 2 * DAY },
  ]
}

/** One peer operation that refuses with the given error. */
function refusingOp(error: unknown): AppDeclaration['ops'][string] {
  return {
    description: 'refuse', params: {}, result: { type: 'json' }, effect: 'read',
    exposure: { peers: 'open' },
    execute: () => { throw error },
  }
}

interface FakeModel {
  port: ModelPort
  calls: Array<{ prompt: string; system?: string }>
}

/** A model double that records prompts and validates through the real parser. */
function fakeModel(answer: string | ((prompt: string) => string), options: { model?: boolean; usage?: boolean } = {}): FakeModel {
  const calls: Array<{ prompt: string; system?: string }> = []
  const port = {
    ask: async (request: { prompt: string; system?: string; parse?: (text: string) => unknown }) => {
      calls.push({ prompt: request.prompt, ...(request.system === undefined ? {} : { system: request.system }) })
      const text = typeof answer === 'function' ? answer(request.prompt) : answer
      const structured = request.parse?.(text)
      return {
        text,
        ...(structured === undefined ? {} : { structured }),
        ...(options.model === false ? {} : { model: { provider: 'test', model: 'stub' } }),
        ...(options.usage === true ? { usage: { inputTokens: 12, outputTokens: 34 } } : {}),
      }
    },
  } as unknown as ModelPort
  return { port, calls }
}

/** One mounted home application over a memory store. */
async function mountHome(
  peers: readonly AppDeclaration[],
  grants: CapabilityGrant[] = [],
  options: { model?: ModelPort } = {},
): Promise<{
  runtime: ApplicationRuntime
  repository: HomeRepository
}> {
  const runtime = new ApplicationRuntime({ grants: grantStore(grants), now: () => new Date(NOW) })
  for (const peer of peers) await runtime.register(peer)
  const repository = new HomeRepository(memoryStore())
  const app = new HomeApp({ repository, now: () => NOW, ...(options.model === undefined ? {} : { model: options.model }) })
  await runtime.register(homeDeclaration(app))
  return { runtime, repository }
}

/** Let the asynchronous listener finish its work. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => { setTimeout(resolve, 20) })
}

/**
 * Assert the call succeeded and narrow to its success variant.
 * @param outcome - one runtime call result.
 * @returns the successful outcome, with `result` readable without a cast.
 */
function succeeded(outcome: CallOutcome): Extract<CallOutcome, { status: 'success' }> {
  expect(outcome).toMatchObject({ status: 'success' })
  if (outcome.status !== 'success') throw new Error(`expected a successful call, got ${outcome.status}`)
  return outcome
}

const eventGrant: CapabilityGrant = {
  caller: { kind: 'app', appId: 'home' },
  capabilities: ['event:inbox#entry.created'],
  grantedAt: at,
}

describe('home overview', () => {
  it('reads cards, the derived changes and the week summary together', async () => {
    const { runtime } = await mountHome([inboxPeer(), todoPeer().peer, notesPeer()])
    const outcome = await runtime.call({ kind: 'human' }, 'home', 'overview', {})
    const overview = succeeded(outcome).result as unknown as Overview
    expect(overview.inbox).toMatchObject({ available: true, unseen: 2, unread: 3, needRead: 2, saved: 1 })
    expect(overview.inbox.recent?.map(entry => entry.title)).toEqual(['Entry one', 'Entry two'])
    expect(overview.inbox.recent?.[0]?.source).toBe('Source A')
    expect(overview.inbox.recent?.[0]?.needRead).toBe(true)
    expect(overview.todo).toMatchObject({ available: true, open: 3, today: 1, overdue: 1 })
    expect(overview.todo.recent?.map(task => task.title)).toEqual(['Overdue', 'Due today', 'Someday'])
    expect(overview.notes).toMatchObject({ available: true, total: 2 })
    expect(overview.notes.recent?.map(note => note.title)).toEqual(['Note one', 'Note two'])
    expect(overview.weekly).toEqual({ completedTasks: 1, createdNotes: 1 })
    expect(overview.changes.clearedAt).toBe(0)
    expect(overview.changes.items.map(item => `${item.appId}:${item.id}:${item.kind}`)).toEqual([
      'inbox:e1:created',
      'inbox:e2:created',
      'notes:n1:updated',
      'todo:t1:updated',
      'todo:t2:updated',
      'todo:t4:completed',
      'notes:n2:updated',
      'todo:t3:updated',
    ])
  })

  it('does not tag a read entry as need-read in the inbox preview', async () => {
    const groups = [{
      sourceId: 's1', name: 'Source A', removed: false, enabled: true, total: 1, unread: 0, needRead: 0, latestAt: NOW - 1000, hasMore: false,
      entries: [{ id: 'read', title: 'Read entry', fetchedAt: NOW - 1000, needRead: true, readAt: NOW - 500 }],
    }]
    const { runtime } = await mountHome([inboxPeer(groups), todoPeer([]).peer, notesPeer([])])
    const overview = succeeded(await runtime.call({ kind: 'human' }, 'home', 'overview', {})).result as unknown as Overview
    expect(overview.inbox.recent?.[0]).toMatchObject({ id: 'read', needRead: false })
  })

  it('groups a busy pull and keeps one source from taking the preview', async () => {
    const busy = Array.from({ length: 8 }, (_, index) => ({
      id: `b${index}`,
      title: `Busy ${index}`,
      fetchedAt: NOW - 1000,
      publishedAt: NOW - 1000 - index,
    }))
    const groups = [
      { sourceId: 'busy', name: 'Busy feed', removed: false, enabled: true, total: 50, unread: 8, needRead: 0, latestAt: NOW - 1000, hasMore: true, entries: busy },
      { sourceId: 'quiet', name: 'Quiet feed', removed: false, enabled: true, total: 1, unread: 1, needRead: 0, latestAt: NOW - 2 * HOUR, hasMore: false, entries: [{ id: 'q1', title: 'Quiet one', fetchedAt: NOW - 2 * HOUR }] },
    ]
    const { runtime } = await mountHome([inboxPeer(groups), todoPeer([]).peer, notesPeer([])])
    const overview = succeeded(await runtime.call({ kind: 'human' }, 'home', 'overview', {})).result as unknown as Overview
    expect(overview.inbox.recent?.map(entry => entry.title)).toEqual(['Busy 0', 'Busy 1', 'Quiet one'])
    const inboxChanges = overview.changes.items.filter(item => item.appId === 'inbox')
    expect(inboxChanges).toHaveLength(2)
    expect(inboxChanges[0]).toMatchObject({ id: 'b0', source: 'Busy feed', count: 8, sourceTotal: 50, more: true })
    expect(inboxChanges[1]).toMatchObject({ id: 'q1', source: 'Quiet feed' })
  })

  it('caps one source at two change rows', async () => {
    const busy = Array.from({ length: 4 }, (_, index) => ({
      id: `b${index}`,
      title: `Busy ${index}`,
      fetchedAt: NOW - (index + 1) * HOUR,
    }))
    const groups = [{ sourceId: 'busy', name: 'Busy feed', removed: false, enabled: true, total: 4, unread: 4, needRead: 0, latestAt: NOW - HOUR, hasMore: false, entries: busy }]
    const { runtime } = await mountHome([inboxPeer(groups), todoPeer([]).peer, notesPeer([])])
    const overview = succeeded(await runtime.call({ kind: 'human' }, 'home', 'overview', {})).result as unknown as Overview
    const inboxChanges = overview.changes.items.filter(item => item.appId === 'inbox')
    expect(inboxChanges).toHaveLength(2)
    expect(inboxChanges.map(item => item.id)).toEqual(['b0', 'b1'])
  })

  it('labels an entry whose arrival moved after its creation as updated', async () => {
    const groups = [{
      sourceId: 's1', name: 'Source A', removed: false, enabled: true, total: 1, unread: 1, needRead: 0,
      latestAt: NOW - 1000, hasMore: false,
      entries: [{ id: 'e1', title: 'Edited', createdAt: NOW - 10_000, fetchedAt: NOW - 1000 }],
    }]
    const { runtime } = await mountHome([inboxPeer(groups), todoPeer([]).peer, notesPeer([])])
    const overview = succeeded(await runtime.call({ kind: 'human' }, 'home', 'overview', {})).result as unknown as Overview
    expect(overview.changes.items.find(item => item.appId === 'inbox')).toMatchObject({ id: 'e1', kind: 'updated' })
  })

  it('treats manual links as one source for the feed quota', async () => {
    const manual = Array.from({ length: 5 }, (_, index) => ({
      id: `m${String(index)}`,
      title: `Manual ${String(index)}`,
      fetchedAt: NOW - (index + 1) * 1000,
    }))
    const groups = [{ removed: false, enabled: true, total: 5, unread: 5, needRead: 0, latestAt: NOW - 1000, hasMore: false, entries: manual }]
    const { runtime } = await mountHome([inboxPeer(groups), todoPeer([]).peer, notesPeer([])])
    const overview = succeeded(await runtime.call({ kind: 'human' }, 'home', 'overview', {})).result as unknown as Overview
    expect(overview.changes.items.filter(item => item.appId === 'inbox')).toHaveLength(2)
  })

  it('caps the inbox contribution at five change rows', async () => {
    const groups = Array.from({ length: 6 }, (_, index) => ({
      sourceId: `s${String(index)}`,
      name: `Source ${String(index)}`,
      removed: false,
      enabled: true,
      total: 1,
      unread: 1,
      needRead: 0,
      latestAt: NOW - index * 1000,
      hasMore: false,
      entries: [{ id: `e${String(index)}`, title: `Entry ${String(index)}`, fetchedAt: NOW - index * 1000 }],
    }))
    const { runtime } = await mountHome([inboxPeer(groups), todoPeer([]).peer, notesPeer([])])
    const overview = succeeded(await runtime.call({ kind: 'human' }, 'home', 'overview', {})).result as unknown as Overview
    expect(overview.changes.items.filter(item => item.appId === 'inbox')).toHaveLength(5)
  })

  it('honours the seen cursors and the seven-day window', async () => {
    const { runtime, repository } = await mountHome([inboxPeer(), todoPeer().peer, notesPeer()])
    await repository.mutate((document) => ({
      document: { ...document, seenAt: { inbox: NOW - 1500, todo: NOW - 4 * HOUR, notes: NOW - 4 * HOUR }, clearedAt: NOW - 5 * HOUR },
      result: undefined,
    }))
    const outcome = await runtime.call({ kind: 'human' }, 'home', 'overview', {})
    const overview = succeeded(outcome).result as unknown as Overview
    expect(overview.changes.items.map(item => `${item.appId}:${item.id}`)).toEqual(['inbox:e1', 'notes:n1', 'todo:t1', 'todo:t2', 'todo:t4'])
  })

  it('degrades one card instead of failing the whole read', async () => {
    const { runtime } = await mountHome([notesPeer()])
    const outcome = await runtime.call({ kind: 'human' }, 'home', 'overview', {})
    const overview = succeeded(outcome).result as unknown as Overview
    expect(overview.inbox).toMatchObject({ available: false, failure: { kind: 'other', code: 'platform.unknown-app' } })
    expect(overview.todo).toMatchObject({ available: false, failure: { kind: 'other' } })
    expect(overview.notes).toMatchObject({ available: true, total: 2 })
  })

  it('keeps a bounded reason on every refused card and distinguishes the kinds', async () => {
    const stack = `${'x'.repeat(240)}\n    at /srv/internal/home.ts:42:7`
    const inbox: AppDeclaration = {
      id: 'inbox', name: 'Inbox', description: 'peer', version: '1.0.0',
      events: { 'entry.created': { description: 'new entries were written', subscription: 'open' } },
      ops: { listGroups: refusingOp(new AppError('capability-not-approved', 'the user has not approved the storage capability for this application')) },
    }
    const todo: AppDeclaration = {
      id: 'todo', name: 'Todo', description: 'peer', version: '1.0.0',
      ops: { listTasks: refusingOp(new AppError('capability-undeclared', 'this application never declared the storage capability')) },
    }
    const notes: AppDeclaration = {
      id: 'notes', name: 'Notes', description: 'peer', version: '1.0.0',
      ops: { list: refusingOp(new AppError('boom', stack)) },
    }
    const { runtime } = await mountHome([inbox, todo, notes])
    const outcome = await runtime.call({ kind: 'human' }, 'home', 'overview', {})
    const overview = succeeded(outcome).result as unknown as Overview
    expect(overview.inbox).toMatchObject({
      available: false,
      failure: { kind: 'not-approved', code: 'app.capability-not-approved', message: 'the user has not approved the storage capability for this application' },
    })
    expect(overview.todo).toMatchObject({
      available: false,
      failure: { kind: 'undeclared', code: 'app.capability-undeclared' },
    })
    expect(overview.notes).toMatchObject({ available: false, failure: { kind: 'other', code: 'app.boom' } })
    const message = overview.notes.failure?.message ?? ''
    expect(message).toHaveLength(MAX_CARD_FAILURE_MESSAGE)
    expect(message).not.toContain('\n')
    expect(message).not.toContain('internal/home.ts')
  })

  it('treats an unanswerable peer outcome as a broken carrier', async () => {
    const app = new HomeApp({ repository: new HomeRepository(memoryStore()), now: () => NOW })
    const ctx = {
      call: async () => ({ callId: 'call-1', status: 'unknown' }),
    } as unknown as OperationContext
    const overview = await app.overview(ctx)
    expect(overview.inbox).toEqual({ available: false, failure: { kind: 'transport' } })
    expect(overview.notes).toEqual({ available: false, failure: { kind: 'transport' } })
  })

  it('reports a rejected peer call as a broken carrier, not its error text', async () => {
    const app = new HomeApp({ repository: new HomeRepository(memoryStore()), now: () => NOW })
    const ctx = {
      call: async () => { throw new Error('socket closed\n    at /secret/path') },
    } as unknown as OperationContext
    const overview = await app.overview(ctx)
    expect(overview.inbox).toEqual({ available: false, failure: { kind: 'transport' } })
    expect(overview.todo).toEqual({ available: false, failure: { kind: 'transport' } })
    expect(overview.notes).toEqual({ available: false, failure: { kind: 'transport' } })
  })

  it('handles minimal peer rows without optional fields', async () => {
    const inbox: AppDeclaration = {
      id: 'inbox', name: 'Inbox', description: 'peer', version: '1.0.0',
      events: { 'entry.created': { description: 'new', subscription: 'open' } },
      ops: {
        listGroups: {
          description: 'minimal groups', params: {}, result: { type: 'json' }, effect: 'read',
          exposure: { peers: 'open' },
          execute: () => ({
            groups: [
              { sourceId: 's1', removed: false, entries: [{ id: 'e1', title: 'Only title' }] },
              { sourceId: 's2', removed: true, entries: [] },
            ],
            counts: {},
          }) as never,
        },
      },
    }
    const todo: AppDeclaration = {
      id: 'todo', name: 'Todo', description: 'peer', version: '1.0.0',
      ops: {
        listTasks: {
          description: 'minimal tasks', params: {}, result: { type: 'json' }, effect: 'read',
          exposure: { peers: 'open' },
          execute: () => [{ id: 't1', title: 'Only task', completedAt: null }] as never,
        },
      },
    }
    const notes: AppDeclaration = {
      id: 'notes', name: 'Notes', description: 'peer', version: '1.0.0',
      ops: {
        list: {
          description: 'minimal notes', params: {}, result: { type: 'json' }, effect: 'read',
          exposure: { peers: 'open' },
          execute: () => [{ id: 'n1', title: 'Only note' }] as never,
        },
      },
    }
    const model = fakeModel(JSON.stringify({ focus: [], reading: [], attention: [], note: '' }), { model: false, usage: true })
    const { runtime } = await mountHome([inbox, todo, notes], [], { model: model.port })
    const overview = succeeded(await runtime.call({ kind: 'human' }, 'home', 'overview', {})).result as unknown as Overview
    expect(overview.inbox).toMatchObject({ available: true, recent: [{ id: 'e1', title: 'Only title' }] })
    expect(overview.inbox.recent?.[0]?.source).toBeUndefined()
    expect(overview.inbox.recent?.[0]?.at).toBeUndefined()
    expect(overview.todo).toMatchObject({ available: true, open: 1, today: 0, overdue: 0 })
    expect(overview.todo.recent?.[0]?.priority).toBeUndefined()
    expect(overview.todo.recent?.[0]?.dueDate).toBeUndefined()
    expect(overview.notes).toMatchObject({ available: true, total: 1 })
    expect(overview.notes.recent?.[0]?.pinned).toBeUndefined()
    expect(overview.changes.items).toEqual([])
    expect(overview.weekly).toEqual({ completedTasks: 0, createdNotes: 0 })
    const briefing = succeeded(await runtime.call({ kind: 'human' }, 'home', 'briefing', { language: 'en' })).result as unknown as {
      language: string
      usage?: unknown
      model?: unknown
    }
    expect(briefing.language).toBe('en')
    expect(briefing.usage).toEqual({ inputTokens: 12, outputTokens: 34 })
    expect(briefing.model).toBeUndefined()
    expect(model.calls[0]?.prompt).toContain('Only title')
  })
})

describe('home clear', () => {
  it('moves the seen cursor without touching any other application', async () => {
    const { runtime, repository } = await mountHome([inboxPeer(), todoPeer().peer, notesPeer()])
    const before = await runtime.call({ kind: 'human' }, 'home', 'overview', {})
    expect((succeeded(before).result as unknown as Overview).changes.items.length).toBeGreaterThan(0)
    const cleared = await runtime.call({ kind: 'human' }, 'home', 'clearChanges', {})
    expect(succeeded(cleared).result).toEqual({ clearedAt: NOW })
    const after = await runtime.call({ kind: 'human' }, 'home', 'overview', {})
    const overview = succeeded(after).result as unknown as Overview
    expect(overview.changes.items).toEqual([])
    expect(overview.changes.clearedAt).toBe(NOW)
    expect(overview.weekly).toEqual({ completedTasks: 1, createdNotes: 1 })
    expect(repository.read(document => document.seenAt)).toEqual({ inbox: NOW, todo: NOW, notes: NOW })
  })
})

describe('home briefing', () => {
  const answer = JSON.stringify({
    focus: [
      { title: 'Do overdue', reason: 'It is overdue', appId: 'todo', recordId: 't2' },
      { title: 'Read entry', reason: 'New entry', appId: 'inbox', recordId: 'e1' },
    ],
    reading: [],
    attention: [{ title: 'Overdue task', reason: 'One task is overdue' }],
    note: 'Start with the overdue task.',
  })

  it('returns a validated briefing, caches it and regenerates on demand', async () => {
    const model = fakeModel(answer)
    const { runtime } = await mountHome([inboxPeer(), todoPeer().peer, notesPeer()], [], { model: model.port })
    const first = await runtime.call({ kind: 'human' }, 'home', 'briefing', { language: 'zh' })
    const briefing = succeeded(first).result as unknown as { focus: Array<{ recordId: string }>; note: string; cached?: boolean; model?: unknown }
    expect(briefing.focus.map(item => item.recordId)).toEqual(['t2', 'e1'])
    expect(briefing.note).toBe('Start with the overdue task.')
    expect(briefing.cached).toBeUndefined()
    expect(model.calls).toHaveLength(1)
    expect(model.calls[0]?.prompt).toContain('Entry one')
    expect(model.calls[0]?.prompt).toContain('Overdue')
    expect(model.calls[0]?.prompt).not.toContain('Note body')
    expect(model.calls[0]?.prompt.indexOf('</data>')).toBeLessThan(model.calls[0]?.prompt.indexOf('Return exactly one JSON object') ?? -1)
    expect(model.calls[0]?.prompt).toContain('start with "{"')

    const cached = await runtime.call({ kind: 'human' }, 'home', 'briefing', { language: 'zh' })
    expect((succeeded(cached).result as unknown as { cached?: boolean }).cached).toBe(true)
    expect(model.calls).toHaveLength(1)

    await runtime.call({ kind: 'human' }, 'home', 'briefing', { language: 'zh', refresh: true })
    expect(model.calls).toHaveLength(2)
  })

  it('keeps the briefing material source-diverse', async () => {
    const busy = Array.from({ length: 8 }, (_, index) => ({
      id: `b${index}`,
      title: `Busy ${index}`,
      fetchedAt: NOW - 1000,
      publishedAt: NOW - 1000 - index,
    }))
    const groups = [
      { sourceId: 'busy', name: 'Busy feed', removed: false, enabled: true, total: 8, unread: 8, needRead: 0, latestAt: NOW - 1000, hasMore: true, entries: busy },
      { sourceId: 'quiet', name: 'Quiet feed', removed: false, enabled: true, total: 1, unread: 1, needRead: 0, latestAt: NOW - 2 * HOUR, hasMore: false, entries: [{ id: 'q1', title: 'Quiet one', fetchedAt: NOW - 2 * HOUR }] },
    ]
    const model = fakeModel(JSON.stringify({ focus: [], reading: [], attention: [], note: '' }))
    const { runtime } = await mountHome([inboxPeer(groups), todoPeer([]).peer, notesPeer([])], [], { model: model.port })
    succeeded(await runtime.call({ kind: 'human' }, 'home', 'briefing', { language: 'zh' }))
    expect(model.calls[0]?.prompt).toContain('Busy 0')
    expect(model.calls[0]?.prompt).toContain('Quiet one')
  })

  it('invalidates the cache when the underlying data changes', async () => {
    const todo = todoPeer()
    const model = fakeModel(answer)
    const { runtime } = await mountHome([inboxPeer(), todo.peer, notesPeer()], [], { model: model.port })
    await runtime.call({ kind: 'human' }, 'home', 'briefing', { language: 'zh' })
    expect(model.calls).toHaveLength(1)
    todo.tasks.push({ id: 't6', title: 'A new urgent task', dueDate: TODAY, priority: 1, completedAt: null, createdAt: NOW - HOUR, updatedAt: NOW - HOUR })
    await runtime.call({ kind: 'human' }, 'home', 'briefing', { language: 'zh' })
    expect(model.calls).toHaveLength(2)
    expect(model.calls[1]?.prompt).toContain('A new urgent task')
  })

  it('hydrates a fresh cached briefing through overview without a new model call', async () => {
    const todo = todoPeer()
    const model = fakeModel(answer)
    const { runtime } = await mountHome([inboxPeer(), todo.peer, notesPeer()], [], { model: model.port })
    await runtime.call({ kind: 'human' }, 'home', 'briefing', { language: 'zh' })
    const overview = succeeded(await runtime.call({ kind: 'human' }, 'home', 'overview', {})).result as unknown as Overview
    expect(overview.briefing).toMatchObject({ cached: true, note: 'Start with the overdue task.' })
    expect(overview.briefing?.focus.map(item => item.recordId)).toEqual(['t2', 'e1'])
    expect(model.calls).toHaveLength(1)
    todo.tasks.push({ id: 't6', title: 'Changed data', dueDate: TODAY, priority: 1, completedAt: null, createdAt: NOW - HOUR, updatedAt: NOW - HOUR })
    const changed = succeeded(await runtime.call({ kind: 'human' }, 'home', 'overview', {})).result as unknown as Overview
    expect(changed.briefing).toMatchObject({ cached: true, stale: true, note: 'Start with the overdue task.' })
    expect(model.calls).toHaveLength(1)
  })

  it('drops fabricated record ids instead of trusting the model', async () => {
    const model = fakeModel(JSON.stringify({
      focus: [{ title: 'Fake', reason: 'Fake', appId: 'todo', recordId: 't_missing' }],
      reading: [{ title: 'Read entry', reason: 'New', appId: 'inbox', recordId: 'e1' }],
      attention: [],
      note: '',
    }))
    const { runtime } = await mountHome([inboxPeer(), todoPeer().peer, notesPeer()], [], { model: model.port })
    const outcome = await runtime.call({ kind: 'human' }, 'home', 'briefing', { language: 'zh' })
    const briefing = succeeded(outcome).result as unknown as { focus: unknown[]; reading: Array<{ recordId: string }> }
    expect(briefing.focus).toEqual([])
    expect(briefing.reading.map(item => item.recordId)).toEqual(['e1'])
  })

  it('fails loudly when no model port is available', async () => {
    const noModel = await mountHome([inboxPeer(), todoPeer().peer, notesPeer()])
    const missing = await noModel.runtime.call({ kind: 'human' }, 'home', 'briefing', { language: 'zh' })
    expect(missing).toMatchObject({ status: 'failed', error: { code: 'app.model-unavailable' } })
  })

  it('keeps a prose answer as a text briefing instead of failing', async () => {
    const model = fakeModel('The top task is overdue. Read the new entry next.')
    const { runtime } = await mountHome([inboxPeer(), todoPeer().peer, notesPeer()], [], { model: model.port })
    const briefing = succeeded(await runtime.call({ kind: 'human' }, 'home', 'briefing', { language: 'zh' })).result as unknown as { format?: string; note: string }
    expect(briefing.format).toBe('text')
    expect(briefing.note).toContain('top task is overdue')
  })

  it('fails when the model returns no usable text or malformed JSON', async () => {
    const empty = {
      ask: async () => ({ text: '   ' }),
    } as unknown as ModelPort
    const emptyOutcome = await (await mountHome([inboxPeer(), todoPeer().peer, notesPeer()], [], { model: empty })).runtime
      .call({ kind: 'human' }, 'home', 'briefing', { language: 'zh' })
    expect(emptyOutcome).toMatchObject({ status: 'failed', error: { code: 'app.model-invalid-output' } })

    const truncated = fakeModel('{"focus": [')
    const truncatedOutcome = await (await mountHome([inboxPeer(), todoPeer().peer, notesPeer()], [], { model: truncated.port })).runtime
      .call({ kind: 'human' }, 'home', 'briefing', { language: 'zh' })
    expect(truncatedOutcome).toMatchObject({ status: 'failed', error: { code: 'app.model-invalid-output' } })
  })

  it('maps a model-port limit failure to the stable app code', async () => {
    const port = {
      ask: async () => { throw Object.assign(new Error('limit reached'), { code: 'platform.model-limit-exceeded' }) },
    } as unknown as ModelPort
    const { runtime } = await mountHome([inboxPeer(), todoPeer().peer, notesPeer()], [], { model: port })
    const outcome = await runtime.call({ kind: 'human' }, 'home', 'briefing', { language: 'zh' })
    expect(outcome).toMatchObject({ status: 'failed', error: { code: 'app.model-limit-exceeded' } })
  })

  it('propagates a refused capability as the stable app code', async () => {
    const port = {
      ask: async () => { throw new AppError('capability-not-approved', 'the user has not approved the model capability for this application') },
    } as unknown as ModelPort
    const { runtime } = await mountHome([inboxPeer(), todoPeer().peer, notesPeer()], [], { model: port })
    const outcome = await runtime.call({ kind: 'human' }, 'home', 'briefing', { language: 'zh' })
    expect(outcome).toMatchObject({ status: 'failed', error: { code: 'app.capability-not-approved' } })
  })
})

describe('home model parsing', () => {
  it('validates the structured shape and bounds the fields', () => {
    const allowed = new Set(['todo:t1', 'inbox:e1', 'notes:n1'])
    const parsed = parseBriefing(JSON.stringify({
      focus: Array.from({ length: 5 }, (_, index) => ({ title: `T${String(index)}`, reason: 'R', appId: 'todo', recordId: 't1' })),
      reading: [{ title: 'Read', reason: 'R', appId: 'inbox', recordId: 'e1' }, { title: 'Unknown', reason: 'R', appId: 'inbox', recordId: 'missing' }],
      attention: [{ title: 'A', reason: 'R' }],
      note: 'N',
    }), allowed)
    expect(parsed.focus).toHaveLength(3)
    expect(parsed.reading).toHaveLength(1)
    expect(parsed.note).toBe('N')
    expect(() => parseBriefing('no json', allowed)).toThrow()
  })
})

describe('home document', () => {
  it('accepts the empty document and rejects a malformed cursor', () => {
    expect(isHomeDocument(emptyDocument())).toBe(true)
    expect(isHomeDocument(null)).toBe(false)
    expect(isHomeDocument({ schemaVersion: HOME_SCHEMA_VERSION })).toBe(false)
    expect(isHomeDocument({ schemaVersion: HOME_SCHEMA_VERSION, seenAt: { inbox: 0 }, clearedAt: 0 })).toBe(false)
  })

  it('migrates the old activity document to an empty v2 cursor', () => {
    expect(migrateDocument({ schemaVersion: 1, activities: [{ id: 'a' }] })).toEqual(emptyDocument())
    expect(migrateDocument({ schemaVersion: 1 })).toBeUndefined()
    const cleared = clearDocument(emptyDocument(), NOW)
    expect(cleared).toEqual({ schemaVersion: 2, seenAt: { inbox: NOW, todo: NOW, notes: NOW }, clearedAt: NOW })
  })

  it('migrates through the repository and refuses an unsupported stored shape', async () => {
    const repository = new HomeRepository(seededStore({ schemaVersion: 1, activities: [{ id: 'a' }] }))
    await repository.load()
    expect(repository.read(document => document)).toEqual(emptyDocument())
    const corrupt = new HomeRepository(seededStore({ schemaVersion: 1 }))
    await expect(corrupt.load()).rejects.toMatchObject({ code: 'storage-corrupt' })
  })

  it('keeps the derived change rules pure and bounded', () => {
    const changes = deriveChanges({
      inbox: [{ id: 'e1', title: 'E1', fetchedAt: NOW - HOUR }],
      todo: [{ id: 't1', title: 'T1', createdAt: NOW - 2 * HOUR, updatedAt: NOW - 2 * HOUR }],
      notes: [{ id: 'n1', title: 'N1', tags: [], pinned: false, createdAt: NOW - 3 * HOUR, updatedAt: NOW - 3 * HOUR }],
    }, { inbox: 0, todo: 0, notes: 0 }, NOW, 0)
    expect(changes.items.map(item => `${item.appId}:${item.id}:${item.kind}`)).toEqual(['inbox:e1:created', 'todo:t1:created', 'notes:n1:created'])
    expect(deriveWeekly([{ id: 't', title: 'T', completedAt: NOW - HOUR }], [{ id: 'n', title: 'N', tags: [], pinned: false, createdAt: NOW - HOUR }], NOW)).toEqual({ completedTasks: 1, createdNotes: 1 })
    expect(PREVIEW_LIMIT).toBe(3)
  })

  it('aggregates one source pull and caps one source at two rows', () => {
    const pulled = deriveChanges({
      inbox: Array.from({ length: 8 }, (_, index) => ({
        id: `e${index}`,
        title: `Entry ${index}`,
        fetchedAt: NOW - HOUR,
        publishedAt: NOW - HOUR - index,
        sourceId: 'busy',
        source: 'Busy feed',
      })),
      todo: [],
      notes: [],
    }, { inbox: 0, todo: 0, notes: 0 }, NOW, 0)
    expect(pulled.items).toHaveLength(1)
    expect(pulled.items[0]).toMatchObject({ id: 'e0', source: 'Busy feed', count: 8 })

    const several = deriveChanges({
      inbox: Array.from({ length: 4 }, (_, index) => ({
        id: `e${index}`,
        title: `Entry ${index}`,
        fetchedAt: NOW - (index + 1) * HOUR,
        sourceId: 'busy',
        source: 'Busy feed',
      })),
      todo: [],
      notes: [],
    }, { inbox: 0, todo: 0, notes: 0 }, NOW, 0)
    expect(several.items.map(item => item.id)).toEqual(['e0', 'e1'])
  })

  it('keeps the newest arrival when a source has only published timestamps', () => {
    const changes = deriveChanges({
      inbox: [
        { id: 'older', title: 'Older', publishedAt: NOW - 2 * HOUR, source: 'S' },
        { id: 'newer', title: 'Newer', publishedAt: NOW - HOUR, source: 'S' },
      ],
      todo: [],
      notes: [],
    }, { inbox: 0, todo: 0, notes: 0 }, NOW, 0)
    expect(changes.items).toHaveLength(1)
    expect(changes.items[0]).toMatchObject({ id: 'newer', at: NOW - HOUR, count: 2 })
  })

  it('derives changes from minimal and cursor-edge rows', () => {
    const changes = deriveChanges({
      inbox: [
        { id: 'e0', title: 'No time' },
        { id: 'e1', title: 'Too old', fetchedAt: NOW - 8 * DAY },
        { id: 'e2', title: 'At cursor', fetchedAt: NOW - HOUR },
        { id: 'e3', title: 'Published', publishedAt: NOW - 30 * 60_000, source: 'S' },
      ],
      todo: [
        { id: 't0', title: 'No time' },
        { id: 't1', title: 'Updated', createdAt: NOW - 2 * HOUR, updatedAt: NOW - HOUR },
        { id: 't2', title: 'Created', createdAt: NOW - HOUR, updatedAt: NOW - HOUR },
        { id: 't3', title: 'Completed', createdAt: NOW - 3 * HOUR, updatedAt: NOW - HOUR, completedAt: NOW - HOUR },
      ],
      notes: [
        { id: 'n0', title: 'No time', tags: [], pinned: false },
        { id: 'n1', title: 'Created', tags: ['ai'], pinned: true, createdAt: NOW - HOUR, updatedAt: NOW - HOUR },
        { id: 'n2', title: 'Updated', tags: [], pinned: false, createdAt: NOW - 2 * HOUR, updatedAt: NOW - HOUR },
      ],
    }, { inbox: NOW - HOUR, todo: 0, notes: 0 }, NOW, 0)
    expect(changes.items.map(item => `${item.appId}:${item.id}:${item.kind}`)).toEqual([
      'inbox:e3:created',
      'notes:n1:created',
      'notes:n2:updated',
      'todo:t1:updated',
      'todo:t2:created',
      'todo:t3:completed',
    ])
    expect(clearDocument(clearDocument(emptyDocument(), NOW), NOW)).toEqual({ schemaVersion: 2, seenAt: { inbox: NOW, todo: NOW, notes: NOW }, clearedAt: NOW })
  })

  it('parses a fenced answer and drops malformed rows', () => {
    const allowed = new Set(['todo:t1', 'inbox:e1'])
    const parsed = parseBriefing([
      '```json',
      JSON.stringify({
        focus: [
          { title: 'Good', reason: 'R', appId: 'todo', recordId: 't1' },
          { title: '', reason: 'R', appId: 'todo', recordId: 't1' },
          { title: 'Bad app', reason: 'R', appId: 'bad', recordId: 't1' },
          { title: 'Missing', reason: 'R', appId: 'todo', recordId: 'nope' },
        ],
        reading: [],
        attention: [{ title: 'A', reason: 'R' }, { title: '', reason: 'R' }],
        note: '',
      }),
      '```',
    ].join('\n'), allowed)
    expect(parsed.focus).toHaveLength(1)
    expect(parsed.attention).toHaveLength(1)
    expect(parsed.note).toBe('')
    expect(() => parseBriefing('{"focus":{},"reading":[],"attention":[]}', allowed)).toThrow()
  })
})

describe('home card failure vocabulary', () => {
  it('classifies the known wire codes and keeps everything else bounded', () => {
    expect(cardFailureKindOf('app.capability-not-approved')).toBe('not-approved')
    expect(cardFailureKindOf('app.capability-undeclared')).toBe('undeclared')
    expect(cardFailureKindOf('platform.not-open-to-caller')).toBe('not-open')
    expect(cardFailureKindOf('platform.caller-not-declared')).toBe('caller-not-declared')
    expect(cardFailureKindOf('platform.denied')).toBe('denied')
    expect(cardFailureKindOf('platform.confirmation-declined')).toBe('confirmation')
    expect(cardFailureKindOf('platform.confirmation-unavailable')).toBe('confirmation')
    expect(cardFailureKindOf('app.business-code')).toBe('other')
    expect(cardFailureKindOf(undefined)).toBe('other')
    const failure = cardFailure(`platform.${'c'.repeat(100)}`, 'first line\nsecond line')
    expect(failure.code).toHaveLength(MAX_CARD_FAILURE_CODE)
    expect(failure.message).toBe('first line')
    expect(cardFailure(undefined, '   ')).toEqual({ kind: 'other' })
  })
})

describe('home lifecycle', () => {
  it('announces a refresh when the inbox publishes, without storing the notice', async () => {
    const notices: string[] = []
    const { runtime } = await mountHome([inboxPeer()], [eventGrant])
    runtime.onChange((notice) => { notices.push(notice.appId) })
    runtime.publishEvent('inbox', 'entry.created', [{ appId: 'inbox', type: 'entry', id: 'e_1' }])
    await settle()
    expect(notices).toContain('home')
  })

  it('subscribes before the publisher is installed', async () => {
    const notices: string[] = []
    const runtime = new ApplicationRuntime({ grants: grantStore([eventGrant]), now: () => new Date(NOW) })
    const repository = new HomeRepository(memoryStore())
    await runtime.register(homeDeclaration(new HomeApp({ repository, now: () => NOW })))
    runtime.onChange((notice) => { notices.push(notice.appId) })
    await runtime.register(inboxPeer())
    runtime.publishEvent('inbox', 'entry.created', [{ appId: 'inbox', type: 'entry', id: 'e_9' }])
    await settle()
    expect(notices).toContain('home')
  })

  it('reloads the durable document on demand', async () => {
    const app = new HomeApp({ repository: new HomeRepository(memoryStore()), now: () => NOW })
    await expect(app.reload()).resolves.toBeUndefined()
  })
})
