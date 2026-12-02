/**
 * The home application: a dashboard that reads the other applications' current
 * state through their public operations, derives "what changed since the user
 * last cleared" from those reads, and optionally asks the platform model for a
 * short briefing. It stores only the user's seen cursor; cards, changes and the
 * briefing input are always read on demand.
 *
 * The model call is a read from the application's point of view (it writes no
 * business data) and uses the platform's unified model port. The answer is
 * validated against the actual records before it is shown; untrusted titles and
 * summaries are data, never instructions.
 * @module @matrix1001/dsh-application-harness-home/app
 */

import type {
  AppCall, AppContext, AppDeclaration, CallOutcome, OperationContext,
} from '@matrix1001/dsh-application-harness-runtime'
import { AppError } from '@matrix1001/dsh-application-harness-runtime'
import type { ModelPort } from '@matrix1001/dsh-application-harness-host-bridge'
import type { HomeRepository } from './repository.ts'
import {
  BRIEFING_SYSTEM_PROMPT,
  BRIEFING_TTL_MS,
  briefingSignature,
  buildBriefingPrompt,
  cardFailure,
  clampText,
  clearDocument,
  deriveChanges,
  deriveWeekly,
  HOME_APP_ID,
  HOME_DESCRIPTION,
  HOME_NAME,
  HOME_NAMESPACE,
  HOME_SCHEMA_VERSION,
  HOME_VERSION,
  localDate,
  MAX_BRIEFING_NOTE,
  MAX_BRIEFING_TITLE,
  parseBriefing,
  PREVIEW_LIMIT,
  recordOf,
} from './model.ts'
import type {
  Briefing,
  BriefingContent,
  BriefingInput,
  BriefingLanguage,
  ChangeInboxSource,
  ChangeItem,
  ChangeNoteSource,
  ChangeTodoSource,
  InboxCard,
  InboxPreview,
  NotesCard,
  NotePreview,
  Overview,
  TodoCard,
  TodoPreview,
} from './model.ts'

/** The publisher this application follows for a refresh signal. */
export const HOME_EVENT_PUBLISHER = 'inbox'
/** The event this application follows for a refresh signal. */
export const HOME_EVENT_TYPE = 'entry.created'

/** The cross-application reads the overview aggregates. */
export const HOME_CALLS: readonly AppCall[] = [
  { app: 'inbox', ops: ['listGroups'] },
  { app: 'todo', ops: ['listTasks'] },
  { app: 'notes', ops: ['list'] },
]

/** The most entries one inbox group contributes to a read, and the briefing's inbox budget. */
const MAX_INBOX_ITEMS = 8
/** The most sources one Home read considers; the inbox page itself still lists all. */
const MAX_INBOX_GROUPS = 100
/** The most tasks/notes one briefing read contributes. */
const MAX_TODO_ITEMS = 8
const MAX_NOTE_ITEMS = 4
/** The most change rows a briefing sees. */
const MAX_BRIEFING_CHANGES = 6
/** The summary length kept from one inbox entry for the briefing. */
const MAX_SUMMARY = 160
/** The briefing's output budget. */
const BRIEFING_MAX_OUTPUT_TOKENS = 2000

/** The options the row (or a spec) builds an application with. */
export interface HomeAppOptions {
  repository: HomeRepository
  /** The platform model port, when the composition provides one. */
  model?: ModelPort
  attach?: (access: AppContext['capabilities']) => void
  now?: () => number
}

/** The arguments of `briefing`. */
export interface BriefingArgs {
  refresh?: boolean
  language?: string
}

/** The answer of one clear. */
export interface ClearChangesResult {
  clearedAt: number
}

