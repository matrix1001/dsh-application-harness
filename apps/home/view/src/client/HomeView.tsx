import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ReactElement } from 'react'
import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ApplicationViewProps } from '@matrix1001/dsh-application-harness-client-applications/client'
import type { CallOutcome } from '@matrix1001/dsh-application-harness-host-bridge/client'
import { NoticeLayer, outcomeFailure, outcomeValue, useConfirm, useNotice, usePendingCalls, useUiChoice, useViewportReport, type FailureKind } from '@matrix1001/dsh-application-harness-client-chrome'
import { NS } from './locales.ts'
import css from './HomeView.module.css'

/** The translate face this page needs. */
export type HomeTranslate = TranslateNS<'home'>

/** The props of the registered page. */
export interface HomePageProps extends ApplicationViewProps { locale: LocaleRuntime }

/** The props of the page body. */
export interface HomeViewProps extends ApplicationViewProps { t: HomeTranslate }

type ChangeAppId = 'inbox' | 'todo' | 'notes'
type ChangeKind = 'created' | 'updated' | 'completed'
type ChangeFilter = 'all' | ChangeAppId

/** One previewed entry in a card. */
interface PreviewItem { readonly id: string; readonly title: string; readonly at?: number; readonly dueDate?: string; readonly source?: string; readonly priority?: 1 | 2 | 3; readonly pinned?: boolean; readonly needRead?: boolean }
/** Why one card could not be read, as the host bounded it. */
interface CardFailure { readonly kind: FailureKind; readonly code?: string; readonly message?: string }
/** The inbox card. */
interface InboxCard { readonly available: boolean; readonly failure?: CardFailure; readonly unseen?: number; readonly unread?: number; readonly needRead?: number; readonly saved?: number; readonly recent?: readonly PreviewItem[] }
/** The todo card. */
interface TodoCard { readonly available: boolean; readonly failure?: CardFailure; readonly open?: number; readonly today?: number; readonly overdue?: number; readonly recent?: readonly PreviewItem[] }
/** The notes card. */
interface NotesCard { readonly available: boolean; readonly failure?: CardFailure; readonly total?: number; readonly recent?: readonly PreviewItem[] }
/** One derived change. */
interface ChangeItem {
  readonly id: string
  readonly appId: ChangeAppId
  readonly kind: ChangeKind
  readonly title: string
  readonly at: number
  readonly source?: string
  /** Inbox only: how many entries one source pull this row stands for. */
  readonly count?: number
  /** Inbox only: how many matching entries the source holds in total. */
  readonly sourceTotal?: number
  /** Inbox only: whether the source list was truncated before this row was built. */
  readonly more?: boolean
  readonly dueDate?: string
  readonly priority?: 1 | 2 | 3
  readonly tags?: readonly string[]
  readonly pinned?: boolean
}
/** The derived change feed. */
interface Changes { readonly items: readonly ChangeItem[]; readonly clearedAt: number; readonly windowStart: number }
/** The small week summary. */
interface WeeklyStats { readonly completedTasks: number; readonly createdNotes: number }
/** One snapshot. */
interface Overview {
  readonly generatedAt: number
  readonly inbox: InboxCard
  readonly todo: TodoCard
  readonly notes: NotesCard
  readonly changes: Changes
  readonly weekly: WeeklyStats
  readonly briefing?: Briefing
}
/** One actionable briefing row. */
interface BriefingItem { readonly title: string; readonly reason: string; readonly appId: ChangeAppId; readonly recordId: string }
/** One non-actionable attention row. */
interface BriefingAttention { readonly title: string; readonly reason: string }
/** The generated briefing. */
interface Briefing {
  readonly generatedAt: number
  readonly language: 'zh' | 'en'
  readonly format?: 'structured' | 'text'
  readonly stale?: boolean
  readonly focus: readonly BriefingItem[]
  readonly reading: readonly BriefingItem[]
  readonly attention: readonly BriefingAttention[]
  readonly note: string
  readonly model?: { readonly provider: string; readonly model: string }
  readonly usage?: { readonly inputTokens?: number; readonly outputTokens?: number }
  readonly cached?: boolean
  readonly sources: { readonly inbox: number; readonly todo: number; readonly notes: number }
}
/** One bounded failure on the page. */
interface Failure { readonly kind: FailureKind; readonly code?: string; readonly message?: string }
/** The clearing answer. */
interface ClearResult { readonly clearedAt: number }

/** A `YYYY-MM-DD` date in the local zone (the todo app's due-date format). */
function localDate(now: number): string {
  const date = new Date(now)
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function dayLabel(value: number, language: string): string {
  return new Intl.DateTimeFormat(language, { month: 'numeric', day: 'numeric' }).format(new Date(value))
}

/** When one notice happened, in the reader's language. */
function relativeLabel(at: number, now: number, language: string, t: HomeTranslate): string {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 1) return t('view.justNow')
  if (minutes < 60) return t('view.minutesAgo', { count: String(minutes) })
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return t('view.hoursAgo', { count: String(hours) })
  return dayLabel(at, language)
}

