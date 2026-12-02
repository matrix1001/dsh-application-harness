// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApplicationViewProps } from '@matrix1001/dsh-application-harness-client-applications/client'
import { HomeView, type HomeTranslate } from '../src/client/HomeView.tsx'
import { type HomeKey, zh } from '../src/client/locales.ts'

type Call = ApplicationViewProps['call']
type Outcome = Awaited<ReturnType<Call>>

const t: HomeTranslate = (key, params) => {
  const template = zh[key as HomeKey]
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/gu, (_match, name: string) => String(params[name] ?? ''))
}

function ok(value: unknown): Outcome { return { callId: 'c', status: 'success', result: value as never } }
function failed(message = 'failed'): Outcome { return { callId: 'c', status: 'failed', error: { code: 'failed', message } } }
function failedCode(code: string, message = 'failed'): Outcome { return { callId: 'c', status: 'failed', error: { code, message } } }

function localDate(now: number): string {
  const date = new Date(now)
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

const NOW = Date.now()
const TODAY = localDate(NOW)
const HOUR = 60 * 60_000

function defaultOverview() {
  return {
    generatedAt: NOW,
    inbox: {
      available: true,
      unseen: 12,
      unread: 14,
      needRead: 6,
      saved: 2,
      recent: [{ id: 'e1', title: 'Entry one', source: 'Source A', at: NOW - 60_000, needRead: true }],
    },
    todo: {
      available: true,
      open: 3,
      today: 1,
      overdue: 1,
      recent: [
        { id: 't1', title: 'Task one', dueDate: TODAY, priority: 1 },
        { id: 't2', title: 'Future task', dueDate: localDate(NOW + 2 * 24 * HOUR), priority: 2 },
      ],
    },
    notes: {
      available: true,
      total: 2,
      recent: [
        { id: 'n1', title: 'Note one', pinned: true, at: NOW - 2 * HOUR },
        { id: 'n2', title: '# Note two', pinned: false },
      ],
    },
    changes: {
      clearedAt: 0,
      windowStart: NOW - 7 * 24 * HOUR,
      items: [
        { id: 'e0', appId: 'inbox', kind: 'created', title: 'Just now entry', at: NOW - 500, source: 'Source B' },
        { id: 'e1', appId: 'inbox', kind: 'created', title: 'Entry one', at: NOW - 60_000, source: 'Source A' },
        { id: 't1', appId: 'todo', kind: 'completed', title: 'Task one', at: NOW - 2 * HOUR, dueDate: TODAY, priority: 1 },
        { id: 'n1', appId: 'notes', kind: 'updated', title: 'Note one', at: NOW - 3 * HOUR, tags: ['ai'], pinned: true },
        { id: 'e9', appId: 'inbox', kind: 'created', title: 'Older entry', at: NOW - 3 * 24 * HOUR, source: 'Source A' },
      ],
    },
    weekly: { completedTasks: 4, createdNotes: 2 },
  }
}

const defaultBriefing = {
  generatedAt: NOW,
  language: 'zh',
  focus: [
    { title: 'Do overdue', reason: 'It is overdue', appId: 'todo', recordId: 't1' },
  ],
  reading: [
    { title: 'Read entry', reason: 'New entry', appId: 'inbox', recordId: 'e1' },
  ],
  attention: [{ title: 'Overdue task', reason: 'One task is overdue' }],
  note: 'Start with the overdue task.',
  sources: { inbox: 1, todo: 1, notes: 1 },
}

interface BackendOptions {
  overview?: unknown
  overviewFailure?: Outcome
  briefing?: Outcome
  briefingPromise?: Promise<Outcome>
  clear?: Outcome
}

function makeBackend(options: BackendOptions = {}): { call: Call; calls: Array<{ op: string; args?: unknown }> } {
  const calls: Array<{ op: string; args?: unknown }> = []
  const call = vi.fn(async (op: string, args?: unknown) => {
    calls.push({ op, args })
    if (op === 'overview') return options.overviewFailure ?? ok(options.overview ?? defaultOverview())
    if (op === 'briefing') return options.briefingPromise ?? options.briefing ?? ok(defaultBriefing)
    if (op === 'clearChanges') return options.clear ?? ok({ clearedAt: NOW })
    return failed(`unexpected ${op}`)
  })
  return { call: call as unknown as Call, calls }
}

function makeProps(call: Call, overrides: Partial<ApplicationViewProps> = {}): ApplicationViewProps {
  return {
    call,
    cancel: vi.fn(),
    onChanged: vi.fn(() => () => undefined),
    running: false,
    pageContext: { report: vi.fn(() => () => undefined) },
    openManagement: vi.fn(),
    viewport: { report: vi.fn(() => () => undefined) } as never,
    ui: {} as never,
    ...overrides,
  }
}

function uiStore(initial: Record<string, unknown> = {}): NonNullable<ApplicationViewProps['ui']> {
  let snapshot = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => snapshot as never,
    set: (patch) => {
      const next: Record<string, unknown> = { ...snapshot }
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) delete next[key]
        else next[key] = value
      }
      snapshot = next
      for (const listener of listeners) listener()
    },
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}