/** One normalized inbox entry, kept only for this read. */
interface InboxItem {
  id: string
  sourceId: string
  title: string
  summary: string
  source?: string
  sourceTotal?: number
  sourceHasMore?: boolean
  needRead?: boolean
  at?: number
  createdAt?: number
  fetchedAt?: number
  publishedAt?: number
}
/** One normalized task, kept only for this read. */
interface TodoItem {
  id: string
  title: string
  dueDate?: string
  priority?: 1 | 2 | 3
  completedAt?: number
  createdAt?: number
  updatedAt?: number
}
/** One normalized note summary, kept only for this read. */
interface NoteItem {
  id: string
  title: string
  tags: string[]
  pinned: boolean
  createdAt?: number
  updatedAt?: number
}
/** The three normalized source lists behind one overview read. */
interface Collected {
  inbox: {
    card: InboxCard
    items: InboxItem[]
    /** The bounded, source-diverse selection one briefing call sees. */
    briefing: InboxItem[]
    counts: { unseen?: number; unread?: number; needRead?: number; saved?: number }
  }
  todo: { card: TodoCard; items: TodoItem[] }
  notes: { card: NotesCard; items: NoteItem[] }
}
/** The in-memory briefing cache entry. */
interface BriefingCache {
  signature: string
  at: number
  value: Briefing
}

/** Read one untrusted value as a list of plain records (non-records are dropped). */
function recordsOf(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null && !Array.isArray(item))
    : []
}

/** Read one untrusted non-negative count. */
function countOf(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/** Read one untrusted non-empty text. */
function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

/** Read one untrusted priority (1 is the most urgent). */
function priorityOf(value: unknown): 1 | 2 | 3 | undefined {
  return value === 1 || value === 2 || value === 3 ? value : undefined
}

/** Read one untrusted tag list. */
function tagsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((tag): tag is string => typeof tag === 'string') : []
}

/** Turn one non-success peer outcome into the card's bounded failure. */
function failureOf(outcome: Exclude<CallOutcome, { readonly status: 'success' }>): ReturnType<typeof cardFailure> {
  // `unknown` means the platform cannot tell what happened: report the broken
  // carrier instead of inventing a business code.
  if (outcome.status === 'unknown') return { kind: 'transport' }
  return cardFailure(outcome.error?.code, outcome.error?.message)
}