/** The localized label of one due date. */
function dueLabel(dueDate: string, today: string, language: string, t: HomeTranslate): string {
  if (dueDate === today) return t('view.dueToday')
  if (dueDate < today) return t('view.overdue')
  return dayLabel(Date.parse(`${dueDate}T00:00:00`), language)
}

/** The display name of one application, preferring the shell's registry. */
function appName(appId: ChangeAppId, t: HomeTranslate, applicationName?: (id: string) => string | undefined): string {
  const resolved = applicationName?.(appId)
  if (resolved !== undefined) return resolved
  if (appId === 'inbox') return t('view.inboxName')
  if (appId === 'todo') return t('view.todoName')
  return t('view.notesName')
}

/** The localized verb of one change. */
function changeVerb(kind: ChangeKind, t: HomeTranslate): string {
  if (kind === 'created') return t('view.changeCreated')
  if (kind === 'completed') return t('view.changeCompleted')
  return t('view.changeUpdated')
}

/** Strip the Markdown heading marker the notes list already hides. */
function displayTitle(title: string): string {
  return title.replace(/^#{1,6}\s+/u, '')
}

/** Join the optional pieces of one meta line, dropping the empty ones. */
function joinMeta(parts: ReadonlyArray<string | undefined>): string | undefined {
  const kept = parts.filter((part): part is string => part !== undefined && part !== '')
  return kept.length === 0 ? undefined : kept.join(' · ')
}

/** When one snapshot was read, in the reader's own clock. */
function timeLabel(value: number, language: string): string {
  return new Intl.DateTimeFormat(language, { timeStyle: 'short' }).format(new Date(value))
}

/** The localized reason of one card failure; the kind decides the words. */
function failureReason(failure: CardFailure | undefined, t: HomeTranslate): string {
  switch (failure?.kind) {
    case 'not-approved': return t('view.cardFailureNotApproved')
    case 'undeclared': return t('view.cardFailureUndeclared')
    case 'not-open':
    case 'caller-not-declared': return t('view.cardFailureClosed')
    case 'denied': return t('view.cardFailureDenied')
    case 'confirmation': return t('view.cardFailureConfirmation')
    case 'transport': return t('view.cardFailureTransport')
    default: return t('view.cardFailureOther')
  }
}

/** The localized reason of one briefing failure. */
function briefingReason(failure: Failure | undefined, t: HomeTranslate): string {
  const code = failure?.code
  if (code === 'app.capability-not-approved' || failure?.kind === 'not-approved') return t('view.briefingNotApproved')
  if (code === 'platform.model-unavailable' || code === 'app.model-unavailable') return t('view.briefingUnavailable')
  if (code === 'platform.model-limit-exceeded' || code === 'app.model-limit-exceeded') return t('view.briefingLimit')
  if (code === 'platform.model-invalid-output' || code === 'app.model-invalid-output') return t('view.briefingInvalid')
  if (code === 'platform.execution-failed' && /json|validate|structured/iu.test(failure?.message ?? '')) return t('view.briefingInvalid')
  if (failure?.kind === 'transport') return t('view.briefingTransport')
  return t('view.briefingFailed')
}

/** Whether a briefing failure is fixed by opening application management. */
function briefingNeedsSetup(failure: Failure | undefined): boolean {
  return failure?.kind === 'not-approved'
    || failure?.code === 'app.capability-not-approved'
    || failure?.code === 'platform.model-unavailable'
    || failure?.code === 'app.model-unavailable'
}

/** The failure one card renders; absent while the card is readable. */
interface CardFailureView {
  readonly kind: FailureKind
  readonly label: string
  readonly code?: string
  readonly message?: string
  readonly canRetry: boolean
}

/** Project the host's bounded failure onto the card's own copy and actions. */
function cardFailureView(card: { readonly available?: boolean; readonly failure?: CardFailure } | undefined, t: HomeTranslate): CardFailureView | undefined {
  if (card?.available !== false) return undefined
  const kind = card.failure?.kind ?? 'other'
  return {
    kind,
    label: failureReason({ kind }, t),
    ...(card.failure?.code === undefined ? {} : { code: card.failure.code }),
    ...(card.failure?.message === undefined ? {} : { message: card.failure.message }),
    // A missing/undeclared grant is not fixed by repeating the same read; the
    // card says what to fix instead of offering a retry that cannot succeed.
    canRetry: kind !== 'not-approved' && kind !== 'undeclared',
  }
}

/** The optional meta line of one card preview. */
function previewMeta(item: PreviewItem, today: string, language: string, t: HomeTranslate): string | undefined {
  if (item.dueDate !== undefined || item.priority !== undefined) {
    return joinMeta([
      item.dueDate === undefined ? undefined : dueLabel(item.dueDate, today, language, t),
      item.priority === undefined ? undefined : t('view.priorityShort', { priority: String(item.priority) }),
    ])
  }
  if (item.needRead === true) return joinMeta([t('view.needReadTag'), item.source, item.at === undefined ? undefined : dayLabel(item.at, language)])
  if (item.source !== undefined) return joinMeta([item.source, item.at === undefined ? undefined : dayLabel(item.at, language)])
  if (item.pinned === true) return joinMeta([t('view.pinned'), item.at === undefined ? undefined : dayLabel(item.at, language)])
  return item.at === undefined ? undefined : dayLabel(item.at, language)
}

/** One snapshot card: counts, an optional second line and a short preview. */
function Card(props: {
  readonly id: string
  readonly title: string
  readonly state: 'loading' | 'ready' | 'unavailable' | 'unread'
  readonly counts: string
  readonly secondary?: string
  readonly items: ReadonlyArray<{ readonly id: string; readonly title: string; readonly meta?: string }>
  readonly emptyText: string
  readonly unavailableText: string
  readonly unreadText: string
  readonly loadingText: string
  readonly onOpen: () => void
  readonly onOpenRecord: (id: string) => void
  readonly onRetry: () => void
  readonly openLabel: string
  readonly retryLabel: string
  readonly statusLabel: string
  readonly failure?: CardFailureView
  /** What a blocked (non-retryable) card tells the reader to do next. */
  readonly blockedHint: string
  readonly urgent?: string
}): ReactElement {
  const ready = props.state === 'ready'
  const titleId = `home-${props.id}-title`
  const countsId = `home-${props.id}-counts`
  return (
    <section className={css.card} data-home-card={props.id} data-home-card-state={props.state} aria-labelledby={titleId}>
      <h3 className={css.cardHeading} id={titleId}>
        <button type="button" className={css.cardHead} onClick={props.onOpen} data-home-card-open={props.id} aria-describedby={countsId}>
          <span className={css.cardTitle}>{props.title}</span>
          <span className={css.chevron} aria-hidden="true">›</span>
        </button>
      </h3>
      <span className={css.counts} id={countsId}>
        {props.state === 'loading' ? props.loadingText : props.state === 'unavailable' ? props.unavailableText : props.state === 'unread' ? props.unreadText : props.counts}
        {props.urgent === undefined ? null : <span className={css.overdue} data-home-todo-overdue> · {props.urgent}</span>}
      </span>
      {props.secondary === undefined ? null : <span className={css.secondary}>{props.secondary}</span>}
      {props.failure === undefined ? null : (
        <div className={css.cardFailure} data-home-card-failure={props.failure.kind}>
          <span className={css.cardFailureReason}>{props.failure.label}</span>
          {props.failure.canRetry ? null : <span className={css.cardHint}>{props.blockedHint}</span>}
          {props.failure.canRetry
            ? <button type="button" className={css.retry} onClick={props.onRetry} data-home-card-retry={props.id}>{props.retryLabel}</button>
            : null}
          {props.failure.code === undefined && props.failure.message === undefined
            ? null
            : (
              <details className={css.diagnostic} data-home-card-status={props.id}>
                <summary>{props.statusLabel}</summary>
                {props.failure.code === undefined ? null : <code>{props.failure.code}</code>}
                {props.failure.message === undefined ? null : <p>{props.failure.message}</p>}
              </details>
            )}
        </div>
      )}
      <span className={css.items}>
        {!ready ? null : props.items.length === 0
          ? <span className={css.muted}>{props.emptyText}</span>
          : props.items.map(item => (
            <button key={item.id} type="button" className={css.item} onClick={() => { props.onOpenRecord(item.id) }} data-home-item={item.id}>
              <span className={css.itemTitle}>{item.title}</span>
              {item.meta === undefined ? null : <span className={css.itemMeta}>{item.meta}</span>}
            </button>
          ))}
      </span>
      <footer className={css.cardFoot}>
        <button type="button" className={css.cardOpen} onClick={props.onOpen} data-home-card-footer-open={props.id}>{props.openLabel}</button>
      </footer>
    </section>
  )
}

/** One actionable list inside the briefing. */
function BriefingList(props: {
  readonly title: string
  readonly anchor: string
  readonly items: readonly BriefingItem[]
  readonly t: HomeTranslate
  readonly applicationName?: ((id: string) => string | undefined) | undefined
  readonly onOpen: (appId: ChangeAppId, id: string) => void
}): ReactElement | null {
  if (props.items.length === 0) return null
  return (
    <section className={css.briefingList} data-home-briefing-list={props.anchor}>
      <h3 className={css.briefingListTitle}>{props.title}</h3>
      <ul className={css.briefingItems}>
        {props.items.map(item => (
          <li key={`${item.appId}:${item.recordId}`}>
            <button type="button" className={css.briefingItem} onClick={() => { props.onOpen(item.appId, item.recordId) }} data-home-briefing-item={`${item.appId}:${item.recordId}`}>
              <span className={css.briefingItemTitle}>{item.title}</span>
              <span className={css.briefingItemReason}>{item.reason}</span>
              <span className={css.briefingItemApp}>{appName(item.appId, props.t, props.applicationName)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The registered page: bind the dictionary and render the dashboard. */
export function HomePage({ locale, ...props }: HomePageProps): ReactElement {
  const snapshot = useSyncExternalStore(
    useCallback((listener: () => void) => locale.subscribe(listener), [locale]),
    useCallback(() => locale.getSnapshot(), [locale]),
  )
  return <HomeView {...props} t={locale.bind(NS)} language={snapshot.active} />
}

/**
 * The home page: a daily briefing over a derived change feed and three status
 * cards. The cards and the feed are read on demand; the briefing is generated
 * only when the user asks for it.
 */
export function HomeView({ call, cancel, onChanged, navigation, pageContext, ui, viewport, applicationName, openManagement, t, language = 'zh' }: HomeViewProps & { language?: string }): ReactElement {
  const [overview, setOverview] = useState<Overview>()
  const [readFailure, setReadFailure] = useState<Failure>()
  const [overviewFailure, setOverviewFailure] = useState<Failure>()
  useViewportReport(viewport, 'overview', overview !== undefined || readFailure !== undefined)
  const [loaded, setLoaded] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [briefing, setBriefing] = useState<Briefing>()
  const [briefingFailure, setBriefingFailure] = useState<Failure>()
  const [generating, setGenerating] = useState(false)
  const [filter, setFilter] = useUiChoice<ChangeFilter>(ui, 'filter', ['all', 'inbox', 'todo', 'notes'], 'all')
  const [clearing, setClearing] = useState(false)
  const [clearError, setClearError] = useState<string>()
  const { notice, notify } = useNotice()
  const calls = usePendingCalls(call, cancel)
  const { confirm, dialog: confirmDialog } = useConfirm()
  const tRef = useRef(t)
  tRef.current = t
  // A page instance id is what lets a peer confirmation appear in this page.
  useEffect(() => pageContext.report({ label: tRef.current('app.name') }), [pageContext])
  const hasDataRef = useRef(false)
  // Every read takes the next ticket; a response that comes back after a newer
  // read started is dropped instead of overwriting the newer snapshot.
  const requestSeq = useRef(0)

  const load = useCallback(async () => {
    const seq = ++requestSeq.current
    setRefreshing(true)
    try {
      let outcome: CallOutcome
      try {
        outcome = await call('overview', {})
      } catch {
        if (seq !== requestSeq.current) return
        const failure: Failure = { kind: 'transport' }
        if (hasDataRef.current) setOverviewFailure(failure)
        else setReadFailure(failure)
        setLoaded(true)
        return
      }
      if (seq !== requestSeq.current) return
      const next = outcomeValue<Overview>(outcome)
      if (next === undefined) {
        const failure = outcomeFailure(outcome)
        const detail: Failure = {
          kind: failure.kind,
          ...(failure.code === undefined ? {} : { code: failure.code }),
          ...(failure.message === undefined ? {} : { message: failure.message }),
        }
        if (hasDataRef.current) setOverviewFailure(detail)
        else setReadFailure(detail)
        setLoaded(true)
        return
      }
      hasDataRef.current = true
      setOverview(next)
      if (next.briefing !== undefined) {
        setBriefing(next.briefing)
        setBriefingFailure(undefined)
      }
      setReadFailure(undefined)
      setOverviewFailure(undefined)
      setLoaded(true)
    } finally {
      if (seq === requestSeq.current) setRefreshing(false)
    }
  }, [call])

  useEffect(() => { void load() }, [load])
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => {
    const off = onChanged(() => {
      clearTimeout(reloadTimer.current)
      // A busy source pull publishes one event per source; coalesce the burst
      // into one overview read instead of one full peer fan-out per event.
      reloadTimer.current = setTimeout(() => { void load() }, 200)
    })
    return () => {
      off()
      clearTimeout(reloadTimer.current)
    }
  }, [load, onChanged])
  const retry = useCallback((): void => { void load() }, [load])

  const generateBriefing = useCallback(async (refresh = false): Promise<void> => {
    if (generating) return
    setGenerating(true)
    setBriefingFailure(undefined)
    try {
      const outcome = await calls.run('briefing', 'briefing', {
        language: language.startsWith('en') ? 'en' : 'zh',
        ...(refresh ? { refresh: true } : {}),
      })
      if (outcome.status === 'cancelled') {
        notify({ text: t('view.briefingCancelled'), anchor: { 'data-home-notice': '' } })
        return
      }
      const value = outcomeValue<Briefing>(outcome)
      if (value !== undefined) {
        setBriefing(value)
        setBriefingFailure(undefined)
        return
      }
      const failure = outcomeFailure(outcome)
      setBriefingFailure({
        kind: failure.kind,
        ...(failure.code === undefined ? {} : { code: failure.code }),
        ...(failure.message === undefined ? {} : { message: failure.message }),
      })
    } catch {
      setBriefingFailure({ kind: 'transport' })
    } finally {
      setGenerating(false)
    }
  }, [calls, generating, language, notify, t])

  const openRecord = useCallback((appId: ChangeAppId, id: string): void => {
    const kind = appId === 'todo' ? 'task' : appId === 'notes' ? 'note' : 'entry'
    navigation?.open({ appId, record: { appId, kind, id } })
  }, [navigation])

  const clearChanges = useCallback(async (): Promise<void> => {
    const approved = await confirm({
      title: tRef.current('view.clearChangesTitle'),
      body: tRef.current('view.clearChangesBody'),
      confirmLabel: tRef.current('view.clearChangesConfirm'),
      cancelLabel: tRef.current('view.cancel'),
    })
    if (!approved) return
    setClearing(true)
    setClearError(undefined)
    try {
      const outcome = await call('clearChanges', {})
      const value = outcomeValue<ClearResult>(outcome)
      if (value === undefined) {
        setClearError(tRef.current('view.clearChangesFailed'))
        return
      }
      setOverview(current => current === undefined
        ? current
        : ({
            ...current,
            changes: { ...current.changes, items: [], clearedAt: value.clearedAt },
          }))
      notify({ text: tRef.current('view.clearChangesDone'), anchor: { 'data-home-notice': '' } })
    } catch {
      setClearError(tRef.current('view.clearChangesFailed'))
    } finally {
      setClearing(false)
    }
  }, [call, confirm])

  const now = Date.now()
  const today = localDate(now)
  const inbox = overview?.inbox
  const todo = overview?.todo
  const notes = overview?.notes
  const changes = overview?.changes
  const weekly = overview?.weekly
  const cardState = (available: boolean | undefined): 'loading' | 'ready' | 'unavailable' | 'unread' => {
    if (!loaded) return 'loading'
    if (readFailure !== undefined && overview === undefined) return 'unread'
    if (overview === undefined) return overviewFailure !== undefined ? 'unread' : 'unavailable'
    return available === true ? 'ready' : 'unavailable'
  }
  const inboxCounts = inbox === undefined
    ? ''
    : t('view.inboxCounts', { needRead: String(inbox.needRead ?? 0), unread: String(inbox.unread ?? 0) })
  const todoCounts = todo === undefined
    ? ''
    : t('view.todoCounts', { open: String(todo.open ?? 0), today: String(todo.today ?? 0) })
  const notesCounts = notes === undefined ? '' : t('view.notesCounts', { total: String(notes.total ?? 0) })
  const inboxFailure = cardFailureView(inbox, t)
  const todoFailure = cardFailureView(todo, t)
  const notesFailure = cardFailureView(notes, t)

  const changesItems = changes?.items ?? []
  const counts = {
    all: changesItems.length,
    inbox: changesItems.filter(item => item.appId === 'inbox').length,
    todo: changesItems.filter(item => item.appId === 'todo').length,
    notes: changesItems.filter(item => item.appId === 'notes').length,
  }
  const visibleChanges = filter === 'all' ? changesItems : changesItems.filter(item => item.appId === filter)
  const filters: ReadonlyArray<{ readonly id: ChangeFilter; readonly label: string; readonly count: number }> = [
    { id: 'all', label: t('view.filterAll'), count: counts.all },
    { id: 'inbox', label: appName('inbox', t, applicationName), count: counts.inbox },
    { id: 'todo', label: appName('todo', t, applicationName), count: counts.todo },
    { id: 'notes', label: appName('notes', t, applicationName), count: counts.notes },
  ]

  /** The compact first-screen status: counts when readable, a short bounded state otherwise. */
  const quickValue = (state: 'loading' | 'ready' | 'unavailable' | 'unread', countText: string): string => {
    if (state === 'ready') return countText
    return state === 'loading' ? t('view.loading') : t('view.unavailable')
  }
  const quickItems = [
    { id: 'inbox', label: appName('inbox', t, applicationName), state: cardState(inbox?.available), countText: inboxCounts, failure: inboxFailure, open: () => { navigation?.open({ appId: 'inbox' }) } },
    { id: 'todo', label: appName('todo', t, applicationName), state: cardState(todo?.available), countText: todoCounts, failure: todoFailure, open: () => { navigation?.open({ appId: 'todo' }) } },
    { id: 'notes', label: appName('notes', t, applicationName), state: cardState(notes?.available), countText: notesCounts, failure: notesFailure, open: () => { navigation?.open({ appId: 'notes' }) } },
  ]

  const briefingState: 'idle' | 'generating' | 'failed' | 'ready' = generating
    ? 'generating'
    : briefingFailure !== undefined ? 'failed' : briefing !== undefined ? 'ready' : 'idle'
  const briefingEmpty = briefing !== undefined && briefing.format !== 'text'
    && briefing.focus.length === 0 && briefing.reading.length === 0 && briefing.attention.length === 0

  const pageFailure = (failure: Failure, kind: 'read' | 'overview'): ReactElement => (
    <div
      className={css.pageFailure}
      role="alert"
      data-home-read-failure={kind === 'read' ? failure.kind : undefined}
      data-home-overview-failure={kind === 'overview' ? failure.kind : undefined}
    >
      <span>{t('view.readFailed')}</span>
      <button
        type="button"
        className={css.retry}
        onClick={() => { void load() }}
        data-home-read-retry={kind === 'read' ? '' : undefined}
        data-home-overview-retry={kind === 'overview' ? '' : undefined}
      >
        {t('view.retry')}
      </button>
      {failure.code === undefined && failure.message === undefined ? null : (
        <details className={css.diagnostic}>
          <summary>{t('view.diagnostic')}</summary>
          {failure.code === undefined ? null : <code>{failure.code}</code>}
          {failure.message === undefined ? null : <p>{failure.message}</p>}
        </details>
      )}
    </div>
  )

  return (
    <div className={css.page} data-home-page>
      <header className={css.head}>
        <div className={css.headMain}>
          <h1 className={css.title}>{t('view.overview')}</h1>
          <span className={css.meta}>{new Intl.DateTimeFormat(language, { dateStyle: 'full' }).format(new Date(now))}</span>
        </div>
        <div className={css.tools} data-home-tools>
          {overview === undefined ? null : (
            <time className={css.meta} dateTime={new Date(overview.generatedAt).toISOString()} data-home-updated>
              {t('view.updatedAt', { time: timeLabel(overview.generatedAt, language) })}
            </time>
          )}
          <button type="button" className={css.refreshButton} onClick={() => { void load() }} disabled={refreshing} aria-busy={refreshing} data-home-refresh>
            {refreshing ? t('view.refreshing') : t('view.refresh')}
          </button>
        </div>
      </header>
      {readFailure !== undefined && overview === undefined
        ? pageFailure(readFailure, 'read')
        : (
          <>
            {overviewFailure === undefined ? null : pageFailure(overviewFailure, 'overview')}
            <div className={css.layout}>
              <div className={css.main}>
                <section className={css.briefing} data-home-briefing data-home-briefing-state={briefingState} aria-labelledby="home-briefing-title" aria-busy={generating}>
                  <div className={css.briefingHead}>
                    <div className={css.briefingHeadMain}>
                      <h2 className={css.briefingTitle} id="home-briefing-title">{t('view.briefing')}</h2>
                      {briefing === undefined ? null : (
                        <span className={css.meta} data-home-briefing-generated>
                          {t('view.briefingGeneratedAt', { time: timeLabel(briefing.generatedAt, language) })}
                          {briefing.cached === true ? ` · ${t('view.briefingCached')}` : ''}
                        </span>
                      )}
                    </div>
                    {briefing !== undefined ? (
                      <button type="button" className={css.briefingRegenerate} onClick={() => { void generateBriefing(true) }} disabled={generating} data-home-briefing-regenerate>
                        {t('view.briefingRegenerate')}
                      </button>
                    ) : null}
                  </div>
                  {briefingState === 'idle' ? (
                    <div className={css.briefingBody} data-home-briefing-idle>
                      <p className={css.briefingIntro}>{t('view.briefingIdle')}</p>
                      <p className={css.briefingPrivacy}>{t('view.briefingPrivacy')}</p>
                      <button type="button" className={css.briefingGenerate} onClick={() => { void generateBriefing() }} disabled={generating} data-home-briefing-generate>
                        {t('view.briefingGenerate')}
                      </button>
                    </div>
                  ) : null}
                  {briefingState === 'generating' ? (
                    <div className={css.briefingLoadingRow}>
                      <p className={css.briefingLoading} role="status" data-home-briefing-loading>{t('view.briefingGenerating')}</p>
                      <button type="button" className={css.briefingGenerate} onClick={() => { calls.cancel('briefing') }} data-home-briefing-cancel>{t('view.cancel')}</button>
                    </div>
                  ) : null}
                  {briefingState === 'failed' && briefingFailure !== undefined ? (
                    <div className={css.briefingFailure} data-home-briefing-failure={briefingFailure?.kind ?? 'other'} role="alert">
                      <p>{briefingReason(briefingFailure, t)}</p>
                      <div className={css.briefingFailureActions}>
                        {briefingNeedsSetup(briefingFailure)
                          ? <button type="button" className={css.briefingGenerate} onClick={() => { openManagement('permissions') }} data-home-briefing-manage>{t('view.openManagement')}</button>
                          : <button type="button" className={css.briefingGenerate} onClick={() => { void generateBriefing(briefing !== undefined) }} disabled={generating} data-home-briefing-retry>{t('view.retry')}</button>}
                        {briefingFailure?.code === undefined && briefingFailure?.message === undefined ? null : (
                          <details className={css.diagnostic}>
                            <summary>{t('view.diagnostic')}</summary>
                            {briefingFailure.code === undefined ? null : <code>{briefingFailure.code}</code>}
                            {briefingFailure.message === undefined ? null : <p>{briefingFailure.message}</p>}
                          </details>
                        )}
                      </div>
                    </div>
                  ) : null}
                  {briefing !== undefined ? (
                    <div className={css.briefingBody} data-home-briefing-ready>
                      {briefing.format === 'text' ? (
                        <p className={css.briefingTextHint} data-home-briefing-text>{t('view.briefingText')}</p>
                      ) : null}
                      {briefing.stale === true ? (
                        <p className={css.briefingStale} data-home-briefing-stale>{t('view.briefingStale')}</p>
                      ) : null}
                      {briefingEmpty ? (
                        <p className={css.muted} data-home-briefing-empty>{t('view.briefingEmpty')}</p>
                      ) : (
                        <div className={css.briefingLists}>
                          <BriefingList title={t('view.briefingFocus')} anchor="focus" items={briefing.focus} t={t} applicationName={applicationName} onOpen={openRecord} />
                          <BriefingList title={t('view.briefingReading')} anchor="reading" items={briefing.reading} t={t} applicationName={applicationName} onOpen={openRecord} />
                          {briefing.attention.length === 0 ? null : (
                            <section className={css.briefingList} data-home-briefing-attention>
                              <h3 className={css.briefingListTitle}>{t('view.briefingAttention')}</h3>
                              <ul className={css.briefingItems}>
                                {briefing.attention.map(item => (
                                  <li key={`${item.title}:${item.reason}`} className={css.briefingAttentionItem}>
                                    <span className={css.briefingItemTitle}>{item.title}</span>
                                    <span className={css.briefingItemReason}>{item.reason}</span>
                                  </li>
                                ))}
                              </ul>
                            </section>
                          )}
                        </div>
                      )}
                      {briefing.note === '' ? null : <p className={css.briefingNote} data-home-briefing-note>{briefing.note}</p>}
                      <p className={css.briefingSources}>
                        {t('view.briefingSources', {
                          inbox: String(briefing.sources.inbox),
                          todo: String(briefing.sources.todo),
                          notes: String(briefing.sources.notes),
                        })}
                      </p>
                    </div>
                  ) : null}
                </section>

                <section className={css.quickStatus} data-home-quick-status aria-label={t('view.quickStatus')}>
                  {quickItems.map(item => {
                    const value = quickValue(item.state, item.countText)
                    const reason = item.failure?.label
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={css.quickStat}
                        onClick={item.open}
                        title={reason ?? value}
                        aria-label={reason === undefined ? `${item.label}：${value}` : `${item.label}：${value}。${reason}`}
                        data-home-quick-stat={item.id}
                        data-home-quick-stat-state={item.state}
                      >
                        <span className={css.quickStatName}>{item.label}</span>
                        <span className={css.quickStatValue}>{value}</span>
                      </button>
                    )
                  })}
                </section>

                <section className={css.changes} data-home-changes aria-labelledby="home-changes-title">
                  <div className={css.sectionHead}>
                    <h2 className={css.sectionTitle} id="home-changes-title">{t('view.changes')}</h2>
                    <div className={css.filters} role="group" aria-label={t('view.filterLabel')} data-home-filters>
                      {filters.map(item => (
                        <button
                          key={item.id}
                          type="button"
                          className={css.filter}
                          aria-pressed={filter === item.id}
                          onClick={() => { setFilter(item.id) }}
                          data-home-filter={item.id}
                        >
                          {item.label}
                          <span className={css.filterCount}>{item.count}</span>
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      className={css.clearButton}
                      onClick={() => { void clearChanges() }}
                      disabled={clearing || changesItems.length === 0}
                      aria-busy={clearing}
                      data-home-changes-clear
                    >
                      {clearing ? t('view.clearing') : t('view.clearChanges')}
                    </button>
                  </div>
                  {clearError === undefined ? null : <p className={css.inlineError} role="alert" data-home-changes-error>{clearError}</p>}
                  {!loaded ? (
                    <p className={css.muted} data-home-changes-loading>{t('view.loading')}</p>
                  ) : visibleChanges.length === 0 ? (
                    <p className={css.muted} data-home-changes-empty>
                      {changesItems.length === 0 ? t('view.changesEmpty') : t('view.changesEmptyFiltered')}
                    </p>
                  ) : (
                    <ul className={css.changeList}>
                      {visibleChanges.map(item => {
                        const meta = joinMeta([
                          item.source,
                          item.count === undefined || item.count <= 1 || item.more === true ? undefined : t('view.changeBatch', { count: String(item.count) }),
                          item.more === true ? t('view.changeBatchMore', { count: String(item.count ?? 1) }) : undefined,
                          item.sourceTotal === undefined || item.sourceTotal <= (item.count ?? 1) ? undefined : t('view.changeSourceTotal', { total: String(item.sourceTotal) }),
                          item.dueDate === undefined ? undefined : dueLabel(item.dueDate, today, language, t),
                          item.priority === undefined ? undefined : t('view.priorityShort', { priority: String(item.priority) }),
                          item.tags === undefined || item.tags.length === 0 ? undefined : item.tags.slice(0, 3).map(tag => `#${tag}`).join(' '),
                          item.pinned === true ? t('view.pinned') : undefined,
                        ])
                        return (
                          <li key={`${item.appId}:${item.id}`}>
                            <button type="button" className={css.changeRow} onClick={() => { openRecord(item.appId, item.id) }} data-home-change-row={`${item.appId}:${item.id}`}>
                              <span className={css.changeBody}>
                                <span className={css.changeLine}>
                                  <span className={css.changeApp}>{appName(item.appId, t, applicationName)}</span>
                                  <span className={css.changeVerb}>{changeVerb(item.kind, t)}</span>
                                  <span className={css.changeTitle}>{displayTitle(item.title)}</span>
                                </span>
                                {meta === undefined ? null : <span className={css.changeMeta}>{meta}</span>}
                              </span>
                              <span className={css.meta}>{relativeLabel(item.at, now, language, t)}</span>
                            </button>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                  {changes !== undefined && changes.clearedAt > 0
                    ? <p className={css.changeFoot}>{t('view.changesClearedAt', { time: timeLabel(changes.clearedAt, language) })}</p>
                    : null}
                </section>
              </div>

              <aside className={css.side}>
                {weekly === undefined ? null : (
                  <section className={css.weekly} data-home-weekly aria-label={t('view.weekly')}>
                    <h2 className={css.weeklyTitle}>{t('view.weekly')}</h2>
                    <div className={css.weeklyStat}>
                      <span className={css.weeklyValue}>{weekly.completedTasks}</span>
                      <span className={css.weeklyLabel}>{t('view.weeklyCompleted')}</span>
                    </div>
                    <div className={css.weeklyStat}>
                      <span className={css.weeklyValue}>{weekly.createdNotes}</span>
                      <span className={css.weeklyLabel}>{t('view.weeklyNotes')}</span>
                    </div>
                  </section>
                )}
                <div className={css.cards} data-home-grid>
                  <Card
                    id="inbox"
                    title={appName('inbox', t, applicationName)}
                    state={cardState(inbox?.available)}
                    counts={inboxCounts}
                    blockedHint={t('view.cardBlockedHint')}
                    {...(inboxFailure === undefined ? {} : { failure: inboxFailure })}
                    {...(inbox?.saved !== undefined && inbox.saved > 0 ? { secondary: t('view.inboxSaved', { saved: String(inbox.saved) }) } : {})}
                    items={(inbox?.recent ?? []).map(item => ({ id: item.id, title: item.title, ...(previewMeta(item, today, language, t) === undefined ? {} : { meta: previewMeta(item, today, language, t) as string }) }))}
                    emptyText={t('view.empty')}
                    unavailableText={t('view.unavailable')}
                    unreadText={t('view.notRead')}
                    loadingText={t('view.loading')}
                    onOpen={() => { navigation?.open({ appId: 'inbox' }) }}
                    onOpenRecord={(id) => { navigation?.open({ appId: 'inbox', record: { appId: 'inbox', kind: 'entry', id } }) }}
                    onRetry={retry}
                    openLabel={t('view.open')}
                    retryLabel={t('view.retry')}
                    statusLabel={t('view.cardStatus')}
                  />
                  <Card
                    id="todo"
                    title={appName('todo', t, applicationName)}
                    state={cardState(todo?.available)}
                    counts={todoCounts}
                    blockedHint={t('view.cardBlockedHint')}
                    {...(todoFailure === undefined ? {} : { failure: todoFailure })}
                    {...(todo?.available === true && todo.overdue !== undefined && todo.overdue > 0 ? { urgent: t('view.todoOverdue', { overdue: String(todo.overdue) }) } : {})}
                    items={(todo?.recent ?? []).map(item => ({ id: item.id, title: item.title, ...(previewMeta(item, today, language, t) === undefined ? {} : { meta: previewMeta(item, today, language, t) as string }) }))}
                    emptyText={t('view.empty')}
                    unavailableText={t('view.unavailable')}
                    unreadText={t('view.notRead')}
                    loadingText={t('view.loading')}
                    onOpen={() => { navigation?.open({ appId: 'todo' }) }}
                    onOpenRecord={(id) => { navigation?.open({ appId: 'todo', record: { appId: 'todo', kind: 'task', id } }) }}
                    onRetry={retry}
                    openLabel={t('view.open')}
                    retryLabel={t('view.retry')}
                    statusLabel={t('view.cardStatus')}
                  />
                  <Card
                    id="notes"
                    title={appName('notes', t, applicationName)}
                    state={cardState(notes?.available)}
                    counts={notesCounts}
                    blockedHint={t('view.cardBlockedHint')}
                    {...(notesFailure === undefined ? {} : { failure: notesFailure })}
                    items={(notes?.recent ?? []).map(item => ({ id: item.id, title: displayTitle(item.title), ...(previewMeta(item, today, language, t) === undefined ? {} : { meta: previewMeta(item, today, language, t) as string }) }))}
                    emptyText={t('view.empty')}
                    unavailableText={t('view.unavailable')}
                    unreadText={t('view.notRead')}
                    loadingText={t('view.loading')}
                    onOpen={() => { navigation?.open({ appId: 'notes' }) }}
                    onOpenRecord={(id) => { navigation?.open({ appId: 'notes', record: { appId: 'notes', kind: 'note', id } }) }}
                    onRetry={retry}
                    openLabel={t('view.open')}
                    retryLabel={t('view.retry')}
                    statusLabel={t('view.cardStatus')}
                  />
                </div>
              </aside>
            </div>
          </>
        )}
      {confirmDialog}
      <NoticeLayer items={notice === undefined ? [] : [notice]} label={t('view.notices')} />
    </div>
  )
}