function node(container: HTMLElement, selector: string): HTMLElement {
  const found = container.querySelector(selector)
  if (!(found instanceof HTMLElement)) throw new Error(`missing ${selector}`)
  return found
}

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('home view', () => {
  it('shows the compact strip in its reading state before the overview settles', () => {
    const call = vi.fn(() => new Promise<Outcome>(() => undefined)) as unknown as Call
    const view = render(<HomeView {...makeProps(call)} t={t} />)
    expect(node(view.container, '[data-home-quick-stat="inbox"]').textContent).toContain('正在读取')
  })

  it('renders the cards, week summary and change feed', async () => {
    const backend = makeBackend()
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]')).toBeTruthy() })
    expect(view.container.querySelector('h1')?.textContent).toBe('概览')
    expect(node(view.container, '[data-home-card="inbox"]').textContent).toContain('6 需读 · 14 未读')
    expect(node(view.container, '[data-home-card="inbox"]').textContent).toContain('Entry one')
    expect(node(view.container, '[data-home-card="inbox"]').textContent).toContain('Source A')
    expect(node(view.container, '[data-home-card="todo"]').textContent).toContain('3 未完成 · 1 今天到期')
    expect(node(view.container, '[data-home-card="todo"]').textContent).toContain('1 条逾期')
    expect(node(view.container, '[data-home-card="notes"]').textContent).toContain('2 条笔记')
    // The narrow first-screen strip repeats the same bounded state, not a new read.
    expect(node(view.container, '[data-home-quick-stat="inbox"]').textContent).toContain('需读')
    expect(node(view.container, '[data-home-quick-stat="todo"]').textContent).toContain('未完成')
    expect(node(view.container, '[data-home-quick-stat="notes"]').textContent).toContain('笔记')
    expect(node(view.container, '[data-home-weekly]').textContent).toContain('4')
    expect(node(view.container, '[data-home-weekly]').textContent).toContain('2')
    expect(node(view.container, '[data-home-change-row="inbox:e1"]').textContent).toContain('Entry one')
    expect(node(view.container, '[data-home-change-row="todo:t1"]').textContent).toContain('完成')
    expect(node(view.container, '[data-home-briefing]').getAttribute('data-home-briefing-state')).toBe('idle')
  })

  it('shows how many entries one source pull stands for', async () => {
    const overview = defaultOverview()
    overview.changes.items = [
      { id: 'b0', appId: 'inbox', kind: 'created', title: 'Busy entry', at: NOW - 500, source: 'Busy feed', count: 8, sourceTotal: 50, more: true },
    ] as unknown as typeof overview.changes.items
    const backend = makeBackend({ overview })
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-change-row="inbox:b0"]')).toBeTruthy() })
    const row = node(view.container, '[data-home-change-row="inbox:b0"]')
    expect(row.textContent).toContain('本批至少 8 条')
    expect(row.textContent).toContain('来源共 50 条')
  })

  it('keeps the change filter across a remount', async () => {
    const ui = uiStore()
    const backend = makeBackend()
    const first = render(<HomeView {...makeProps(backend.call, { ui })} t={t} />)
    await waitFor(() => { expect(node(first.container, '[data-home-card="inbox"]')).toBeTruthy() })
    fireEvent.click(node(first.container, '[data-home-filter="inbox"]'))
    expect(node(first.container, '[data-home-filter="inbox"]').getAttribute('aria-pressed')).toBe('true')
    first.unmount()

    const second = render(<HomeView {...makeProps(backend.call, { ui })} t={t} />)
    await waitFor(() => { expect(node(second.container, '[data-home-card="inbox"]')).toBeTruthy() })
    expect(node(second.container, '[data-home-filter="inbox"]').getAttribute('aria-pressed')).toBe('true')
  })

  it('coalesces a burst of change notices into one overview read', async () => {
    const listeners: Array<() => void> = []
    const backend = makeBackend()
    const view = render(
      <HomeView
        {...makeProps(backend.call, {
          onChanged: (listener: () => void) => { listeners.push(listener); return () => undefined },
        })}
        t={t}
      />,
    )
    await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]')).toBeTruthy() })
    const overviews = (): number => backend.calls.filter(entry => entry.op === 'overview').length
    const before = overviews()
    await act(async () => {
      listeners[0]?.()
      listeners[0]?.()
      await new Promise((resolve) => setTimeout(resolve, 350))
    })
    expect(overviews()).toBe(before + 1)
  })

  it('prefers the shell registry names over its own copies', async () => {
    const backend = makeBackend()
    const applicationName = vi.fn((id: string) => id === 'inbox' ? 'Shell Inbox' : id === 'todo' ? 'Shell Todo' : undefined)
    const view = render(<HomeView {...makeProps(backend.call, { applicationName })} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]')).toBeTruthy() })
    expect(node(view.container, '[data-home-card="inbox"]').textContent).toContain('Shell Inbox')
    expect(node(view.container, '[data-home-card="todo"]').textContent).toContain('Shell Todo')
    await waitFor(() => { expect(view.container.querySelector('[data-home-change-row="inbox:e1"]')).toBeTruthy() })
    expect(node(view.container, '[data-home-change-row="inbox:e1"]').textContent).toContain('Shell Inbox')
    expect(node(view.container, '[data-home-quick-stat="inbox"]').textContent).toContain('Shell Inbox')
    expect(node(view.container, '[data-home-card="notes"]').textContent).toContain('笔记')
    expect(applicationName).toHaveBeenCalledWith('inbox')
  })

  it('generates the briefing only after the user asks', async () => {
    const backend = makeBackend()
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]')).toBeTruthy() })
    expect(backend.calls.some(entry => entry.op === 'briefing')).toBe(false)
    fireEvent.click(node(view.container, '[data-home-briefing-generate]'))
    await waitFor(() => { expect(node(view.container, '[data-home-briefing]').getAttribute('data-home-briefing-state')).toBe('ready') })
    expect(node(view.container, '[data-home-briefing-list="focus"]').textContent).toContain('Do overdue')
    expect(node(view.container, '[data-home-briefing-list="reading"]').textContent).toContain('Read entry')
    expect(node(view.container, '[data-home-briefing-attention]').textContent).toContain('Overdue task')
    expect(node(view.container, '[data-home-briefing-note]').textContent).toContain('Start with the overdue task.')
    expect(backend.calls.find(entry => entry.op === 'briefing')?.args).toEqual({ language: 'zh' })
    fireEvent.click(node(view.container, '[data-home-briefing-regenerate]'))
    await waitFor(() => { expect(backend.calls.filter(entry => entry.op === 'briefing')).toHaveLength(2) })
    expect(backend.calls.filter(entry => entry.op === 'briefing')[1]?.args).toEqual({ language: 'zh', refresh: true })
  })

  it('restores a cached briefing when the page mounts, without generating', async () => {
    const overview = { ...defaultOverview(), briefing: { ...defaultBriefing, cached: true, stale: true } }
    const backend = makeBackend({ overview })
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-briefing]').getAttribute('data-home-briefing-state')).toBe('ready') })
    expect(node(view.container, '[data-home-briefing-list="focus"]').textContent).toContain('Do overdue')
    expect(node(view.container, '[data-home-briefing]').textContent).toContain('缓存')
    expect(node(view.container, '[data-home-briefing-stale]').textContent).toContain('数据已变化')
    expect(backend.calls.some(entry => entry.op === 'briefing')).toBe(false)
  })

  it('explains an unapproved model capability and opens management', async () => {
    const backend = makeBackend({ briefing: failedCode('app.capability-not-approved', 'not approved') })
    const openManagement = vi.fn()
    const props = makeProps(backend.call, { openManagement })
    const view = render(<HomeView {...props} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-briefing-generate]'))
    await waitFor(() => { expect(node(view.container, '[data-home-briefing-failure]')).toBeTruthy() })
    expect(node(view.container, '[data-home-briefing-failure]').textContent).toContain('还没有获得模型能力授权')
    fireEvent.click(node(view.container, '[data-home-briefing-manage]'))
    expect(openManagement).toHaveBeenCalledWith('permissions')
  })

  it('retries a failed briefing', async () => {
    const backend = makeBackend({ briefing: failed('model down') })
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-briefing-generate]'))
    await waitFor(() => { expect(node(view.container, '[data-home-briefing-retry]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-briefing-retry]'))
    await waitFor(() => { expect(backend.calls.filter(entry => entry.op === 'briefing')).toHaveLength(2) })
  })

  it('keeps the read briefing while regenerating and after a failure', async () => {
    let settle: ((outcome: Outcome) => void) | undefined
    const backend = makeBackend({
      overview: { ...defaultOverview(), briefing: { ...defaultBriefing, cached: true } },
      briefingPromise: new Promise<Outcome>((resolve) => { settle = resolve }),
    })
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-briefing]').getAttribute('data-home-briefing-state')).toBe('ready') })
    expect(node(view.container, '[data-home-briefing-list="focus"]')).toBeTruthy()
    fireEvent.click(node(view.container, '[data-home-briefing-regenerate]'))
    await waitFor(() => { expect(node(view.container, '[data-home-briefing]').getAttribute('data-home-briefing-state')).toBe('generating') })
    // The previously read briefing stays visible while the model runs.
    expect(node(view.container, '[data-home-briefing-list="focus"]')).toBeTruthy()
    await act(async () => { settle?.(failed('model down')) })
    await waitFor(() => { expect(node(view.container, '[data-home-briefing]').getAttribute('data-home-briefing-state')).toBe('failed') })
    expect(node(view.container, '[data-home-briefing-failure]')).toBeTruthy()
    expect(node(view.container, '[data-home-briefing-list="focus"]')).toBeTruthy()
  })

  it('cancels a briefing generation and keeps the read briefing', async () => {
    let settle: ((outcome: Outcome) => void) | undefined
    const cancel = vi.fn()
    const backend = makeBackend({
      overview: { ...defaultOverview(), briefing: { ...defaultBriefing, cached: true } },
      briefingPromise: new Promise<Outcome>((resolve) => { settle = resolve }),
    })
    const view = render(<HomeView {...makeProps(backend.call, { cancel })} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-briefing]').getAttribute('data-home-briefing-state')).toBe('ready') })
    fireEvent.click(node(view.container, '[data-home-briefing-regenerate]'))
    await waitFor(() => { expect(node(view.container, '[data-home-briefing]').getAttribute('data-home-briefing-state')).toBe('generating') })
    fireEvent.click(node(view.container, '[data-home-briefing-cancel]'))
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(typeof cancel.mock.calls[0]?.[0]).toBe('string')
    await act(async () => {
      settle?.({ callId: 'call', status: 'cancelled', error: { code: 'platform.cancelled', message: 'cancelled' } })
    })
    await waitFor(() => { expect(node(view.container, '[data-home-briefing]').getAttribute('data-home-briefing-state')).toBe('ready') })
    expect(node(view.container, '[data-home-briefing-list="focus"]')).toBeTruthy()
    expect(node(document.body, '[data-home-notice]').textContent).toContain('已取消生成')
  })

  it('filters the change feed by application', async () => {
    const view = render(<HomeView {...makeProps(makeBackend().call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-change-row="todo:t1"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-filter="todo"]'))
    expect(node(view.container, '[data-home-filter="todo"]').getAttribute('aria-pressed')).toBe('true')
    expect(view.container.querySelector('[data-home-change-row="inbox:e1"]')).toBeNull()
    expect(node(view.container, '[data-home-change-row="todo:t1"]')).toBeTruthy()
  })

  it('clears the feed after confirmation without touching the cards', async () => {
    const backend = makeBackend()
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-change-row="inbox:e1"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-changes-clear]'))
    await waitFor(() => { expect(node(document.body, '[data-confirm-dialog]')).toBeTruthy() })
    fireEvent.click(node(document.body, '[data-confirm-accept]'))
    await waitFor(() => { expect(node(view.container, '[data-home-changes-empty]')).toBeTruthy() })
    expect(node(view.container, '[data-home-changes-empty]').textContent).toContain('自上次清除后没有新变化')
    expect(node(document.body, '[data-home-notice]').textContent).toContain('已清除变化记录')
    expect(backend.calls.some(entry => entry.op === 'clearChanges')).toBe(true)
    expect(node(view.container, '[data-home-card="inbox"]').textContent).toContain('6 需读 · 14 未读')
  })

  it('shows a clear failure without hiding the feed', async () => {
    const backend = makeBackend({ clear: failed('clear down') })
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-change-row="inbox:e1"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-changes-clear]'))
    await waitFor(() => { expect(node(document.body, '[data-confirm-dialog]')).toBeTruthy() })
    fireEvent.click(node(document.body, '[data-confirm-accept]'))
    await waitFor(() => { expect(node(view.container, '[data-home-changes-error]')).toBeTruthy() })
    expect(node(view.container, '[data-home-changes-error]').textContent).toContain('清除失败')
    expect(node(view.container, '[data-home-change-row="inbox:e1"]')).toBeTruthy()
  })

  it('shows the empty feed state', async () => {
    const overview = defaultOverview()
    overview.changes.items = []
    const view = render(<HomeView {...makeProps(makeBackend({ overview }).call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-changes-empty]')).toBeTruthy() })
    expect(node(view.container, '[data-home-changes-empty]').textContent).toContain('自上次清除后没有新变化')
  })

  it('shows a page-level read failure and retries', async () => {
    const backend = makeBackend({ overviewFailure: failed('overview down') })
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-read-failure]')).toBeTruthy() })
    expect(node(view.container, '[data-home-read-failure]').textContent).toContain('读取失败')
    fireEvent.click(node(view.container, '[data-home-read-retry]'))
    await waitFor(() => { expect(backend.calls.filter(entry => entry.op === 'overview')).toHaveLength(2) })
  })

  it('opens cards, changes and briefing records through navigation', async () => {
    const open = vi.fn()
    const navigation = { open } as never
    const backend = makeBackend()
    const view = render(<HomeView {...makeProps(backend.call, { navigation })} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-card-open="inbox"]'))
    expect(open).toHaveBeenCalledWith({ appId: 'inbox' })
    fireEvent.click(node(view.container, '[data-home-item="e1"]'))
    expect(open).toHaveBeenCalledWith({ appId: 'inbox', record: { appId: 'inbox', kind: 'entry', id: 'e1' } })
    fireEvent.click(node(view.container, '[data-home-card-footer-open="todo"]'))
    expect(open).toHaveBeenCalledWith({ appId: 'todo' })
    // The compact first-screen strip is the narrow layout's app entry.
    fireEvent.click(node(view.container, '[data-home-quick-stat="inbox"]'))
    expect(open).toHaveBeenCalledWith({ appId: 'inbox' })
    fireEvent.click(node(view.container, '[data-home-quick-stat="todo"]'))
    expect(open).toHaveBeenCalledWith({ appId: 'todo' })
    fireEvent.click(node(view.container, '[data-home-quick-stat="notes"]'))
    expect(open).toHaveBeenCalledWith({ appId: 'notes' })
    fireEvent.click(node(view.container, '[data-home-change-row="todo:t1"]'))
    expect(open).toHaveBeenCalledWith({ appId: 'todo', record: { appId: 'todo', kind: 'task', id: 't1' } })
    fireEvent.click(node(view.container, '[data-home-briefing-generate]'))
    await waitFor(() => { expect(node(view.container, '[data-home-briefing-item="todo:t1"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-briefing-item="todo:t1"]'))
    expect(open).toHaveBeenCalledWith({ appId: 'todo', record: { appId: 'todo', kind: 'task', id: 't1' } })
  })

  it('shows a cached empty briefing without a note or attention block', async () => {
    const backend = makeBackend({
      briefing: ok({ ...defaultBriefing, cached: true, focus: [], reading: [], attention: [], note: '' }),
    })
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-briefing-generate]'))
    await waitFor(() => { expect(node(view.container, '[data-home-briefing-empty]')).toBeTruthy() })
    expect(node(view.container, '[data-home-briefing]').textContent).toContain('缓存')
    expect(view.container.querySelector('[data-home-briefing-note]')).toBeNull()
    expect(view.container.querySelector('[data-home-briefing-attention]')).toBeNull()
  })

  it('renders a text-format briefing as a note instead of an empty hint', async () => {
    const backend = makeBackend({
      briefing: ok({ ...defaultBriefing, focus: [], reading: [], attention: [], note: '文字简报内容', format: 'text' }),
    })
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-briefing-generate]'))
    await waitFor(() => { expect(node(view.container, '[data-home-briefing-text]')).toBeTruthy() })
    expect(node(view.container, '[data-home-briefing-note]').textContent).toContain('文字简报内容')
    expect(view.container.querySelector('[data-home-briefing-empty]')).toBeNull()
  })

  it('shows the generating state while the model answer is pending', async () => {
    let resolveBriefing!: (outcome: Outcome) => void
    const pending = new Promise<Outcome>((resolve) => { resolveBriefing = resolve })
    const backend = makeBackend({ briefingPromise: pending })
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-briefing-generate]'))
    await waitFor(() => { expect(node(view.container, '[data-home-briefing-loading]')).toBeTruthy() })
    expect(node(view.container, '[data-home-briefing]').getAttribute('data-home-briefing-state')).toBe('generating')
    resolveBriefing(ok(defaultBriefing))
    await waitFor(() => { expect(node(view.container, '[data-home-briefing]').getAttribute('data-home-briefing-state')).toBe('ready') })
  })

  it('opens application management for a missing model route', async () => {
    const openManagement = vi.fn()
    const backend = makeBackend({ briefing: failedCode('app.model-unavailable') })
    const view = render(<HomeView {...makeProps(backend.call, { openManagement })} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-briefing-generate]'))
    await waitFor(() => { expect(node(view.container, '[data-home-briefing-manage]')).toBeTruthy() })
    expect(node(view.container, '[data-home-briefing-failure]').textContent).toContain('没有配置可用的模型')
    fireEvent.click(node(view.container, '[data-home-briefing-manage]'))
    expect(openManagement).toHaveBeenCalledWith('permissions')
  })

  it('maps a wrapped JSON validation error to the format copy', async () => {
    const backend = makeBackend({
      briefing: failedCode('platform.execution-failed', 'the model answer did not validate: the model answer carried no JSON object'),
    })
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-briefing-generate]'))
    await waitFor(() => { expect(node(view.container, '[data-home-briefing-failure]')).toBeTruthy() })
    expect(node(view.container, '[data-home-briefing-failure]').textContent).toContain('无法解析')
    expect(node(view.container, '[data-home-briefing-retry]')).toBeTruthy()
  })

  it('names model limit and invalid-output failures with a retry', async () => {
    for (const [code, text] of [
      ['platform.model-limit-exceeded', '模型调用受限'],
      ['platform.model-invalid-output', '无法解析'],
    ] as const) {
      const backend = makeBackend({ briefing: failedCode(code) })
      const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
      await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]')).toBeTruthy() })
      fireEvent.click(node(view.container, '[data-home-briefing-generate]'))
      await waitFor(() => { expect(node(view.container, '[data-home-briefing-failure]')).toBeTruthy() })
      expect(node(view.container, '[data-home-briefing-failure]').textContent).toContain(text)
      expect(node(view.container, '[data-home-briefing-retry]')).toBeTruthy()
      cleanup()
    }
  })

  it('turns a rejected briefing call into a transport failure', async () => {
    const call = vi.fn(async (op: string) => {
      if (op === 'overview') return ok(defaultOverview())
      throw new Error('model socket closed')
    }) as unknown as Call
    const view = render(<HomeView {...makeProps(call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-briefing-generate]'))
    await waitFor(() => { expect(node(view.container, '[data-home-briefing-failure]')).toBeTruthy() })
    expect(node(view.container, '[data-home-briefing-failure]').textContent).toContain('没有收到模型响应')
  })

  it('keeps the last cards when a later overview read fails', async () => {
    let fail = false
    const call = vi.fn(async (op: string) => {
      if (op === 'overview') return fail ? failed('overview down') : ok(defaultOverview())
      return ok({})
    }) as unknown as Call
    const listeners: Array<() => void> = []
    const view = render(
      <HomeView
        {...makeProps(call, {
          onChanged: (listener: () => void) => { listeners.push(listener); return () => undefined },
        })}
        t={t}
      />,
    )
    await waitFor(() => { expect(node(view.container, '[data-home-card="inbox"]').textContent).toContain('6 需读 · 14 未读') })
    fail = true
    await act(async () => { listeners[0]?.() })
    await waitFor(() => { expect(node(view.container, '[data-home-overview-failure]')).toBeTruthy() })
    expect(node(view.container, '[data-home-card="inbox"]').textContent).toContain('6 需读 · 14 未读')
  })

  it('turns a rejected overview call into a transport read failure', async () => {
    const call = vi.fn(async () => { throw new Error('overview socket closed') }) as unknown as Call
    const view = render(<HomeView {...makeProps(call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-read-failure]')).toBeTruthy() })
    expect(node(view.container, '[data-home-read-failure]').getAttribute('data-home-read-failure')).toBe('transport')
    fireEvent.click(node(view.container, '[data-home-read-retry]'))
    await waitFor(() => { expect(call).toHaveBeenCalledTimes(2) })
  })

  it('cancels a clear without calling the host', async () => {
    const backend = makeBackend()
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-change-row="inbox:e1"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-changes-clear]'))
    await waitFor(() => { expect(node(document.body, '[data-confirm-dialog]')).toBeTruthy() })
    fireEvent.click(node(document.body, '[data-confirm-cancel]'))
    expect(backend.calls.some(entry => entry.op === 'clearChanges')).toBe(false)
    expect(node(view.container, '[data-home-change-row="inbox:e1"]')).toBeTruthy()
  })

  it('turns a rejected clear into an inline error', async () => {
    const call = vi.fn(async (op: string) => {
      if (op === 'overview') return ok(defaultOverview())
      throw new Error('clear socket closed')
    }) as unknown as Call
    const view = render(<HomeView {...makeProps(call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-change-row="inbox:e1"]')).toBeTruthy() })
    fireEvent.click(node(view.container, '[data-home-changes-clear]'))
    await waitFor(() => { expect(node(document.body, '[data-confirm-dialog]')).toBeTruthy() })
    fireEvent.click(node(document.body, '[data-confirm-accept]'))
    await waitFor(() => { expect(node(view.container, '[data-home-changes-error]')).toBeTruthy() })
    expect(node(view.container, '[data-home-change-row="inbox:e1"]')).toBeTruthy()
  })

  it('renders a refused card with its own reason and retry policy', async () => {
    const overview = defaultOverview()
    overview.inbox = { available: false, failure: { kind: 'not-approved', code: 'app.capability-not-approved', message: 'no grant' } } as never
    overview.todo = { available: false, failure: { kind: 'transport' } } as never
    const backend = makeBackend({ overview })
    const view = render(<HomeView {...makeProps(backend.call)} t={t} />)
    await waitFor(() => { expect(node(view.container, '[data-home-card-failure="not-approved"]')).toBeTruthy() })
    expect(node(view.container, '[data-home-card="inbox"]').textContent).toContain('未获授权')
    expect(node(view.container, '[data-home-card="inbox"]').textContent).toContain('在右上角“通知”中处理')
    expect(node(view.container, '[data-home-quick-stat="inbox"]').textContent).toContain('暂不可用')
    expect(node(view.container, '[data-home-quick-stat="inbox"]').getAttribute('title')).toContain('未获授权')
    expect(view.container.querySelector('[data-home-card-retry="inbox"]')).toBeNull()
    expect(node(view.container, '[data-home-card-retry="todo"]')).toBeTruthy()
    fireEvent.click(node(view.container, '[data-home-card-retry="todo"]'))
    await waitFor(() => { expect(backend.calls.filter(entry => entry.op === 'overview')).toHaveLength(2) })
  })
})

// The stylesheet must keep the responsive contract readable: every new wait-time
// state has a selector and the page never hard-codes a viewport height.
const cssText = readFileSync(join(import.meta.dirname, '../src/client/HomeView.module.css'), 'utf8')
describe('home styles', () => {
  it('keeps the container-query layout and no viewport-height estimates', () => {
    expect(cssText).toContain('@container (max-width: 1040px)')
    expect(cssText).toContain('@container (max-width: 720px)')
    expect(cssText).not.toMatch(/100vh|calc\(100vh/u)
    expect(cssText).toContain('.briefing')
    expect(cssText).toContain('.changeRow')
  })

  it('has a rendered copy test through the component (smoke)', async () => {
    const view = render(<HomeView {...makeProps(makeBackend().call)} t={t} />)
    await act(async () => { await Promise.resolve() })
    expect(view.container.querySelector('[data-home-page]')).toBeTruthy()
  })

  it('stacks a card item title and meta so a long source cannot squeeze the title', () => {
    expect(cssText).toMatch(/\.item\s*\{[^}]*flex-direction:\s*column/u)
    expect(cssText).toMatch(/\.item\s*\{[^}]*align-items:\s*stretch/u)
    expect(cssText).toMatch(/\.itemMeta\s*\{[^}]*white-space:\s*normal/u)
    expect(cssText).toMatch(/\.cards\s*\{[^}]*minmax\(280px,\s*1fr\)/u)
  })
})