/** Read the stable code a model-port failure carries, when it has one. */
function modelErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  const code = (error as { readonly code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

/** Call one peer, distinguishing a rejected call from a real outcome. */
async function peerCall(ctx: OperationContext, app: string, op: string, args: Record<string, unknown>): Promise<{ outcome?: CallOutcome }> {
  try {
    return { outcome: await ctx.call(app, op, args as never) }
  } catch {
    // A rejected call never produced an outcome; its error may carry a stack,
    // so the card reports only that the answer did not arrive.
    return {}
  }
}

/** The urgency rank of one open task (overdue first, then today, then dated, then someday). */
function todoRank(task: TodoItem, today: string): number {
  if (task.dueDate !== undefined && task.dueDate < today) return 0
  if (task.dueDate === today) return 1
  if (task.dueDate !== undefined) return 2
  return 3
}

/** Compare two open tasks by urgency, priority, due date and last update. */
function byUrgency(today: string): (left: TodoItem, right: TodoItem) => number {
  return (left, right) => todoRank(left, today) - todoRank(right, today)
    || (left.priority ?? 2) - (right.priority ?? 2)
    || (left.dueDate ?? '9999-12-31').localeCompare(right.dueDate ?? '9999-12-31')
    || (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
}

/** The home application. */
export class HomeApp {
  private readonly repository: HomeRepository
  private readonly model: ModelPort | undefined
  private readonly attach: ((access: AppContext['capabilities']) => void) | undefined
  private readonly now: () => number
  private briefingCache: BriefingCache | undefined

  /** @param options - the repository, the optional model port, the capability door and the clock. */
  constructor(options: HomeAppOptions) {
    this.repository = options.repository
    this.model = options.model
    this.attach = options.attach
    this.now = options.now ?? (() => Date.now())
  }

  /** Load the durable document (the declaration's wrapper calls it before every operation). */
  async ensureLoaded(): Promise<void> {
    await this.repository.ensureLoaded()
  }

  /** Re-read the document after an external import; the briefing cache is data-dependent. */
  async reload(): Promise<void> {
    await this.repository.load()
    this.briefingCache = undefined
  }

  /**
   * Record the subscription. The first operation loads the document: start must
   * not touch storage before the human approves the storage capability, or the
   * application would show as failed and could never recover. The notice only
   * asks the page to reload; no notice is stored.
   */
  async start(ctx: AppContext): Promise<void> {
    this.attach?.(ctx.capabilities)
    await ctx.subscribe(HOME_EVENT_PUBLISHER, HOME_EVENT_TYPE, async () => {
      ctx.notifyChanged()
    })
  }

  /** The cards, the derived change feed and the week summary, all read at one moment. */
  async overview(ctx: OperationContext): Promise<Overview> {
    const generatedAt = this.now()
    const collected = await this.collect(ctx, generatedAt)
    const document = this.repository.read(value => value)
    const sources = this.changeSources(collected)
    const changes = deriveChanges(sources, document.seenAt, generatedAt, document.clearedAt)
    const weekly = deriveWeekly(sources.todo, sources.notes, generatedAt)
    const briefing = this.cachedBriefing(collected, changes, generatedAt)
    return {
      generatedAt,
      inbox: collected.inbox.card,
      todo: collected.todo.card,
      notes: collected.notes.card,
      changes,
      weekly,
      ...(briefing === undefined ? {} : { briefing }),
    }
  }

  /**
   * A fresh briefing for a page that is mounting/returning, without spending a
   * model call. A changed record keeps the answer but marks it stale, so a page
   * switch never silently loses the briefing the user just generated.
   */
  private cachedBriefing(collected: Collected, changes: { items: readonly ChangeItem[] }, now: number): Briefing | undefined {
    const cached = this.briefingCache
    if (cached === undefined || now - cached.at >= BRIEFING_TTL_MS) return undefined
    const input = this.briefingInput(collected, changes, cached.value.language, now)
    const stale = briefingSignature(input) !== cached.signature
    return { ...cached.value, cached: true, ...(stale ? { stale: true } : {}) }
  }

  /**
   * Generate today's briefing through the platform model. The answer is cached
   * in memory for {@link BRIEFING_TTL_MS} and keyed by the bounded input, so a
   * page reload does not spend another call unless the data changed.
   */
  async briefing(args: BriefingArgs, ctx: OperationContext): Promise<Briefing> {
    if (this.model === undefined) throw new AppError('model-unavailable', 'home has no platform model port')
    const generatedAt = this.now()
    const collected = await this.collect(ctx, generatedAt)
    const document = this.repository.read(value => value)
    const sources = this.changeSources(collected)
    const changes = deriveChanges(sources, document.seenAt, generatedAt, document.clearedAt)
    const language: BriefingLanguage = args.language === 'en' ? 'en' : 'zh'
    const input = this.briefingInput(collected, changes, language, generatedAt)
    const signature = briefingSignature(input)
    const cached = this.briefingCache
    if (args.refresh !== true && cached !== undefined && cached.signature === signature && generatedAt - cached.at < BRIEFING_TTL_MS) {
      return { ...cached.value, cached: true }
    }

    const allowed = this.briefingAllowed(collected, generatedAt)

    const result = await this.model.ask({
      prompt: buildBriefingPrompt(input),
      system: BRIEFING_SYSTEM_PROMPT,
      capabilities: ctx.capabilities,
      signal: ctx.signal,
      maxOutputTokens: BRIEFING_MAX_OUTPUT_TOKENS,
      temperature: 0.2,
    }).catch((error: unknown) => {
      // The model port's stable codes would otherwise be wrapped by the
      // runtime as a generic execution failure; keep the application-level
      // error branchable by the page.
      const code = modelErrorCode(error)
      if (code === 'platform.model-unavailable') throw new AppError('model-unavailable', 'the platform model is unavailable')
      if (code === 'platform.model-limit-exceeded') throw new AppError('model-limit-exceeded', 'the platform model call limit was exceeded')
      if (code === 'platform.model-invalid-output') throw new AppError('model-invalid-output', 'the model answer did not validate')
      if (code === 'platform.model-failed') throw new AppError('model-failed', 'the model call failed')
      throw error
    })
    let content: BriefingContent
    let format: 'structured' | 'text' = 'structured'
    try {
      content = parseBriefing(result.text, allowed)
    } catch {
      const text = result.text.trim()
      // A malformed/truncated JSON answer is not useful prose; fail with a
      // readable reason instead of showing a wall of raw JSON. A genuinely
      // prose answer is kept as the note so the user still gets the briefing.
      if (text.startsWith('{') || text.startsWith('[') || text.startsWith('```')) {
        throw new AppError('model-invalid-output', `the model answer was not valid JSON: ${text.slice(0, 120)}`)
      }
      const note = clampText(text, MAX_BRIEFING_NOTE)
      if (note === '') {
        const tokens = result.usage?.outputTokens
        throw new AppError(
          'model-invalid-output',
          `the model returned no usable text${tokens === undefined ? '' : ` (${String(tokens)} output tokens)`}`,
        )
      }
      content = { focus: [], reading: [], attention: [], note }
      format = 'text'
    }
    const value: Briefing = {
      generatedAt,
      language,
      format,
      ...content,
      ...(result.model === undefined ? {} : { model: result.model }),
      ...(result.usage === undefined ? {} : { usage: result.usage }),
      sources: { inbox: input.inbox.items.length, todo: input.todo.length, notes: input.notes.length },
    }
    this.briefingCache = { signature, at: generatedAt, value }
    return value
  }

  /** Clear the derived feed by moving this application's own seen cursor. */
  async clearChanges(): Promise<ClearChangesResult> {
    const now = this.now()
    const clearedAt = await this.repository.mutate((document) => {
      const next = clearDocument(document, now)
      return { document: next, result: next.clearedAt }
    })
    this.briefingCache = undefined
    return { clearedAt }
  }

  /** Read the three applications once and normalize what the page needs. */
  private async collect(ctx: OperationContext, now: number): Promise<Collected> {
    const [inbox, todo, notes] = await Promise.all([
      this.collectInbox(ctx),
      this.collectTodo(ctx, now),
      this.collectNotes(ctx),
    ])
    return { inbox, todo, notes }
  }

  /** The inbox read: grouped entries with their source names and counts. */
  private async collectInbox(ctx: OperationContext): Promise<Collected['inbox']> {
    const { outcome } = await peerCall(ctx, 'inbox', 'listGroups', { view: 'inbox', perGroup: MAX_INBOX_ITEMS, maxGroups: MAX_INBOX_GROUPS })
    if (outcome === undefined) return { card: { available: false, failure: { kind: 'transport' } }, items: [], briefing: [], counts: {} }
    if (outcome.status !== 'success') return { card: { available: false, failure: failureOf(outcome) }, items: [], briefing: [], counts: {} }
    const result = recordOf(outcome.result)
    const counts = recordOf(result?.['counts'])
    const items: InboxItem[] = []
    // One slot per source, in the inbox's own group order (actionable first,
    // then newest): the preview and the briefing rotate across the slots so one
    // busy feed cannot fill them.
    const slots: InboxItem[][] = []
    for (const group of recordsOf(result?.['groups'])) {
      if (group['removed'] === true) continue
      const source = textOf(group['name'])
      // Manual links form one logical source for the feed's per-source quota,
      // even though the inbox stores no source row for them.
      const sourceId = textOf(group['sourceId']) ?? 'manual'
      const sourceTotal = countOf(group['total'])
      const sourceHasMore = group['hasMore'] === true
      const slot: InboxItem[] = []
      for (const entry of recordsOf(group['entries'])) {
        const id = textOf(entry['id'])
        const title = textOf(entry['title'])
        if (id === undefined || title === undefined) continue
        const fetchedAt = countOf(entry['fetchedAt'])
        const publishedAt = countOf(entry['publishedAt'])
        const createdAt = countOf(entry['createdAt'])
        const readAt = countOf(entry['readAt'])
        // The count is an unread actionable count; a read entry must not carry
        // the "需读" badge in the preview and contradict that count.
        const needRead = entry['needRead'] === true && readAt === undefined
        const at = publishedAt ?? fetchedAt
        const item: InboxItem = {
          id,
          title,
          summary: clampText(textOf(entry['summary']) ?? '', MAX_SUMMARY),
          sourceId,
          ...(source === undefined ? {} : { source }),
          ...(sourceTotal === undefined ? {} : { sourceTotal }),
          ...(sourceHasMore ? { sourceHasMore: true } : {}),
          needRead,
          ...(at === undefined ? {} : { at }),
          ...(createdAt === undefined ? {} : { createdAt }),
          ...(fetchedAt === undefined ? {} : { fetchedAt }),
          ...(publishedAt === undefined ? {} : { publishedAt }),
        }
        items.push(item)
        slot.push(item)
      }
      if (slot.length > 0) slots.push(slot)
    }
    items.sort((left, right) => (right.at ?? 0) - (left.at ?? 0) || left.id.localeCompare(right.id))
    const preview = (item: InboxItem): InboxPreview => ({
      id: item.id,
      title: item.title,
      ...(item.at === undefined ? {} : { at: item.at }),
      ...(item.source === undefined ? {} : { source: item.source }),
      needRead: item.needRead === true,
    })
    const recent: InboxPreview[] = []
    for (let index = 0; index < PREVIEW_LIMIT && recent.length < PREVIEW_LIMIT; index += 1) {
      for (const slot of slots) {
        const item = slot[index]
        if (item === undefined) continue
        recent.push(preview(item))
        if (recent.length >= PREVIEW_LIMIT) break
      }
    }
    // The rotation picks the sources; the card itself is still "newest first"
    // so its dates do not jump backwards.
    recent.sort((left, right) => (right.at ?? 0) - (left.at ?? 0) || left.id.localeCompare(right.id))
    // The briefing gets the same rotation, bounded to its own input budget.
    const briefing: InboxItem[] = []
    for (let index = 0; index < MAX_INBOX_ITEMS && briefing.length < MAX_INBOX_ITEMS; index += 1) {
      let added = false
      for (const slot of slots) {
        const item = slot[index]
        if (item === undefined) continue
        briefing.push(item)
        added = true
        if (briefing.length >= MAX_INBOX_ITEMS) break
      }
      if (!added) break
    }
    const unseen = countOf(counts?.['unseen'])
    const unread = countOf(counts?.['unread'])
    const needRead = countOf(counts?.['needRead'])
    const saved = countOf(counts?.['saved'])
    return {
      card: {
        available: true,
        ...(unseen === undefined ? {} : { unseen }),
        ...(unread === undefined ? {} : { unread }),
        ...(needRead === undefined ? {} : { needRead }),
        ...(saved === undefined ? {} : { saved }),
        recent,
      },
      items,
      briefing,
      counts: {
        ...(unseen === undefined ? {} : { unseen }),
        ...(unread === undefined ? {} : { unread }),
        ...(needRead === undefined ? {} : { needRead }),
        ...(saved === undefined ? {} : { saved }),
      },
    }
  }

  /** The todo read: counts and the most urgent open tasks. */
  private async collectTodo(ctx: OperationContext, now: number): Promise<Collected['todo']> {
    const { outcome } = await peerCall(ctx, 'todo', 'listTasks', { includeCompleted: true, includeNotes: false })
    if (outcome === undefined) return { card: { available: false, failure: { kind: 'transport' } }, items: [] }
    if (outcome.status !== 'success') return { card: { available: false, failure: failureOf(outcome) }, items: [] }
    const items: TodoItem[] = []
    for (const task of recordsOf(outcome.result)) {
      const id = textOf(task['id'])
      const title = textOf(task['title'])
      if (id === undefined || title === undefined) continue
      const dueDate = textOf(task['dueDate'])
      const priority = priorityOf(task['priority'])
      const completedAt = countOf(task['completedAt'])
      const createdAt = countOf(task['createdAt'])
      const updatedAt = countOf(task['updatedAt'])
      items.push({
        id,
        title,
        ...(dueDate === undefined ? {} : { dueDate }),
        ...(priority === undefined ? {} : { priority }),
        ...(completedAt === undefined ? {} : { completedAt }),
        ...(createdAt === undefined ? {} : { createdAt }),
        ...(updatedAt === undefined ? {} : { updatedAt }),
      })
    }
    const today = localDate(now)
    const open = items.filter(task => task.completedAt === undefined)
    const recent: TodoPreview[] = open.slice().sort(byUrgency(today)).slice(0, PREVIEW_LIMIT).map(task => ({
      id: task.id,
      title: task.title,
      ...(task.dueDate === undefined ? {} : { dueDate: task.dueDate }),
      ...(task.priority === undefined ? {} : { priority: task.priority }),
    }))
    return {
      card: {
        available: true,
        open: open.length,
        today: open.filter(task => task.dueDate === today).length,
        overdue: open.filter(task => task.dueDate !== undefined && task.dueDate < today).length,
        recent,
      },
      items,
    }
  }

  /** The notes read: the total and the notes app's own pinned/updated order. */
  private async collectNotes(ctx: OperationContext): Promise<Collected['notes']> {
    const { outcome } = await peerCall(ctx, 'notes', 'list', {})
    if (outcome === undefined) return { card: { available: false, failure: { kind: 'transport' } }, items: [] }
    if (outcome.status !== 'success') return { card: { available: false, failure: failureOf(outcome) }, items: [] }
    const items: NoteItem[] = []
    for (const note of recordsOf(outcome.result)) {
      const id = textOf(note['id'])
      const title = textOf(note['title'])
      if (id === undefined || title === undefined) continue
      const createdAt = countOf(note['createdAt'])
      const updatedAt = countOf(note['updatedAt'])
      items.push({
        id,
        title,
        tags: tagsOf(note['tags']),
        pinned: note['pinned'] === true,
        ...(createdAt === undefined ? {} : { createdAt }),
        ...(updatedAt === undefined ? {} : { updatedAt }),
      })
    }
    const recent: NotePreview[] = items.slice(0, PREVIEW_LIMIT).map(note => ({
      id: note.id,
      title: note.title,
      ...(note.updatedAt === undefined ? {} : { at: note.updatedAt }),
      ...(note.pinned ? { pinned: true } : {}),
    }))
    return { card: { available: true, total: items.length, recent }, items }
  }

  /** Map the normalized lists onto the model's pure change-source shapes. */
  private changeSources(collected: Collected): { inbox: ChangeInboxSource[]; todo: ChangeTodoSource[]; notes: ChangeNoteSource[] } {
    return {
      inbox: collected.inbox.items.map(item => ({
        id: item.id,
        title: item.title,
        sourceId: item.sourceId,
        ...(item.createdAt === undefined ? {} : { createdAt: item.createdAt }),
        ...(item.sourceTotal === undefined ? {} : { sourceTotal: item.sourceTotal }),
        ...(item.sourceHasMore === true ? { sourceHasMore: true } : {}),
        ...(item.fetchedAt === undefined ? {} : { fetchedAt: item.fetchedAt }),
        ...(item.publishedAt === undefined ? {} : { publishedAt: item.publishedAt }),
        ...(item.source === undefined ? {} : { source: item.source }),
      })),
      todo: collected.todo.items.map(item => ({
        id: item.id,
        title: item.title,
        ...(item.dueDate === undefined ? {} : { dueDate: item.dueDate }),
        ...(item.priority === undefined ? {} : { priority: item.priority }),
        ...(item.createdAt === undefined ? {} : { createdAt: item.createdAt }),
        ...(item.updatedAt === undefined ? {} : { updatedAt: item.updatedAt }),
        ...(item.completedAt === undefined ? {} : { completedAt: item.completedAt }),
      })),
      notes: collected.notes.items.map(item => ({
        id: item.id,
        title: item.title,
        tags: item.tags,
        pinned: item.pinned,
        ...(item.createdAt === undefined ? {} : { createdAt: item.createdAt }),
        ...(item.updatedAt === undefined ? {} : { updatedAt: item.updatedAt }),
      })),
    }
  }

  /** Bound and shape the material one briefing call sees. */
  private briefingInput(collected: Collected, changes: { items: readonly ChangeItem[] }, language: BriefingLanguage, now: number): BriefingInput {
    const today = localDate(now)
    const inboxItems = collected.inbox.briefing.map(item => ({
      title: clampText(item.title, MAX_BRIEFING_TITLE),
      ...(item.source === undefined ? {} : { source: item.source }),
      ...(item.summary === '' ? {} : { summary: item.summary }),
      needRead: item.needRead === true,
      ...(item.at === undefined ? {} : { at: item.at }),
    }))
    const todoItems = collected.todo.items
      .filter(item => item.completedAt === undefined)
      .sort(byUrgency(today))
      .slice(0, MAX_TODO_ITEMS)
      .map(item => ({
        title: clampText(item.title, MAX_BRIEFING_TITLE),
        ...(item.dueDate === undefined ? {} : { dueDate: item.dueDate }),
        ...(item.priority === undefined ? {} : { priority: item.priority }),
        overdue: item.dueDate !== undefined && item.dueDate < today,
      }))
    const noteItems = collected.notes.items.slice(0, MAX_NOTE_ITEMS).map(item => ({
      title: clampText(item.title, MAX_BRIEFING_TITLE),
      tags: item.tags.slice(0, 5),
      pinned: item.pinned,
    }))
    const changeItems = changes.items.slice(0, MAX_BRIEFING_CHANGES).map(item => ({
      appId: item.appId,
      kind: item.kind,
      title: clampText(item.title, MAX_BRIEFING_TITLE),
    }))
    return {
      language,
      inbox: {
        unread: collected.inbox.counts.unread ?? 0,
        needRead: collected.inbox.counts.needRead ?? 0,
        unseen: collected.inbox.counts.unseen ?? 0,
        saved: collected.inbox.counts.saved ?? 0,
        items: inboxItems,
      },
      todo: todoItems,
      notes: noteItems,
      changes: changeItems,
    }
  }

  /**
   * The records one briefing prompt with this input can legitimately name:
   * exactly the source-diverse slices `briefingInput` sends, not every record
   * Home happened to read.
   */
  private briefingAllowed(collected: Collected, now: number): Set<string> {
    const allowed = new Set<string>()
    for (const item of collected.inbox.briefing) allowed.add(`inbox:${item.id}`)
    const today = localDate(now)
    const todo = collected.todo.items
      .filter(item => item.completedAt === undefined)
      .sort(byUrgency(today))
      .slice(0, MAX_TODO_ITEMS)
    for (const item of todo) allowed.add(`todo:${item.id}`)
    for (const item of collected.notes.items.slice(0, MAX_NOTE_ITEMS)) allowed.add(`notes:${item.id}`)
    return allowed
  }
}

/**
 * Build the home declaration.
 * @param app - the application instance the operations call.
 * @returns the declaration the runtime registers.
 */
export function homeDeclaration(app: HomeApp): AppDeclaration {
  const read = (
    description: string,
    params: Record<string, unknown>,
    run: (args: never, ctx: OperationContext) => Promise<unknown>,
    ai: 'open' | 'confirm' = 'open',
  ) => ({
    description,
    params,
    result: { type: 'json' as const, description: 'Operation result' },
    effect: 'read' as const,
    exposure: { ai, peers: 'closed' as const },
    execute: async (args: unknown, ctx: OperationContext) => {
      await app.ensureLoaded()
      return await run(args as never, ctx)
    },
  })
  const write = (
    description: string,
    params: Record<string, unknown>,
    run: (args: never, ctx: OperationContext) => Promise<unknown>,
  ) => ({
    description,
    params,
    result: { type: 'json' as const, description: 'Operation result' },
    effect: 'write' as const,
    exposure: { ai: 'confirm' as const, peers: 'closed' as const },
    execute: async (args: unknown, ctx: OperationContext) => {
      await app.ensureLoaded()
      const value = await run(args as never, ctx)
      ctx.notifyChanged()
      return value
    },
  })
  return {
    id: HOME_APP_ID,
    name: HOME_NAME,
    description: HOME_DESCRIPTION,
    version: HOME_VERSION,
    generation: 2,
    data: { kind: 'unified', namespace: HOME_NAMESPACE, schemaVersion: HOME_SCHEMA_VERSION },
    capabilities: ['storage', 'model'],
    calls: [...HOME_CALLS],
    subscriptions: [{ appId: HOME_EVENT_PUBLISHER, type: HOME_EVENT_TYPE }],
    start: async (ctx) => { await app.start(ctx) },
    reload: async () => { await app.reload() },
    ops: {
      overview: read('Read the snapshot cards, the derived change feed and the week summary', {}, async (_args: never, ctx: OperationContext) => await app.overview(ctx)) as never,
      clearChanges: write('Clear the derived change feed by moving the seen cursor', {}, async () => await app.clearChanges()) as never,
      briefing: read("Generate today's briefing through the platform model", {
        refresh: { type: 'boolean' as const, description: 'Regenerate even when the in-memory cache is fresh' },
        language: { type: 'string' as const, description: 'zh or en' },
      }, async (args: never, ctx: OperationContext) => await app.briefing(args as BriefingArgs, ctx), 'confirm') as never,
    },
  }
}
