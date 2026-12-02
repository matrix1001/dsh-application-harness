import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { type ApplicationViewProps } from '@matrix1001/dsh-application-harness-client-applications/client'
import { EmptyState, LocalFailure, NoticeLayer, ReadFailure, TabBar, failureKindOf, hasAppCode, outcomeFailure, outcomeMessage, outcomeValue, safeHrefForExternal, renderMarkdown, useConfirm, useNotice, usePageEscape, useScrollMemory, useUiChoice, useUiField, type FailureDetail, type FailureKind } from '@matrix1001/dsh-application-harness-client-chrome'
import { ObjectReference } from '@matrix1001/dsh-application-harness-client-object-reference'
import { Button, FenceCodeBlock, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconEllipsisOutlineRegular, IconQueueOutlineRegular, Menu, MenuItemButton, Modal } from '@matrix1001/dsh-application-harness-client-chrome'
import { NS } from './locales.ts'
import css from './InboxView.module.css'

/** The translate face this page needs. */
export type InboxTranslate = TranslateNS<'inbox'>

/** The props of the registered page. */
export interface InboxPageProps extends ApplicationViewProps { locale: LocaleRuntime }

/** The props of the page body. */
export interface InboxViewProps extends ApplicationViewProps { t: InboxTranslate }

type Tab = 'inbox' | 'saved' | 'sources'
type Filter = 'all' | 'need' | 'unread'
type Layout = 'source' | 'time'
type DialogKind = 'link' | 'source' | 'sourceEdit' | 'opml' | 'settings'
/** Which one of the empty states the list shows. */
type EmptyKind = 'first' | 'ready' | 'paused' | 'filtered' | 'search' | 'saved'

interface Entry {
  id: string
  sourceId?: string
  sourceKind: string
  externalId: string
  url: string
  title: string
  summary: string
  content: string
  publishedAt?: number
  fetchedAt: number
  readAt?: number
  seenAt?: number
  /** Effective in list summaries; absent in the full getEntry answer. */
  needRead?: boolean
  /** The stored per-entry override; absent means "follow the source". */
  needReadOverride?: boolean
  favorite: boolean
  taskId?: string
  noteId?: string
}

/** A page-local entry patch: `null` removes an optional read stamp. */
type EntryPatch = Partial<Omit<Entry, 'readAt' | 'seenAt'>> & {
  readonly readAt?: number | null
  readonly seenAt?: number | null
}

/** How one stored cross-application reference currently reads. */
type LinkState = 'alive' | 'missing' | 'unknown'
interface LinkInfo { state: LinkState; title?: string }
/** One reference as the page's resolve face expects it. */
type ObjectRefValue = Parameters<NonNullable<ApplicationViewProps['resolveObject']>>[0]

interface Source {
  id: string
  kind: string
  name: string
  url: string
  enabled: boolean
  needRead: boolean
  intervalMs: number
  repo?: string
  removed: boolean
  lastCheckedAt?: number
  lastSuccessAt?: number
  lastError?: string
  version: number
  entryCount: number
  unreadCount: number
  needReadCount: number
  latestAt?: number
}

interface Settings {
  retentionDays: number
  maxEntries: number
  maxBytes: number
  githubRefreshMs: number
  feedRefreshMs: number
}

interface Counts { unread: number; needRead: number; unseen: number; saved: number; all: number }
interface ListResult { entries: Entry[]; total: number; filteredUnread?: number; filteredNeedRead?: number; counts: Counts }
interface Group {
  sourceId?: string
  name: string
  kind: string
  removed: boolean
  enabled: boolean
  total: number
  unread: number
  needRead: number
  latestAt: number
  entries: Entry[]
  hasMore: boolean
}
interface GroupsResult { groups: Group[]; total: number; filteredUnread?: number; filteredNeedRead?: number; totalGroups: number; counts: Counts }
interface SourcesResult { sources: Source[]; health: { total: number; ok: number; error: number; paused: number } }
/** The loaded list page(s) kept in view state, so a remount restores the content the reader left. */
interface ListSnapshot { key: string; entries: Entry[]; groups: Group[] }

type Outcome = Awaited<ReturnType<ApplicationViewProps['call']>>

function plainSummary(text: string): string {
  return text
    .replace(/^#{1,6}\s+/gmu, '')
    .replace(/\*\*|__|`|~~/gu, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim()
}
function permissionRefusal(outcome: Outcome): boolean {
  return outcome.status === 'failed' && hasAppCode(outcome, 'capability-not-approved')
}
function errorText(outcome: Outcome, fallback: string, t: InboxTranslate): string {
  return permissionRefusal(outcome) ? t('view.saveNoPermission') : (outcomeMessage(outcome) ?? fallback)
}

function when(value: number | undefined, locale: string): string {
  if (value === undefined) return '—'
  const date = new Date(value)
  const sameYear = date.getFullYear() === new Date().getFullYear()
  return new Intl.DateTimeFormat(locale, {
    ...(sameYear ? {} : { year: 'numeric' }),
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

/** The host of one source URL, used when a stored name is only an auto-generated number. */
function hostOfUrl(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

/** A source's display name; an empty name falls back to its host. */
function displaySourceName(source: Source): string {
  return source.name === '' ? hostOfUrl(source.url) : source.name
}

/** The stable key one source group uses in the page's view state. */
function groupKeyOf(group: Group): string {
  return group.sourceId ?? 'manual'
}

/**
 * Whether one entry still belongs to the list of the given tab and filter.
 * Writes never change the source-kind or search filters, so only these facts
 * decide whether a written entry has to leave the visible list.
 * @param target - the entry after the write.
 * @param tab - the active tab.
 * @param filter - the active filter chip.
 * @returns whether the entry still matches.
 */
function entryMatchesView(target: Pick<Entry, 'favorite' | 'readAt'>, tab: Tab, filter: Filter): boolean {
  if (tab === 'saved' && !target.favorite) return false
  if (filter === 'unread' && target.readAt !== undefined) return false
  return true
}

/** The registered page: bind the dictionary and render the inbox body. */
export function InboxPage({ locale, ...props }: InboxPageProps) {
  const snapshot = useSyncExternalStore(
    useCallback((listener: () => void) => locale.subscribe(listener), [locale]),
    useCallback(() => locale.getSnapshot(), [locale]),
  )
  return <InboxView {...props} t={locale.bind(NS)} language={snapshot.active} />
}

/** The inbox page: inbox / saved / sources, a reader and the small management dialogs. */
export function InboxView({ call, running, onChanged, pageContext, registerLeaveGuard, route, ui, t, language = 'zh', navigation, resolveObject, openManagement }: InboxViewProps & { language?: string }) {
  const [tab, setTab] = useUiChoice<Tab>(ui, 'tab', ['inbox', 'saved', 'sources'], 'inbox')
  const [filter, setFilter] = useUiChoice<Filter>(ui, 'filter', ['all', 'need', 'unread'], 'all')
  const [layout, setLayout] = useUiChoice<Layout>(ui, 'layout', ['source', 'time'], 'source')
  const [sourceFilter, setSourceFilter] = useUiField<string>(ui, 'sourceFilter', '', (value): value is string => typeof value === 'string')
  const [collapsedGroups, setCollapsedGroups] = useUiField<Record<string, boolean>>(ui, 'collapsedGroups', {}, (value): value is Record<string, boolean> => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
    return Object.values(value).every(item => typeof item === 'boolean')
  })
  const [kind, setKind] = useUiField<string>(ui, 'kind', '', (value): value is string => typeof value === 'string')
  const [query, setQuery] = useUiField<string>(ui, 'query', '', (value): value is string => typeof value === 'string')
  const [search, setSearch] = useState(query)
  const listKey = useMemo(() => JSON.stringify({ tab, filter, layout, kind, sourceFilter, search: search.trim() }), [tab, filter, layout, kind, sourceFilter, search])
  const [listSnapshot, setListSnapshot] = useUiField<ListSnapshot>(ui, 'listSnapshot', { key: '', entries: [], groups: [] }, (value): value is ListSnapshot => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
    const snapshot = value as Partial<ListSnapshot>
    return typeof snapshot.key === 'string' && Array.isArray(snapshot.entries) && Array.isArray(snapshot.groups)
  })
  const snapshotMatch = listSnapshot.key === listKey
  const listSnapshotRef = useRef(listSnapshot)
  listSnapshotRef.current = listSnapshot
  const listKeyRef = useRef(listKey)
  listKeyRef.current = listKey
  const [entries, setEntries] = useState<Entry[]>(() => snapshotMatch ? listSnapshot.entries : [])
  const [groups, setGroups] = useState<Group[]>(() => snapshotMatch ? listSnapshot.groups : [])
  const [entriesLoaded, setEntriesLoaded] = useState(snapshotMatch)
  const [sourcesLoaded, setSourcesLoaded] = useState(false)
  const [readFailure, setReadFailure] = useState<{ readonly kind: FailureKind } & FailureDetail>()
  const [listFailure, setListFailure] = useState<FailureDetail>()
  const entriesLoadedRef = useRef(false)
  entriesLoadedRef.current = entriesLoaded
  const entriesRef = useRef<Entry[]>([])
  entriesRef.current = entries
  const setListSnapshotRef = useRef(setListSnapshot)
  setListSnapshotRef.current = setListSnapshot
  useEffect(() => {
    if (!entriesLoaded) return
    setListSnapshotRef.current({ key: listKey, entries, groups })
  }, [entries, groups, entriesLoaded, listKey])
  const [total, setTotal] = useState(0)
  const [filteredUnread, setFilteredUnread] = useState(0)
  const [filteredNeedRead, setFilteredNeedRead] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadingGroup, setLoadingGroup] = useState<string>()
  const requestEpoch = useRef(0)
  const [counts, setCounts] = useState<Counts>({ unread: 0, needRead: 0, unseen: 0, saved: 0, all: 0 })
  // The open record belongs to the page's view state: the shell unmounts the
  // page when the center column moves to a conversation (or another panel), so
  // a component-local selection would close the reader on the way back. The
  // store outlives the mount; the effect below re-reads the entry.
  const [selected, setSelected] = useUiField<string | undefined>(ui, 'selected', undefined, (value): value is string | undefined => value === undefined || typeof value === 'string')
  const readerRef = useRef<HTMLElement>(null)
  const listRef = useRef<HTMLElement>(null)
  const rowsRef = useRef<HTMLDivElement>(null)
  const sourcesRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLDivElement>(null)
  useScrollMemory(rowsRef, {
    key: `inbox:${tab}:${layout}:${filter}:${kind}:${sourceFilter}:${search.trim()}`,
    ready: entriesLoaded,
  })
  useScrollMemory(sourcesRef, { key: tab === 'sources' ? 'inbox:sources' : undefined, ready: sourcesLoaded })
  const rowRefs = useRef(new Map<string, HTMLButtonElement>())
  /** The next successful first open asks for focus in the reader. */
  const focusReader = useRef(false)
  /** The list row a reader close should return focus to. */
  const returnFocus = useRef<string | undefined>(undefined)
  const [groupMenu, setGroupMenu] = useState<string>()
  const [sourceMenu, setSourceMenu] = useState<string>()
  const searchActive = search.trim() !== ''
  const grouped = tab === 'inbox' && layout === 'source' && !searchActive
  const allCollapsed = groups.length > 0 && groups.every(group => collapsedGroups[groupKeyOf(group)] === true)
  /** The latest tab/filter/layout, for write handlers that reconcile the list. */
  const viewRef = useRef({ tab, filter, grouped })
  viewRef.current = { tab, filter, grouped }
  const [entry, setEntry] = useState<Entry>()
  // The detail pane scrolls itself; its position belongs to the open entry, so
  // switching to a conversation and back lands on the same passage.
  useScrollMemory(readerRef, {
    key: selected === undefined ? undefined : `inbox:reader:${selected}`,
    ready: entry !== undefined,
  })
  const [readerError, setReaderError] = useState<string>()
  const [sources, setSources] = useState<Source[]>([])
  const [health, setHealth] = useState({ total: 0, ok: 0, error: 0, paused: 0 })
  const [settings, setSettings] = useState<Settings>()
  const [settingsDraft, setSettingsDraft] = useState<Settings>()
  const [settingsError, setSettingsError] = useState<string>()
  const [error, setError] = useState<string>()
  const [sourceError, setSourceError] = useState<string>()
  const [sourceReadFailure, setSourceReadFailure] = useState<{ readonly kind: FailureKind } & FailureDetail>()
  const sourcesReadOnce = useRef(false)
  const [permissionDenied, setPermissionDenied] = useState(false)
  const { notice, notify, dismiss } = useNotice()
  const toast = useCallback((text: string): void => {
    notify({ text, anchor: { 'data-inbox-notice': '' } })
  }, [notify])
  const [taskLink, setTaskLink] = useState<LinkInfo>()
  const [noteLink, setNoteLink] = useState<LinkInfo>()
  const [linking, setLinking] = useState(false)
  const linkTicket = useRef(0)
  const entryRef = useRef<Entry | undefined>(undefined)
  entryRef.current = entry
  const [dialog, setDialog] = useState<DialogKind>()
  const closeDialog = useCallback(() => { setDialog(undefined); setSettingsDraft(undefined) }, [])
  const dialogTitle = dialog === undefined
    ? undefined
    : dialog === 'link' ? t('view.addLinkTitle')
      : dialog === 'source' ? t('view.addSourceTitle')
        : dialog === 'sourceEdit' ? t('view.editSourceTitle')
          : dialog === 'opml' ? t('view.opmlTitle')
            : t('view.settings')
  const [draft, setDraft] = useState({ url: '', title: '', kind: 'rss', name: '', repo: '', interval: '', opml: '', needRead: true })
  const [dialogError, setDialogError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [removeTarget, setRemoveTarget] = useState<Source>()
  const [editTarget, setEditTarget] = useState<Source>()
  const [editDraft, setEditDraft] = useState({ name: '', interval: '', needRead: true })
  const { confirm, dialog: confirmDialog } = useConfirm()
  const tRef = useRef(t)
  tRef.current = t
  const contextRef = useRef(pageContext)
  contextRef.current = pageContext

  interface ListOverrides {
    tab?: Tab
    filter?: Filter
    kind?: string
    search?: string
    sourceFilter?: string
    layout?: Layout
  }

  const listArgs = useCallback((overrides: ListOverrides = {}) => {
    const nextTab = overrides.tab ?? tab
    const nextFilter = overrides.filter ?? filter
    const nextKind = overrides.kind ?? kind
    const nextSearch = overrides.search ?? search
    const nextSource = overrides.sourceFilter ?? sourceFilter
    const args: Record<string, unknown> = { view: nextTab === 'saved' ? 'saved' : 'inbox' }
    if (nextFilter === 'need') args.needRead = true
    if (nextFilter === 'unread') args.unread = true
    if (nextSource === 'manual') args.kind = 'manual'
    else {
      if (nextSource.startsWith('source:')) {
        const sourceId = nextSource.slice('source:'.length)
        if (sourceId !== '') args.sourceId = sourceId
      }
      if (nextKind !== '') args.kind = nextKind
    }
    if (nextSearch.trim() !== '') args.search = nextSearch.trim()
    return args
  }, [tab, filter, kind, search, sourceFilter])

  const usesGroups = useCallback((overrides: ListOverrides = {}): boolean => {
    const nextTab = overrides.tab ?? tab
    const nextLayout = overrides.layout ?? layout
    const nextSearch = overrides.search ?? search
    return nextTab === 'inbox' && nextLayout === 'source' && nextSearch.trim() === ''
  }, [tab, layout, search])

  const loadCurrent = useCallback(async (overrides: ListOverrides = {}, append = false) => {
    const useGroups = usesGroups(overrides)
    const restoringSnapshot = listSnapshotRef.current.key === listKeyRef.current
    const request: Record<string, unknown> = listArgs(overrides)
    if (useGroups) request.perGroup = 5
    else if (append) request.offset = entriesRef.current.length
    else if (restoringSnapshot && listSnapshotRef.current.entries.length > 50) {
      // Re-read the whole page the reader had loaded, not just the first 50:
      // otherwise the restored position would clamp to a shorter list.
      request.limit = Math.min(200, listSnapshotRef.current.entries.length)
    }
    const epoch = ++requestEpoch.current
    const outcome = await call(useGroups ? 'listGroups' : 'listEntries', request as never)
    if (epoch !== requestEpoch.current) return
    const failure = outcomeFailure(outcome)
    const result = outcomeValue<ListResult | GroupsResult>(outcome)
    if (result === undefined) {
      // A refresh that cannot answer keeps the entries already read: the list
      // only becomes a ReadFailure when this page has never loaded entries.
      // The stale list gets its own local failure line with a retry.
      if (entriesLoadedRef.current) {
        setListFailure(failure)
        return
      }
      setReadFailure(failure)
      setError(undefined)
      return
    }
    if (useGroups) {
      const groupedResult = result as GroupsResult
      if (!Array.isArray(groupedResult.groups)) {
        if (entriesLoadedRef.current) setListFailure({ message: 'inbox: listGroups returned no groups' })
        else setReadFailure({ kind: 'other', message: 'inbox: listGroups returned no groups' })
        return
      }
      let groupsToSet = groupedResult.groups
      if (restoringSnapshot) {
        const restored = new Map(listSnapshotRef.current.groups.map(group => [groupKeyOf(group), group.entries.length]))
        const extras = await Promise.all(groupsToSet.map(async (group) => {
          const wanted = restored.get(groupKeyOf(group)) ?? 0
          const missing = wanted - group.entries.length
          if (missing <= 0) return undefined
          const extraRequest: Record<string, unknown> = {
            view: tab === 'saved' ? 'saved' : 'inbox',
            offset: group.entries.length,
            limit: Math.min(200, missing),
          }
          if (group.sourceId === undefined) extraRequest.kind = 'manual'
          else extraRequest.sourceId = group.sourceId
          if (filter === 'unread') extraRequest.unread = true
          if (filter === 'need') extraRequest.needRead = true
          const extraOutcome = await call('listEntries', extraRequest as never)
          /* v8 ignore next -- a newer list read owns the result */
          if (epoch !== requestEpoch.current) return undefined
          const extra = outcomeValue<ListResult>(extraOutcome)
          /* v8 ignore next -- a failed extra page keeps the already loaded group */
          if (extra === undefined) return undefined
          return { key: groupKeyOf(group), entries: extra.entries }
        }))
        /* v8 ignore next -- the batch belongs to a newer list read */
        if (epoch !== requestEpoch.current) return
        groupsToSet = groupsToSet.map((group) => {
          const extra = extras.find(item => item?.key === groupKeyOf(group))
          if (extra === undefined) return group
          const known = new Set(group.entries.map(entry => entry.id))
          const entries = [...group.entries, ...extra.entries.filter(entry => !known.has(entry.id))]
          return { ...group, entries, hasMore: entries.length < group.total }
        })
      }
      setGroups(groupsToSet)
      setEntries([])
      setTotal(groupedResult.total)
      setFilteredUnread(groupedResult.filteredUnread ?? groupedResult.groups.reduce((sum, group) => sum + group.unread, 0))
      setFilteredNeedRead(groupedResult.filteredNeedRead ?? groupedResult.groups.reduce((sum, group) => sum + (group.needRead ?? 0), 0))
      setCounts({ ...groupedResult.counts, needRead: groupedResult.counts.needRead ?? 0 })
    } else {
      const flat = result as ListResult
      if (append) {
        setEntries((current) => {
          const known = new Set(current.map(item => item.id))
          return [...current, ...flat.entries.filter(item => !known.has(item.id))]
        })
      } else {
        setEntries(flat.entries)
      }
      setGroups([])
      setTotal(flat.total)
      setFilteredUnread(flat.filteredUnread ?? flat.counts.unread)
      setFilteredNeedRead(flat.filteredNeedRead ?? flat.counts.needRead ?? 0)
      setCounts({ ...flat.counts, needRead: flat.counts.needRead ?? 0 })
    }
    setEntriesLoaded(true)
    setReadFailure(undefined)
    setListFailure(undefined)
    setError(undefined)
  }, [call, filter, listArgs, search, tab, usesGroups])

  const loadMore = useCallback(async () => {
    /* v8 ignore next -- the button is hidden once the last page is loaded; this guards a double click */
    if (loadingMore || grouped || entries.length >= total) return
    setLoadingMore(true)
    try { await loadCurrent({}, true) } finally { setLoadingMore(false) }
  }, [entries.length, grouped, loadCurrent, loadingMore, total])

  /** Append the next page to one source group; the outer list remains the only scroller. */
  const loadGroupMore = useCallback(async (group: Group): Promise<void> => {
    const key = groupKeyOf(group)
    if (loadingGroup !== undefined || !group.hasMore) return
    setLoadingGroup(key)
    const request: Record<string, unknown> = {
      view: 'inbox',
      ...(group.sourceId === undefined ? { kind: 'manual' } : { sourceId: group.sourceId }),
      offset: group.entries.length,
      limit: 10,
      ...(filter === 'unread' ? { unread: true } : {}),
      ...(filter === 'need' ? { needRead: true } : {}),
    }
    try {
      const outcome = await call('listEntries', request as never)
      const value = outcomeValue<ListResult>(outcome)
      if (value === undefined) {
        setError(errorText(outcome, tRef.current('view.failedGeneric'), tRef.current))
        return
      }
      setGroups(current => current.map((candidate) => {
        if (groupKeyOf(candidate) !== key) return candidate
        const known = new Set(candidate.entries.map(entry => entry.id))
        const entries = [...candidate.entries, ...value.entries.filter(entry => !known.has(entry.id))]
        return { ...candidate, total: value.total, entries, hasMore: entries.length < value.total }
      }))
    } catch {
      setError(tRef.current('view.failedGeneric'))
    } finally {
      setLoadingGroup(undefined)
    }
  }, [call, filter, loadingGroup])

  const loadSources = useCallback(async () => {
    const outcome = await call('listSources', { includeRemoved: true })
    const value = outcomeValue<SourcesResult>(outcome)
    setSourcesLoaded(true)
    if (value === undefined) {
      // A failed FIRST read is not "0 sources": it gets its own state on the
      // sources tab. A refresh that fails keeps the sources already read and
      // reports the failure inline, like the entry list does.
      if (sourcesReadOnce.current) {
        setSourceError(outcomeMessage(outcome) ?? tRef.current('view.loadFailed'))
        return
      }
      setSourceReadFailure(outcomeFailure(outcome))
      setSourceError(undefined)
      return
    }
    sourcesReadOnce.current = true
    setSources(value.sources)
    setHealth(value.health)
    setSourceError(undefined)
    setSourceReadFailure(undefined)
  }, [call])

  const loadSettings = useCallback(async () => {
    const outcome = await call('settings', {})
    const value = outcomeValue<Settings>(outcome)
    if (value === undefined) {
      if (failureKindOf(outcome) === 'not-approved') { setSettingsError(undefined); return }
      setSettingsError(outcomeMessage(outcome) ?? tRef.current('view.loadFailed'))
      return
    }
    setSettings(value)
    setSettingsError(undefined)
  }, [call])

  useEffect(() => {
    const timer = setTimeout(() => { setSearch(query) }, 250)
    return () => { clearTimeout(timer) }
  }, [query])

  useEffect(() => {
    if (tab !== 'sources') void loadCurrent()
  }, [tab, loadCurrent])
  useEffect(() => { void loadSources() }, [loadSources])
  useEffect(() => { void loadSettings() }, [loadSettings])
  // The settings dialog edits a draft: Cancel (or closing) never writes the
  // saved object, and the saved values are copied on open.
  useEffect(() => {
    if (dialog !== 'settings') return
    setSettingsDraft(current => current ?? settings)
  }, [dialog, settings])
  useEffect(() => onChanged(() => {
    if (viewRef.current.tab !== 'sources') void loadCurrent()
    void loadSources()
  }), [onChanged, loadCurrent, loadSources])
  useEffect(() => {
    if (entry === undefined) { contextRef.current.report({ label: tRef.current('view.inbox') }); return undefined }
    return contextRef.current.report({
      label: entry.title,
      record: { appId: 'inbox', kind: 'entry', id: entry.id },
      view: tab,
      filters: { view: tab, read: entry.readAt === undefined ? 'unread' : 'read' },
    })
  }, [entry, tab])
  useEffect(() => {
    if (registerLeaveGuard === undefined) return undefined
    return registerLeaveGuard(() => true)
  }, [registerLeaveGuard])

  const patchEntry = useCallback((id: string, patch: EntryPatch) => {
    const merge = (item: Entry): Entry => {
      const next: Entry = { ...item, ...patch } as Entry
      if (patch.readAt === null) delete next.readAt
      if (patch.seenAt === null) delete next.seenAt
      return next
    }
    setEntry(current => current !== undefined && current.id === id ? merge(current) : current)
    setEntries(current => current.map(item => item.id === id ? merge(item) : item))
    setGroups(current => current.map(group => ({
      ...group,
      entries: group.entries.map(item => item.id === id ? merge(item) : item),
    })))
  }, [])

  const replaceEntry = useCallback((next: Entry) => {
    setEntry(next)
    setEntries(current => current.map(item => item.id === next.id ? next : item))
    setGroups(current => current.map(group => ({
      ...group,
      entries: group.entries.map(item => item.id === next.id ? next : item),
    })))
  }, [])

  /**
   * Reconcile a written entry with the list's tab/filter. A write that moves
   * the entry out of view drops the row and its total; a write that moves an
   * unlisted entry back into view re-reads the list. The reader keeps its own
   * copy either way, so the open entry never blanks out under the user.
   */
  const syncEntryVisibility = useCallback((next: Entry): void => {
    if (viewRef.current.grouped) {
      void loadCurrent()
      return
    }
    const visible = entryMatchesView(next, viewRef.current.tab, viewRef.current.filter)
    const listed = entriesRef.current.some(item => item.id === next.id)
    if (visible) {
      if (!listed) void loadCurrent()
      return
    }
    if (!listed) return
    setEntries(current => current.filter(item => item.id !== next.id))
    setTotal(current => Math.max(0, current - 1))
  }, [loadCurrent])
  // Opening stays stable for the route effect; the handlers below only need the
  // latest reconciliation, never a new callback identity.
  const syncEntryRef = useRef(syncEntryVisibility)
  syncEntryRef.current = syncEntryVisibility

  /** Apply one read/unread result to the row, the reader and every count. */
  const applyEntryRead = useCallback((target: Entry, read: boolean): void => {
    const wasUnread = target.readAt === undefined
    const sourceNeed = target.sourceId === undefined
      ? true
      : (sources.find(candidate => candidate.id === target.sourceId)?.needRead ?? true)
    const needRead = target.needReadOverride ?? target.needRead ?? sourceNeed
    const next: Entry = { ...target, needRead }
    const readAt = read ? Date.now() : null
    if (readAt === null) delete next.readAt
    else {
      next.readAt = readAt
      next.seenAt = next.seenAt ?? readAt
    }
    patchEntry(target.id, {
      readAt,
      ...(next.seenAt === undefined ? {} : { seenAt: next.seenAt }),
      needRead,
    })
    const isUnread = !read
    const unreadDelta = wasUnread === isUnread ? 0 : (isUnread ? 1 : -1)
    const needDelta = needRead ? unreadDelta : 0
    if (unreadDelta !== 0) {
      setCounts(current => ({
        ...current,
        unread: Math.max(0, current.unread + unreadDelta),
        ...(needDelta === 0 ? {} : { needRead: Math.max(0, current.needRead + needDelta) }),
      }))
      setFilteredUnread(current => Math.max(0, current + unreadDelta))
      if (needDelta !== 0) setFilteredNeedRead(current => Math.max(0, current + needDelta))
    }
    syncEntryRef.current(next)
  }, [patchEntry, sources])

  /** Apply one favorite result to the row, the reader and the saved count. */
  const applyEntryFavorite = useCallback((target: Entry, favoriteNext: boolean): void => {
    patchEntry(target.id, { favorite: favoriteNext })
    setCounts(current => ({ ...current, saved: Math.max(0, current.saved + (favoriteNext ? 1 : -1)) }))
    syncEntryRef.current({ ...target, favorite: favoriteNext })
  }, [patchEntry])

  const opening = useRef<string | undefined>(undefined)
  /** The newest open request; a slower getEntry must not replace a newer reader. */
  const openSeq = useRef(0)
  const open = useCallback(async (id: string, moveFocus = true): Promise<{ readonly ok: boolean; readonly missing: boolean }> => {
    const seq = ++openSeq.current
    opening.current = id
    setSelected(id)
    setEntry(undefined)
    setReaderError(undefined)
    try {
      const outcome = await call('getEntry', { id })
      if (seq !== openSeq.current) return { ok: false, missing: false }
      const value = outcomeValue<Entry>(outcome)
      if (value === undefined) {
        setReaderError(outcomeMessage(outcome) ?? tRef.current('view.loadFailed'))
        return { ok: false, missing: hasAppCode(outcome, 'not-found') }
      }
      setEntry(value)
      // Opening takes focus: on a narrow screen the list is hidden, so the
      // reader must become the active element. A refresh of an entry that is
      // already open moves nothing.
      if (moveFocus) focusReader.current = true
      setError(undefined)
      // Opening an entry is reading it: the unread count and the filter react
      // immediately, while the reader keeps its copy of the entry.
      if (value.readAt === undefined) {
        const read = await call('markRead', { ids: [id], read: true })
        if (read.status === 'success') applyEntryRead(value, true)
      }
      return { ok: true, missing: false }
    } finally {
      if (opening.current === id) opening.current = undefined
    }
  }, [applyEntryRead, call])
  // The route effect must not re-run when a data refresh replaces `open`;
  // it consumes the route once and then uses the latest opener.
  const openRef = useRef(open)
  openRef.current = open

  useEffect(() => {
    if (selected === undefined) openSeq.current += 1
  }, [selected])

  useEffect(() => {
    if (selected === undefined || entry !== undefined || readerError !== undefined) return
    // A row click already opened this entry; opening it again here would fetch
    // and resolve the same entry twice.
    if (opening.current === selected) return
    void open(selected).then((result) => {
      if (!result.missing) return
      setReaderError(undefined)
      setEntry(undefined)
      setSelected(undefined)
      toast(tRef.current('view.recordGone'))
    })
  }, [entry, open, readerError, selected, toast])

  // A return from another application lands here with the origin record. The
  // page is master of its own reader: consume the route by opening the entry,
  // and fall back to the list when the record is gone.
  useEffect(() => {
    const target = route?.record
    if (route?.appId !== 'inbox' || target === undefined || target.kind !== 'entry') return
    if (target.appId !== undefined && target.appId !== 'inbox') return
    navigation?.consumeRoute()
    if (route.view === 'inbox' || route.view === 'saved' || route.view === 'sources') setTab(route.view)
    dismiss()
    void openRef.current(target.id).then((result) => {
      if (result.ok || !result.missing) return
      setReaderError(undefined)
      setEntry(undefined)
      setSelected(undefined)
      toast(tRef.current('view.recordGone'))
    })
  }, [route])

  // Opening moves focus into the reader; a failed open keeps the list focus.
  useEffect(() => {
    if (entry === undefined || !focusReader.current) return
    focusReader.current = false
    readerRef.current?.focus()
  }, [entry])

  // Closing the reader returns focus to the row that opened it. When that row
  // was dropped from the filtered list, the list pane takes the focus instead.
  useEffect(() => {
    const id = returnFocus.current
    if (id === undefined || entry !== undefined || selected !== undefined) return
    returnFocus.current = undefined
    const row = rowRefs.current.get(id)
    if (row?.isConnected === true) {
      row.focus()
      return
    }
    listRef.current?.focus()
  }, [entry, readerError, selected])

  /** Close the reader and hand focus back to the entry's list row. */
  const closeReader = (): void => {
    returnFocus.current = entry?.id ?? selected
    setSelected(undefined)
    setEntry(undefined)
    setReaderError(undefined)
  }

  usePageEscape(entry !== undefined || selected !== undefined, pageRef, closeReader)

  const resolveLink = useCallback(async (ref: ObjectRefValue): Promise<LinkInfo> => {
    if (resolveObject === undefined) return { state: 'unknown' }
    try {
      const result = await resolveObject(ref)
      if (result.ok) return { state: 'alive', title: result.value.title }
      // `app.not-found` is the owning application saying the object is gone.
      // Every other code means the reference could not be checked, which is a
      // different fact and must never be read as a deletion.
      return { state: result.error.code === 'app.not-found' ? 'missing' : 'unknown' }
    } catch {
      return { state: 'unknown' }
    }
  }, [resolveObject])

  const refreshLinks = useCallback(async (target: Entry): Promise<void> => {
    const ticket = ++linkTicket.current
    const [task, note] = await Promise.all([
      target.taskId === undefined ? Promise.resolve(undefined) : resolveLink({ appId: 'todo', type: 'task', id: target.taskId }),
      target.noteId === undefined ? Promise.resolve(undefined) : resolveLink({ appId: 'notes', type: 'note', id: target.noteId }),
    ])
    if (linkTicket.current !== ticket) return
    setTaskLink(task)
    setNoteLink(note)
  }, [resolveLink])

  // Resolution follows the two REFERENCE IDS, not the entry object: marking the
  // entry read replaces that object and must not trigger another cross-app read.
  const linkKey = entry === undefined ? '' : `${entry.taskId ?? ''}|${entry.noteId ?? ''}`
  useEffect(() => {
    const current = entryRef.current
    if (current === undefined) {
      linkTicket.current += 1
      setTaskLink(undefined)
      setNoteLink(undefined)
      return
    }
    void refreshLinks(current)
  }, [linkKey, refreshLinks])

  // The owner may delete the object while this page stays open; the two
  // applications share no change notice, so regaining focus is the cheap recheck.
  useEffect(() => {
    const recheck = (): void => {
      const current = entryRef.current
      if (current !== undefined) void refreshLinks(current)
    }
    window.addEventListener('focus', recheck)
    return () => { window.removeEventListener('focus', recheck) }
  }, [refreshLinks])

  const changeTab = (next: string): void => {
    const value = next as Tab
    setTab(value)
    setEntriesLoaded(false)
    setSelected(undefined)
    setEntry(undefined)
    setReaderError(undefined)
    setGroupMenu(undefined)
    setFilter('all')
    setKind('')
    setSourceFilter('')
  }

  const refresh = async (): Promise<void> => {
    setBusy(true)
    const outcome = await call('refresh', { scope: 'all' })
    const value = outcomeValue<{ started: boolean; sources: number; taskId?: string }>(outcome)
    setBusy(false)
    if (outcome.status !== 'success') { setPermissionDenied(permissionRefusal(outcome)); setError(errorText(outcome, tRef.current('view.failedGeneric'), tRef.current)); return }
    toast(value?.started === true
      ? t('view.refreshStarted', { count: String(value.sources) })
      : value?.taskId !== undefined ? t('view.refreshRunning') : t('view.noRefreshableSources'))
    await Promise.all([loadCurrent(), loadSources()])
  }

  const toggleRead = async (): Promise<void> => {
    /* v8 ignore next -- these handlers render only for an open entry/dialog */
    if (entry === undefined) return
    const read = entry.readAt === undefined
    const outcome = await call('markRead', { ids: [entry.id], read })
    if (outcome.status !== 'success') { setPermissionDenied(permissionRefusal(outcome)); setError(errorText(outcome, t('view.failedGeneric'), t)); return }
    applyEntryRead(entry, read)
  }

  const favorite = async (): Promise<void> => {
    /* v8 ignore next -- these handlers render only for an open entry/dialog */
    if (entry === undefined) return
    const favoriteNext = !entry.favorite
    const outcome = await call('favorite', { id: entry.id, favorite: favoriteNext })
    if (outcome.status !== 'success') { setPermissionDenied(permissionRefusal(outcome)); setError(errorText(outcome, t('view.failedGeneric'), t)); return }
    applyEntryFavorite(entry, favoriteNext)
  }

  /** Toggle one list row read/unread without opening it. */
  const toggleEntryRead = async (target: Entry): Promise<void> => {
    const read = target.readAt === undefined
    const outcome = await call('markRead', { ids: [target.id], read })
    if (outcome.status !== 'success') { setPermissionDenied(permissionRefusal(outcome)); setError(errorText(outcome, t('view.failedGeneric'), t)); return }
    applyEntryRead(target, read)
  }

  /** Save one list row without opening it (the reader keeps its own toggle). */
  const toggleEntryFavorite = async (target: Entry): Promise<void> => {
    const favoriteNext = !target.favorite
    const outcome = await call('favorite', { id: target.id, favorite: favoriteNext })
    if (outcome.status !== 'success') { setPermissionDenied(permissionRefusal(outcome)); setError(errorText(outcome, t('view.failedGeneric'), t)); return }
    applyEntryFavorite(target, favoriteNext)
  }

  /** Set one entry's need-read override (`inherit` clears it). */
  const setReadingMode = async (mode: 'inherit' | 'need' | 'browse'): Promise<void> => {
    /* v8 ignore next -- the control renders only for an open entry */
    if (entry === undefined) return
    const sourceNeed = entry.sourceId === undefined
      ? true
      : (sources.find(candidate => candidate.id === entry.sourceId)?.needRead ?? true)
    const before = entry.needReadOverride ?? sourceNeed
    const needRead = mode === 'inherit' ? null : mode === 'need'
    const outcome = await call('setNeedRead', { id: entry.id, needRead })
    if (outcome.status !== 'success') {
      setPermissionDenied(permissionRefusal(outcome))
      setError(errorText(outcome, t('view.failedGeneric'), t))
      return
    }
    const next: Entry = { ...entry }
    if (needRead === null) delete next.needReadOverride
    else next.needReadOverride = needRead
    next.needRead = needRead ?? sourceNeed
    replaceEntry(next)
    const after = needRead ?? sourceNeed
    if (entry.readAt === undefined && before !== after) {
      const delta = after ? 1 : -1
      setCounts(current => ({ ...current, needRead: Math.max(0, current.needRead + delta) }))
      setFilteredNeedRead(current => Math.max(0, current + delta))
    }
    if (viewRef.current.grouped) void loadCurrent()
    else syncEntryRef.current(next)
  }

  /** The label one source filter/group uses, with a safe fallback for a removed row. */
  const sourceLabel = useCallback((sourceId: string | undefined, fallback = ''): string => {
    if (sourceId === undefined) return t('view.sourceManual')
    const source = sources.find(candidate => candidate.id === sourceId)
    return source === undefined ? (fallback !== '' ? fallback : t('view.sourceUnknown')) : displaySourceName(source)
  }, [sources, t])

  const groupLabel = (group: Group): string => group.sourceId === undefined ? t('view.sourceManual') : sourceLabel(group.sourceId, group.name)

  const toggleGroup = (group: Group): void => {
    const key = groupKeyOf(group)
    setCollapsedGroups({ ...collapsedGroups, [key]: collapsedGroups[key] !== true })
  }

  const toggleAllGroups = (): void => {
    if (groups.length === 0) return
    if (allCollapsed) {
      setCollapsedGroups({})
      return
    }
    const next: Record<string, boolean> = { ...collapsedGroups }
    for (const group of groups) next[groupKeyOf(group)] = true
    setCollapsedGroups(next)
  }

  /** Show one source (or the manual links) as a flat, chronological list. */
  const openSourceEntries = (sourceId: string | undefined): void => {
    setTab('inbox')
    setLayout('time')
    setFilter('all')
    setKind('')
    setSourceFilter(sourceId === undefined ? 'manual' : `source:${sourceId}`)
    setQuery('')
    setSearch('')
    setSelected(undefined)
    setEntry(undefined)
    setReaderError(undefined)
    setGroupMenu(undefined)
  }

  /** A bulk action can remove the focused group header; keep focus in the list. */
  const focusListIfLost = (): void => {
    window.setTimeout(() => {
      if (document.activeElement === null || document.activeElement === document.body) listRef.current?.focus()
    }, 0)
  }

  const markSourceEntriesRead = async (sourceId: string, name: string, unread: number): Promise<void> => {
    if (unread <= 0) return
    const confirmed = await confirm({
      title: t('view.markSourceReadTitle'),
      body: t('view.markSourceReadBody', { name, count: String(unread) }),
      confirmLabel: t('view.markSourceReadConfirm'),
      cancelLabel: t('view.cancel'),
    })
    if (!confirmed) return
    const outcome = await call('markSourceRead', { sourceId, read: true })
    if (outcome.status !== 'success') {
      setPermissionDenied(permissionRefusal(outcome))
      setError(errorText(outcome, t('view.failedGeneric'), t))
      return
    }
    const changed = outcomeValue<{ changed: number }>(outcome)?.changed ?? unread
    toast(t('view.markedSourceRead', { count: String(changed) }))
    if (entryRef.current?.sourceId === sourceId && entryRef.current.readAt === undefined) {
      const now = Date.now()
      patchEntry(entryRef.current.id, { readAt: now, seenAt: entryRef.current.seenAt ?? now })
    }
    if (viewRef.current.tab !== 'sources') {
      await Promise.all([loadCurrent(), loadSources()])
      focusListIfLost()
    } else await loadSources()
  }

  const clearSourceEntries = async (sourceId: string, name: string, total: number): Promise<void> => {
    if (total <= 0) return
    const confirmed = await confirm({
      title: t('view.clearSourceTitle'),
      body: t('view.clearSourceBody', { name, count: String(total) }),
      confirmLabel: t('view.clearSourceConfirm'),
      cancelLabel: t('view.cancel'),
      danger: true,
    })
    if (!confirmed) return
    const outcome = await call('clearEntries', { sourceId })
    if (outcome.status !== 'success') {
      setPermissionDenied(permissionRefusal(outcome))
      setError(errorText(outcome, t('view.failedGeneric'), t))
      return
    }
    const removed = outcomeValue<{ removed: number }>(outcome)?.removed ?? total
    toast(t('view.clearedEntries', { count: String(removed) }))
    if (entryRef.current?.sourceId === sourceId) {
      setSelected(undefined)
      setEntry(undefined)
      setReaderError(undefined)
    }
    if (viewRef.current.tab !== 'sources') {
      await Promise.all([loadCurrent(), loadSources()])
      focusListIfLost()
    } else await loadSources()
  }

  const markGroupRead = async (group: Group): Promise<void> => {
    if (group.sourceId === undefined) return
    await markSourceEntriesRead(group.sourceId, groupLabel(group), group.unread)
  }

  const clearGroup = async (group: Group): Promise<void> => {
    if (group.sourceId === undefined) return
    // The group total is filtered (a view may hide read entries); clearing the
    // source removes every entry it owns, so the confirmation uses that total.
    const total = sources.find(source => source.id === group.sourceId)?.entryCount ?? group.total
    await clearSourceEntries(group.sourceId, groupLabel(group), total)
  }

  const markSourceReadFromCard = async (source: Source): Promise<void> => {
    await markSourceEntriesRead(source.id, displaySourceName(source), source.unreadCount ?? 0)
  }

  const clearSourceFromCard = async (source: Source): Promise<void> => {
    await clearSourceEntries(source.id, displaySourceName(source), source.entryCount)
  }

  /**
   * Create the task an entry owns, after proving the stored reference is gone.
   * A reference that cannot be checked must never mint a second task, so an
   * `unknown` result stops here instead of creating anything.
   */
  const convertToTask = async (): Promise<void> => {
    /* v8 ignore next -- these handlers render only for an open entry/dialog */
    if (entry === undefined || linking) return
    setLinking(true)
    try {
      const target = entry
      let replace = false
      if (target.taskId !== undefined) {
        const wasMissing = taskLink?.state === 'missing'
        const fresh = await resolveLink({ appId: 'todo', type: 'task', id: target.taskId })
        setTaskLink(fresh)
        if (fresh.state === 'unknown') { setError(t('view.linkUnconfirmed')); return }
        if (fresh.state === 'alive') return
        // The button said "check the task", so a fresh check that only now finds
        // it gone stops here: the next click creates, and says so.
        if (!wasMissing) return
        replace = true
      }
      const outcome = await call(replace ? 'reconvertToTask' : 'saveToTask', { id: target.id })
      if (outcome.status !== 'success') { setPermissionDenied(permissionRefusal(outcome)); setError(errorText(outcome, t('view.taskFailed'), t)); return }
      toast(t('view.taskDone'))
      await open(target.id, false)
    } finally { setLinking(false) }
  }

  /** Save the note an entry owns; the same proof rule as {@link convertToTask}. */
  const convertToNote = async (): Promise<void> => {
    /* v8 ignore next -- these handlers render only for an open entry/dialog */
    if (entry === undefined || linking) return
    setLinking(true)
    try {
      const target = entry
      let replace = false
      if (target.noteId !== undefined) {
        const wasMissing = noteLink?.state === 'missing'
        const fresh = await resolveLink({ appId: 'notes', type: 'note', id: target.noteId })
        setNoteLink(fresh)
        if (fresh.state === 'unknown') { setError(t('view.linkUnconfirmed')); return }
        if (fresh.state === 'alive') return
        // Same rule as the task side: a check alone never creates.
        if (!wasMissing) return
        replace = true
      }
      const outcome = await call(replace ? 'reconvertToNote' : 'saveToNote', { id: target.id })
      if (outcome.status !== 'success') { setPermissionDenied(permissionRefusal(outcome)); setError(errorText(outcome, t('view.noteFailed'), t)); return }
      toast(t('view.noteDone'))
      await open(target.id, false)
    } finally { setLinking(false) }
  }

  const taskRef: ObjectRefValue | undefined = entry === undefined || entry.taskId === undefined
    ? undefined
    : { appId: 'todo', type: 'task', id: entry.taskId }
  const noteRef: ObjectRefValue | undefined = entry === undefined || entry.noteId === undefined
    ? undefined
    : { appId: 'notes', type: 'note', id: entry.noteId }

  const submitLink = async (): Promise<void> => {
    setBusy(true)
    const outcome = await call('addManualLink', { url: draft.url.trim(), title: draft.title.trim() || undefined } as never)
    setBusy(false)
    if (outcome.status !== 'success') { setDialogError(errorText(outcome, t('view.failedGeneric'), t)); return }
    setDialog(undefined)
    toast(t('view.linkAdded'))
    setDraft(current => ({ ...current, url: '', title: '' }))
    await loadCurrent()
  }

  const submitSource = async (): Promise<void> => {
    setBusy(true)
    const kindValue = draft.kind
    const outcome = await call('addSource', {
      kind: kindValue,
      url: draft.url.trim() || undefined,
      name: draft.name.trim() || undefined,
      repo: draft.repo.trim() || undefined,
      needRead: draft.needRead,
      ...(draft.interval.trim() === '' ? {} : { intervalMs: Number(draft.interval) * 60_000 }),
    } as never)
    setBusy(false)
    if (outcome.status !== 'success') { setDialogError(errorText(outcome, t('view.failedGeneric'), t)); return }
    const created = outcomeValue<Source>(outcome)
    setDialog(undefined)
    toast(t('view.addedSource'))
    setDraft(current => ({ ...current, url: '', name: '', repo: '', interval: '', needRead: true }))
    await loadSources()
    if (created !== undefined) {
      const started = await call('refresh', { sourceId: created.id })
      if (started.status !== 'success') setError(errorText(started, t('view.failedGeneric'), t))
    }
  }

  /** Open one source's edit dialog; an empty interval field means "follow the settings". */
  const openSourceEdit = (source: Source): void => {
    setEditTarget(source)
    setEditDraft({
      name: source.name,
      interval: source.intervalMs > 0 ? String(Math.round(source.intervalMs / 60_000)) : '',
      needRead: source.needRead,
    })
    setDialogError(undefined)
    setDialog('sourceEdit')
  }

  const submitSourceEdit = async (): Promise<void> => {
    /* v8 ignore next -- the dialog renders only with a target */
    if (editTarget === undefined) return
    setBusy(true)
    const outcome = await call('updateSource', {
      id: editTarget.id,
      expectedVersion: editTarget.version,
      patch: {
        name: editDraft.name.trim(),
        needRead: editDraft.needRead,
        // Empty clears the override (`0`), so the source returns to the family
        // setting instead of being pinned to whatever it was created with.
        intervalMs: editDraft.interval.trim() === '' ? 0 : Number(editDraft.interval) * 60_000,
      },
    } as never)
    setBusy(false)
    if (outcome.status !== 'success') { setDialogError(errorText(outcome, t('view.failedGeneric'), t)); return }
    setDialog(undefined)
    setEditTarget(undefined)
    toast(t('view.updatedSource'))
    if (viewRef.current.tab !== 'sources') await Promise.all([loadSources(), loadCurrent()])
    else await loadSources()
  }

  const toggleSource = async (source: Source): Promise<void> => {
    const outcome = await call('updateSource', { id: source.id, expectedVersion: source.version, patch: { enabled: !source.enabled } })
    if (outcome.status !== 'success') { setPermissionDenied(permissionRefusal(outcome)); setError(errorText(outcome, t('view.failedGeneric'), t)); return }
    toast(t('view.updatedSource'))
    if (viewRef.current.tab !== 'sources') await Promise.all([loadSources(), loadCurrent()])
    else await loadSources()
  }

  /** Flip one source between "need read" and "browse only". */
  const toggleSourceNeedRead = async (source: Source): Promise<void> => {
    const outcome = await call('updateSource', {
      id: source.id,
      expectedVersion: source.version,
      patch: { needRead: source.needRead === false },
    })
    if (outcome.status !== 'success') { setPermissionDenied(permissionRefusal(outcome)); setError(errorText(outcome, t('view.failedGeneric'), t)); return }
    toast(t('view.updatedSource'))
    if (viewRef.current.tab !== 'sources') await Promise.all([loadSources(), loadCurrent()])
    else await loadSources()
  }

  const removeSource = async (source: Source): Promise<void> => {
    const outcome = await call('removeSource', { id: source.id })
    if (outcome.status !== 'success') {
      setPermissionDenied(permissionRefusal(outcome)); setError(errorText(outcome, t('view.failedGeneric'), t))
      setRemoveTarget(undefined)
      return
    }
    setRemoveTarget(undefined)
    toast(t('view.removedSource'))
    if (viewRef.current.tab !== 'sources') await Promise.all([loadSources(), loadCurrent()])
    else await loadSources()
  }

  const refreshSource = async (source: Source): Promise<void> => {
    const outcome = await call('refresh', { sourceId: source.id })
    if (outcome.status !== 'success') { setPermissionDenied(permissionRefusal(outcome)); setError(errorText(outcome, t('view.failedGeneric'), t)); return }
    toast(t('view.sourceRefreshed'))
    await loadSources()
  }

  const submitOpml = async (): Promise<void> => {
    setBusy(true)
    const outcome = await call('importOpml', { xml: draft.opml })
    setBusy(false)
    if (outcome.status !== 'success') { setDialogError(errorText(outcome, t('view.failedGeneric'), t)); return }
    const value = outcomeValue<{ added: number; skipped: number; invalid: number }>(outcome)!
    setDialog(undefined)
    toast(t('view.opmlDone', { added: String(value.added), skipped: String(value.skipped), invalid: String(value.invalid) }))
    await loadSources()
    // Imported sources start due; collecting immediately avoids an empty inbox
    // that looks broken until the next scheduler tick.
    await call('refresh', { scope: 'due' })
  }

  const submitSettings = async (): Promise<void> => {
    /* v8 ignore next -- these handlers render only for an open entry/dialog */
    if (settingsDraft === undefined) return
    const patch: Record<string, unknown> = {
      retentionDays: settingsDraft.retentionDays,
      maxEntries: settingsDraft.maxEntries,
      maxBytes: settingsDraft.maxBytes,
      githubRefreshMs: settingsDraft.githubRefreshMs,
      feedRefreshMs: settingsDraft.feedRefreshMs,
    }
    setDialogError(undefined)
    setBusy(true)
    const previewOutcome = await call('previewSettings', { patch } as never)
    setBusy(false)
    const preview = outcomeValue<{ removedEntries: number; removedBytes: number }>(previewOutcome)
    if (preview === undefined) { setDialogError(errorText(previewOutcome, t('view.settingsFailed'), t)); return }
    if (preview.removedEntries > 0) {
      const confirmed = await confirm({
        title: t('view.settingsPruneTitle'),
        body: t('view.settingsPruneBody', { count: String(preview.removedEntries) }),
        confirmLabel: t('view.settingsPruneConfirm'),
        cancelLabel: t('view.cancel'),
        danger: true,
      })
      if (!confirmed) return
    }
    setBusy(true)
    const outcome = await call('setSettings', { patch } as never)
    setBusy(false)
    if (outcome.status !== 'success') { setDialogError(errorText(outcome, t('view.settingsFailed'), t)); return }
    setDialog(undefined)
    setSettingsDraft(undefined)
    setSettings(outcomeValue<Settings>(outcome))
    toast(preview.removedEntries > 0
      ? t('view.settingsPruned', { count: String(preview.removedEntries) })
      : t('view.settingsSaved'))
    if (viewRef.current.tab !== 'sources') await loadCurrent()
  }

  const visibleSources = useMemo(() => new Map(sources.map(source => [source.id, source])), [sources])
  const sourceName = (id: string | undefined): string => {
    if (id === undefined) return t('view.sourceManual')
    const source = visibleSources.get(id)
    return source === undefined ? t('view.sourceUnknown') : displaySourceName(source)
  }
  const sourceFilterName = sourceFilter === 'manual'
    ? t('view.sourceManual')
    : sourceFilter.startsWith('source:') ? sourceName(sourceFilter.slice('source:'.length)) : ''
  const externalHref = entry === undefined ? undefined : safeHrefForExternal(entry.url)
  const entrySource = entry === undefined || entry.sourceId === undefined
    ? undefined
    : sources.find(candidate => candidate.id === entry.sourceId)
  const sourceNeedRead = entrySource?.needRead ?? true
  const readingMode: 'inherit' | 'need' | 'browse' = entry?.needReadOverride === undefined
    ? 'inherit'
    : entry.needReadOverride ? 'need' : 'browse'
  const tabs = [
    { id: 'inbox', label: t('view.inbox'), suffix: counts.needRead > 0 ? <span className={css.badge} title={t('view.needReadBadge', { count: String(counts.needRead) })} data-inbox-need-badge>{counts.needRead}</span> : undefined },
    { id: 'saved', label: t('view.saved'), suffix: counts.saved > 0 ? <span className={css.badge}>{counts.saved}</span> : undefined },
    { id: 'sources', label: t('view.sources'), suffix: health.error > 0 ? <span className={`${css.badge} ${css.errorBadge}`} data-inbox-source-errors>{health.error}</span> : undefined },
  ]

  const activeSources = sources.filter(source => !source.removed)
  const removedSources = sources.filter(source => source.removed)
  // Different empty states: a first run, sources that have not collected yet,
  // sources all paused, a filter that matches nothing, a search that matches
  // nothing, and an empty saved shelf. Each action recovers in that context.
  const emptyKind: EmptyKind = search.trim() !== ''
    ? 'search'
    : filter !== 'all' || kind !== '' || sourceFilter !== ''
      ? 'filtered'
      : tab === 'saved'
        ? 'saved'
        : activeSources.length === 0
          ? 'first'
          : activeSources.every(source => !source.enabled) ? 'paused' : 'ready'
  const emptyCopy = emptyKind === 'search'
    ? { title: t('view.emptySearchTitle'), body: t('view.emptySearchBody') }
    : emptyKind === 'filtered'
      ? { title: t('view.emptyFiltered'), body: t('view.emptyFilteredHint') }
      : emptyKind === 'saved'
        ? { title: t('view.emptySavedTitle'), body: t('view.emptySavedBody') }
        : emptyKind === 'ready'
          ? { title: t('view.emptyReadyTitle'), body: t('view.emptyReadyBody') }
          : emptyKind === 'paused'
            ? { title: t('view.emptyPausedTitle'), body: t('view.emptyPausedBody') }
            : { title: t('view.emptyFirstTitle'), body: t('view.emptyFirstBody') }

  /** Clear both the input and the applied query, so the list reloads at once. */
  const clearSearch = (): void => {
    setQuery('')
    setSearch('')
  }

  const renderEntry = (item: Entry, compact: boolean) => (
    <div key={item.id} className={`${css.entryRow} ${item.id === selected ? css.entryRowActive : ''}`} data-inbox-entry-row={item.id}>
      <button
        type="button"
        ref={(element) => {
          if (element === null) rowRefs.current.delete(item.id)
          else rowRefs.current.set(item.id, element)
        }}
        className={`${css.entry} ${compact ? css.entryCompact : ''} ${item.id === selected ? css.entryActive : ''}`}
        onClick={() => { void open(item.id) }}
        aria-current={item.id === selected ? 'true' : undefined}
        data-inbox-entry={item.id}
        data-inbox-entry-need-read={item.needRead === true ? 'true' : 'false'}
        data-inbox-entry-compact={compact ? 'true' : undefined}
      >
      {compact ? null : (
        <span className={css.entryTop}>
          {sourceFilter === '' ? <span className={css.sourceSmall}>{sourceName(item.sourceId)}</span> : null}
          <span className={css.spacer} />
          <span className={css.meta}>{when(item.publishedAt ?? item.fetchedAt, language)}</span>
        </span>
      )}
      <span className={css.entryTitle}>{item.title}</span>
      {compact ? null : <span className={css.entrySummary}>{plainSummary(item.summary)}</span>}
      <span className={css.entryFoot}>
        {item.readAt === undefined ? <><span className={css.unreadDot} aria-hidden="true" /><span className={css.srOnly}>{t('view.unreadLabel')}</span></> : null}
        {item.readAt === undefined && item.needRead === true ? <span className={css.needTag}>{t('view.needReadTag')}</span> : null}
        {item.readAt === undefined && item.needRead === false ? <span className={css.browseTag}>{t('view.browseTag')}</span> : null}
        {compact ? <><span className={css.spacer} /><span className={css.meta}>{when(item.publishedAt ?? item.fetchedAt, language)}</span></> : null}
        </span>
      </button>
      <span className={css.entryActions}>
        <button
          type="button"
          className={css.entryAction}
          aria-label={item.favorite ? t('view.unfavorite') : t('view.favorite')}
          aria-pressed={item.favorite}
          title={item.favorite ? t('view.unfavorite') : t('view.favorite')}
          onClick={() => { void toggleEntryFavorite(item) }}
          data-inbox-entry-favorite={item.id}
        >
          {item.favorite ? '★' : '☆'}
        </button>
        <button
          type="button"
          className={css.entryAction}
          aria-label={item.readAt === undefined ? t('view.markRead') : t('view.markUnread')}
          aria-pressed={item.readAt !== undefined}
          title={item.readAt === undefined ? t('view.markRead') : t('view.markUnread')}
          onClick={() => { void toggleEntryRead(item) }}
          data-inbox-entry-read={item.id}
        >
          ✓
        </button>
      </span>
    </div>
  )

  const renderSource = (source: Source) => {
    const statusTone = source.removed ? 'removed' : !source.enabled ? 'paused' : source.lastError !== undefined ? 'error' : 'ok'
    const status = source.removed
      ? t('view.sourceRemovedTag')
      : !source.enabled ? t('view.healthPaused') : source.lastError !== undefined ? t('view.healthError') : t('view.healthOk')
    const stamp = (value: number | undefined): string => value === undefined ? t('view.never') : when(value, language)
    return (
      <article
        key={source.id}
        className={css.sourceCard}
        data-inbox-source={source.id}
        data-source-enabled={source.enabled ? 'true' : 'false'}
        data-source-removed={source.removed ? 'true' : undefined}
        data-source-health={statusTone}
      >
        <div className={css.sourceHead}>
          <div className={css.sourceIdentity}>
            <strong className={css.sourceName} title={displaySourceName(source)}>{displaySourceName(source)}</strong>
            <span className={css.tag}>{source.kind}</span>
            {source.needRead === false ? <span className={css.browseTag}>{t('view.readingBrowse')}</span> : null}
          </div>
          <span className={css.sourceStatus} data-tone={statusTone}>{status}</span>
        </div>
        <div className={css.sourceUrl}>{source.url}</div>
        <div className={css.sourceStats} data-inbox-source-counts={source.id}>
          <span><strong>{source.entryCount}</strong> {t('view.entriesUnit')}</span>
          <span className={css.sourceStatDot}>{' · '}</span>
          {(source.needReadCount ?? 0) > 0 ? (
            <>
              <span data-tone="need"><strong>{source.needReadCount}</strong> {t('view.needReadUnit')}</span>
              <span className={css.sourceStatDot}>{' · '}</span>
            </>
          ) : null}
          <span data-tone={(source.unreadCount ?? 0) > 0 ? 'unread' : 'quiet'}><strong>{source.unreadCount ?? 0}</strong> {t('view.unreadUnit')}</span>
        </div>
        <div className={css.sourceFacts}>
          <div className={css.sourceFact}>
            <span className={css.sourceFactLabel}>{t('view.sourceInterval')}</span>
            <span className={css.sourceFactValue}>{source.intervalMs > 0 ? t('view.sourceIntervalEvery', { minutes: String(Math.round(source.intervalMs / 60_000)) }) : t('view.sourceIntervalFollow')}</span>
          </div>
          <div className={css.sourceFact}>
            <span className={css.sourceFactLabel}>{t('view.lastChecked')}</span>
            <span className={css.sourceFactValue}>{stamp(source.lastCheckedAt ?? source.lastSuccessAt)}</span>
          </div>
          <div className={css.sourceFact}>
            <span className={css.sourceFactLabel}>{t('view.lastSuccess')}</span>
            <span className={css.sourceFactValue}>{stamp(source.lastSuccessAt)}</span>
          </div>
          <div className={css.sourceFact}>
            <span className={css.sourceFactLabel}>{t('view.latestEntry')}</span>
            <span className={css.sourceFactValue}>{stamp(source.latestAt)}</span>
          </div>
        </div>
        {source.lastError !== undefined ? (
          <details className={css.sourceError} data-inbox-source-error={source.id}>
            <summary><span className={css.disclosure} aria-hidden="true"><IconChevronRightOutlineRegular size={12} /></span><span>{t('view.sourceFailed')}</span><span>{t('view.diagnostic')}</span></summary>
            <p>{source.lastError}</p>
          </details>
        ) : null}
        <div className={css.sourceActions}>
          <div className={css.actionGroup}>
            <button type="button" className={`${css.button} ${css.buttonAccent}`} onClick={() => { openSourceEntries(source.id) }} data-inbox-source-view={source.id}>{t('view.sourceViewEntries')}</button>
            {source.removed ? null : <button type="button" className={css.button} onClick={() => { void toggleSourceNeedRead(source) }} data-inbox-source-need-read={source.id}>{source.needRead === false ? t('view.setNeedRead') : t('view.setBrowse')}</button>}
          </div>
          <span className={css.spacer} />
          <div className={css.actionGroup}>
            {source.removed ? null : <button type="button" className={css.button} onClick={() => { openSourceEdit(source) }} data-inbox-source-edit={source.id}>{t('view.sourceEdit')}</button>}
            <Menu
              open={sourceMenu === source.id}
              align="end"
              portal
              onClose={() => { setSourceMenu(undefined) }}
              anchor={(
                <button
                  type="button"
                  className={css.groupMenu}
                  aria-haspopup="menu"
                  aria-expanded={sourceMenu === source.id}
                  aria-label={t('view.sourceMore')}
                  onClick={() => { setSourceMenu(sourceMenu === source.id ? undefined : source.id) }}
                  data-inbox-source-menu={source.id}
                >
                  <IconEllipsisOutlineRegular size={16} />
                </button>
              )}
            >
              {source.removed ? null : (
                <MenuItemButton onSelect={() => { setSourceMenu(undefined); void refreshSource(source) }}>{t('view.sourceRefresh')}</MenuItemButton>
              )}
              {(source.unreadCount ?? 0) > 0 ? (
                <MenuItemButton onSelect={() => { setSourceMenu(undefined); void markSourceReadFromCard(source) }}>{t('view.sourceMarkRead')}</MenuItemButton>
              ) : null}
              {source.removed ? null : (
                <MenuItemButton onSelect={() => { setSourceMenu(undefined); void toggleSource(source) }}>{source.enabled ? t('view.sourcePause') : t('view.sourceResume')}</MenuItemButton>
              )}
              <MenuItemButton danger disabled={source.entryCount === 0} onSelect={() => { setSourceMenu(undefined); void clearSourceFromCard(source) }}>{t('view.sourceClear')}</MenuItemButton>
              {source.removed ? null : (
                <MenuItemButton danger onSelect={() => { setSourceMenu(undefined); setRemoveTarget(source) }}>{t('view.sourceRemove')}</MenuItemButton>
              )}
            </Menu>
          </div>
        </div>
      </article>
    )
  }

  const renderGroup = (group: Group) => {
    const key = groupKeyOf(group)
    const collapsed = collapsedGroups[key] === true
    const contentId = `inbox-group-${key.replace(/[^A-Za-z0-9_-]/gu, '-')}`
    return (
      <section key={key} className={css.group} data-inbox-group={key} data-inbox-group-removed={group.removed ? 'true' : undefined}>
        <div className={css.groupHeader}>
          <div className={css.groupHead}>
            <button
              type="button"
              className={css.groupToggle}
              title={groupLabel(group)}
              aria-expanded={!collapsed}
              aria-controls={contentId}
              onClick={() => { toggleGroup(group) }}
              data-inbox-group-toggle={key}
            >
              <span className={css.chevron} aria-hidden="true">
                {collapsed ? <IconChevronRightOutlineRegular size={13} /> : <IconChevronDownOutlineRegular size={13} />}
              </span>
              <span className={css.groupName}>{groupLabel(group)}</span>
              {group.removed ? <span className={css.tag}>{t('view.sourceRemovedTag')}</span> : !group.enabled ? <span className={css.tag}>{t('view.healthPaused')}</span> : null}
              <span className={css.groupCount}>{group.needRead > 0
                ? t('view.groupNeedRead', { need: String(group.needRead), unread: String(group.unread) })
                : group.unread > 0 ? t('view.groupUnread', { count: String(group.unread) }) : t('view.groupTotal', { count: String(group.total) })}</span>
            </button>
            {group.sourceId === undefined ? null : (
              <Menu
                open={groupMenu === key}
                align="end"
                portal
                onClose={() => { setGroupMenu(undefined) }}
                anchor={(
                  <button
                    type="button"
                    className={css.groupMenu}
                    aria-haspopup="menu"
                    aria-expanded={groupMenu === key}
                    aria-label={t('view.groupActions')}
                    onClick={() => { setGroupMenu(groupMenu === key ? undefined : key) }}
                    data-inbox-group-menu={key}
                  >
                    <IconEllipsisOutlineRegular size={16} />
                  </button>
                )}
              >
                {group.unread > 0 ? (
                  <MenuItemButton onSelect={() => { setGroupMenu(undefined); void markGroupRead(group) }}>{t('view.markSourceRead')}</MenuItemButton>
                ) : null}
                <MenuItemButton danger onSelect={() => { setGroupMenu(undefined); void clearGroup(group) }}>{t('view.clearSourceEntries')}</MenuItemButton>
              </Menu>
            )}
          </div>
          <div className={css.groupMeta}>
            <span>{t('view.groupLatest', { time: when(group.latestAt, language) })}</span>
            <span>·</span>
            <span>{t('view.groupTotal', { count: String(group.total) })}</span>
            <span className={css.spacer} />
            <button type="button" className={css.groupAction} onClick={() => { openSourceEntries(group.sourceId) }} data-inbox-group-view={key}>{t('view.viewAllEntries')}</button>
          </div>
        </div>
        {collapsed ? null : (
          <>
            <div className={css.groupEntries} id={contentId}>
              {group.entries.map(item => renderEntry(item, true))}
            </div>
            {group.hasMore ? (
              <div className={css.groupMore}>
                <button
                  type="button"
                  className={css.groupMoreButton}
                  onClick={() => { void loadGroupMore(group) }}
                  disabled={loadingGroup === key}
                  data-inbox-group-more={key}
                >
                  {loadingGroup === key
                    ? t('view.loadingMore')
                    : t('view.groupLoadMore', { count: String(group.total - group.entries.length) })}
                </button>
              </div>
            ) : null}
          </>
        )}
      </section>
    )
  }

  return (
    <div ref={pageRef} className={css.page} data-inbox-page>
      <TabBar
        tabs={tabs}
        active={tab}
        onSelect={changeTab}
        tools={(
          <div className={css.tools} data-inbox-tools>
            {tab !== 'sources' && (
              <span className={css.searchWrap}>
                <input
                  type="search"
                  className={css.search}
                  value={query}
                  onChange={event => { setQuery(event.target.value) }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return
                    const next = query
                    setSearch(next)
                    void loadCurrent({ search: next })
                  }}
                  placeholder={t('view.search')}
                  aria-label={t('view.search')}
                />
                {query !== '' && (
                  <button type="button" className={css.searchClear} onClick={clearSearch} aria-label={t('view.clearSearch')} data-inbox-search-clear>×</button>
                )}
              </span>
            )}
            {tab !== 'sources' && <button type="button" className={css.button} onClick={() => { setDialog('link'); setDialogError(undefined) }}>{t('view.addLink')}</button>}
            {tab === 'inbox' && <button type="button" className={`${css.button} ${css.primary}`} onClick={() => { void refresh() }} disabled={busy || running}>{t('view.refresh')}</button>}
            {tab === 'sources' && <button type="button" className={css.button} onClick={() => { setDialog('opml'); setDialogError(undefined) }}>{t('view.importOpml')}</button>}
            {tab === 'sources' && <button type="button" className={`${css.button} ${css.primary}`} onClick={() => { setDialog('source'); setDialogError(undefined) }}>{t('view.addSource')}</button>}
            <button type="button" className={css.button} onClick={() => { setSettingsDraft(settings); setDialog('settings'); setDialogError(undefined) }}>{t('view.settings')}</button>
          </div>
        )}
      />
      {(error ?? sourceError) !== undefined && (
        <div className={css.errorRow}>
          <LocalFailure title={t('view.failedGeneric')} message={(error ?? sourceError) as string} detailLabel={t('view.diagnostic')} data-inbox-error />
          {permissionDenied && <button type="button" className={css.button} data-inbox-error-manage onClick={() => { openManagement('permissions') }}>{t('view.managePermissions')}</button>}
        </div>
      )}
      {tab !== 'sources' && listFailure !== undefined && (
        <div className={css.errorRow} data-inbox-list-stale>
          <LocalFailure
            title={t('view.loadFailed')}
            detailLabel={t('view.diagnostic')}
            data-inbox-error
            {...(listFailure.code === undefined ? {} : { code: listFailure.code })}
            {...(listFailure.message === undefined ? {} : { message: listFailure.message })}
            action={<button type="button" className={css.button} onClick={() => { void loadCurrent() }} data-inbox-list-retry>{t('view.retry')}</button>}
          />
        </div>
      )}
      {tab === 'sources' ? (
        !sourcesLoaded ? (
          <EmptyState title={t('view.loading')} data-inbox-sources-loading />
        ) : sourceReadFailure !== undefined ? (
          sourceReadFailure.kind === 'not-approved' || sourceReadFailure.kind === 'undeclared'
            ? <EmptyState title={t('view.sourcesNotReadTitle')} body={t('view.sourcesNotReadBody')} data-inbox-sources-failure={sourceReadFailure.kind} />
            : (
              <ReadFailure
                kind={sourceReadFailure.kind}
                title={t('view.loadFailed')}
                detailLabel={t('view.diagnostic')}
                {...(sourceReadFailure.code === undefined ? {} : { code: sourceReadFailure.code })}
                {...(sourceReadFailure.message === undefined ? {} : { message: sourceReadFailure.message })}
                data-inbox-sources-failure={sourceReadFailure.kind}
                retry={<button type="button" className={css.button} onClick={() => { void loadSources() }} data-inbox-sources-retry>{t('view.retry')}</button>}
              />
            )
        ) : activeSources.length === 0 && removedSources.length === 0 ? (
          <div className={css.sources} data-inbox-sources ref={sourcesRef}>
            <EmptyState
              title={t('view.sourcesEmptyTitle')}
              body={t('view.sourcesEmptyBody')}
              action={<button type="button" className={css.button} onClick={() => { setDialog('source'); setDialogError(undefined) }} data-inbox-sources-empty-add>{t('view.emptyAddSource')}</button>}
              data-inbox-sources-empty
            />
          </div>
        ) : (
        <div className={css.sources} data-inbox-sources ref={sourcesRef}>
          <div className={css.sourcesSummary} data-inbox-sources-summary>
            <span className={css.sourcesTotal}>{t('view.sourcesSummary', { total: String(health.total) })}</span>
            <span className={css.healthPill} data-tone="ok">{t('view.healthOk')} {health.ok}</span>
            <span className={css.healthPill} data-tone="error">{t('view.healthError')} {health.error}</span>
            <span className={css.healthPill} data-tone="paused">{t('view.healthPaused')} {health.paused}</span>
          </div>
          {activeSources.map(source => renderSource(source))}
          {removedSources.length > 0 ? (
            <section className={css.removedSection} data-inbox-removed-sources>
              <h2 className={css.sectionTitle}>{t('view.removedSources')}</h2>
              <p className={css.sourcesHint}>{t('view.removedSourcesHint')}</p>
              {removedSources.map(source => renderSource(source))}
            </section>
          ) : null}
        </div>
        )
      ) : (
        <div className={css.body} data-inbox-body>
          <aside ref={listRef} tabIndex={-1} className={`${css.list} ${selected !== undefined ? css.listHidden : ''}`} data-inbox-list>
            <div className={css.filters}>
              {(['all', 'need', 'unread'] as const).map((value) => {
                const label = value === 'all' ? t('view.all') : value === 'need' ? t('view.needRead') : t('view.unread')
                const count = value === 'need' ? counts.needRead : value === 'unread' ? counts.unread : counts.all
                return (
                  <button key={value} type="button" className={`${css.chip} ${filter === value ? css.chipActive : ''}`} aria-pressed={filter === value} onClick={() => { setFilter(value) }} data-inbox-filter={value}>
                    {label}
                    {value === 'all' || count === 0 ? null : <span className={css.filterCount} data-inbox-filter-count={value}>{count}</span>}
                  </button>
                )
              })}
              <span className={css.spacer} />
              <select className={css.select} value={kind} onChange={event => { setSourceFilter(''); setKind(event.target.value) }} aria-label={t('view.kindAll')}>
                <option value="">{t('view.kindAll')}</option>
                <option value="github">{t('view.kindGithub')}</option>
                <option value="rss">{t('view.kindRss')}</option>
                <option value="manual">{t('view.kindManual')}</option>
              </select>
            </div>
            {sourceFilter !== '' ? (
              <div className={css.sourceFilter} data-inbox-source-filter>
                <span>{t('view.sourceFilter', { name: sourceFilterName })}</span>
                <button type="button" className={css.sourceFilterClear} onClick={() => { setSourceFilter(''); setKind('') }} aria-label={t('view.clearFilters')} data-inbox-source-filter-clear>×</button>
              </div>
            ) : null}
            <div className={css.listSummary} data-inbox-summary>
              <span className={css.listSummaryText}>{readFailure !== undefined
                ? t('view.notReadSummary')
                : tab === 'inbox'
                  ? <>{filteredNeedRead > 0
                      ? t('view.listSummary', { total: String(total), needRead: String(filteredNeedRead), unread: String(filteredUnread) })
                      : t('view.listSummaryUnread', { total: String(total), unread: String(filteredUnread) })}{searchActive && layout === 'source' ? ` · ${t('view.searchTimeOrder')}` : ''}</>
                  : t('view.listSummaryPlain', { total: String(total) })}</span>
              <span className={css.listActions}>
                {grouped && groups.length > 0 ? (
                  <button type="button" className={css.collapseAll} onClick={toggleAllGroups} data-inbox-collapse-all>
                    {allCollapsed ? t('view.expandAll') : t('view.collapseAll')}
                  </button>
                ) : null}
                {tab === 'inbox' ? (
                  <span className={css.layoutSwitch} role="group" aria-label={t('view.layout')}>
                    <button type="button" className={`${css.layoutButton} ${layout === 'source' ? css.layoutActive : ''}`} aria-pressed={layout === 'source'} onClick={() => { setLayout('source') }} data-inbox-layout="source">{t('view.bySource')}</button>
                    <button type="button" className={`${css.layoutButton} ${layout === 'time' ? css.layoutActive : ''}`} aria-pressed={layout === 'time'} onClick={() => { setLayout('time') }} data-inbox-layout="time">{t('view.byTime')}</button>
                  </span>
                ) : null}
              </span>
            </div>
            <div className={css.entries} ref={rowsRef}>
              {readFailure !== undefined ? (
                readFailure.kind === 'not-approved' || readFailure.kind === 'undeclared'
                  ? (
                    <EmptyState
                      title={readFailure.kind === 'undeclared' ? t('view.notReadUndeclaredTitle') : t('view.notReadTitle')}
                      body={readFailure.kind === 'undeclared' ? t('view.notReadUndeclaredBody') : t('view.notReadBody')}
                      data-inbox-read-failure={readFailure.kind}
                    />
                  )
                  : (
                    <ReadFailure
                      kind={readFailure.kind}
                      title={t('view.loadFailed')}
                      detailLabel={t('view.diagnostic')}
                      {...(readFailure.code === undefined ? {} : { code: readFailure.code })}
                      {...(readFailure.message === undefined ? {} : { message: readFailure.message })}
                      data-inbox-read-failure={readFailure.kind}
                      retry={<button type="button" className={css.button} onClick={() => { void loadCurrent() }} data-inbox-read-retry>{t('view.retry')}</button>}
                    />
                  )
              ) : !entriesLoaded || !sourcesLoaded ? <EmptyState title={t('view.loading')} data-inbox-loading /> : entries.length === 0 && groups.length === 0 ? (
                <EmptyState
                  title={emptyCopy.title}
                  body={emptyCopy.body}
                  action={emptyKind === 'first' ? (
                    <div className={css.actions}>
                      <button type="button" className={css.button} onClick={() => { changeTab('sources') }} data-inbox-empty-sources>{t('view.emptyAddSource')}</button>
                      <button type="button" className={css.button} onClick={() => { setDialog('link'); setDialogError(undefined) }} data-inbox-empty-add-link>{t('view.addLink')}</button>
                    </div>
                  ) : emptyKind === 'ready' ? (
                    <div className={css.actions}>
                      <button type="button" className={css.button} onClick={() => { void refresh() }} disabled={busy || running} data-inbox-empty-refresh>{t('view.refreshNow')}</button>
                      <button type="button" className={css.button} onClick={() => { changeTab('sources') }} data-inbox-empty-sources>{t('view.manageSources')}</button>
                    </div>
                  ) : emptyKind === 'paused' ? (
                    <button type="button" className={css.button} onClick={() => { changeTab('sources') }} data-inbox-empty-sources>{t('view.manageSources')}</button>
                  ) : emptyKind === 'filtered' ? (
                    <button type="button" className={css.button} onClick={() => { setFilter('all'); setKind(''); setSourceFilter('') }} data-inbox-clear-filters>{t('view.clearFilters')}</button>
                  ) : emptyKind === 'search' ? (
                    <button type="button" className={css.button} onClick={clearSearch} data-inbox-clear-search>{t('view.clearSearch')}</button>
                  ) : (
                    <div className={css.actions}>
                      <button type="button" className={css.button} onClick={() => { changeTab('inbox') }} data-inbox-empty-inbox>{t('view.emptySavedInbox')}</button>
                      <button type="button" className={css.button} onClick={() => { setDialog('link'); setDialogError(undefined) }} data-inbox-empty-add-link>{t('view.addLink')}</button>
                    </div>
                  )}
                  data-inbox-empty={emptyKind}
                />
              ) : grouped ? groups.map(group => renderGroup(group)) : entries.map(item => renderEntry(item, false))}
              {!grouped && entries.length > 0 && entries.length < total ? (
                <button type="button" className={css.button} onClick={() => { void loadMore() }} disabled={loadingMore} data-inbox-load-more>
                  {loadingMore ? t('view.loadingMore') : t('view.loadMore')}
                </button>
              ) : null}
            </div>
          </aside>
          <section
            ref={readerRef}
            tabIndex={-1}
            className={`${css.reader} ${selected === undefined ? css.readerEmpty : ''}`}
            data-inbox-reader
            aria-label={entry?.title ?? t('view.selectEntry')}
          >
            {selected === undefined ? (
              <div className={css.readerWelcome} data-inbox-reader-empty>
                <IconQueueOutlineRegular size={28} className={css.readerWelcomeIcon} />
                <p className={css.readerWelcomeTitle}>{t('view.selectEntry')}</p>
                <p className={css.readerWelcomeBody}>{t('view.selectHint')}</p>
              </div>
            ) : readerError !== undefined ? (
              <ReadFailure
                kind="other"
                title={t('view.readerFailed')}
                detailLabel={t('view.diagnostic')}
                message={readerError}
                data-inbox-reader-error
                retry={(
                  <div className={css.actions}>
                    <button type="button" className={css.button} onClick={() => { void open(selected) }} data-inbox-reader-retry>{t('view.retry')}</button>
                    <button type="button" className={css.button} onClick={closeReader} data-inbox-reader-back>{t('view.back')}</button>
                  </div>
                )}
              />
            ) : entry === undefined ? (
              <EmptyState title={t('view.loading')} data-inbox-reader-loading />
            ) : (
              <div className={css.readerBody}>
                <div className={css.readerHead}>
                  <button type="button" className={css.back} onClick={closeReader} data-inbox-back>{t('view.back')}</button>
                  <span className={css.sourceSmall}>{sourceName(entry.sourceId)}</span>
                  <span className={css.spacer} />
                  {entry.favorite ? <span className={css.readerFavorite} data-inbox-favorite>★ {t('view.favorite')}</span> : null}
                  <span className={css.meta}>{when(entry.publishedAt ?? entry.fetchedAt, language)}</span>
                </div>
                <h1 className={css.readerTitle}>{entry.title}</h1>
                <div className={css.readerMeta}>
                  {taskRef === undefined ? null : taskLink?.state === 'alive'
                    ? <ObjectReference object={taskRef} typeLabel={t('view.taskRef')} title={taskLink.title ?? taskRef.id} onOpen={() => { navigation?.open({ appId: 'todo', record: { appId: 'todo', kind: 'task', id: taskRef.id }, view: 'detail' }) }} attrs={{ 'data-inbox-task-ref': taskRef.id }} />
                    : <span className={css.tag} data-inbox-task-link={taskLink?.state ?? 'checking'}>{taskLink === undefined ? t('view.taskChecking') : taskLink.state === 'missing' ? t('view.taskMissing') : t('view.linkUnknown')}</span>}
                  {noteRef === undefined ? null : noteLink?.state === 'alive'
                    ? <ObjectReference object={noteRef} typeLabel={t('view.noteRef')} title={noteLink.title ?? noteRef.id} onOpen={() => { navigation?.open({ appId: 'notes', record: { appId: 'notes', kind: 'note', id: noteRef.id }, view: 'editor' }) }} attrs={{ 'data-inbox-note-ref': noteRef.id }} />
                    : <span className={css.tag} data-inbox-note-link={noteLink?.state ?? 'checking'}>{noteLink === undefined ? t('view.noteChecking') : noteLink.state === 'missing' ? t('view.noteMissing') : t('view.linkUnknown')}</span>}
                </div>
                {(taskRef !== undefined || noteRef !== undefined) && (
                  <details className={css.objectIds} data-inbox-object-ids>
                    <summary>{t('view.objectIds')}</summary>
                    {taskRef === undefined ? null : <code>{`${taskRef.appId}/${taskRef.type}/${taskRef.id}`}</code>}
                    {noteRef === undefined ? null : <code>{`${noteRef.appId}/${noteRef.type}/${noteRef.id}`}</code>}
                  </details>
                )}
                <div className={css.actions}>
                  <div className={css.actionGroup}>
                    {externalHref !== undefined && <a className={css.button} href={externalHref} target="_blank" rel="noreferrer">{t('view.open')} ↗</a>}
                    <button type="button" className={css.button} onClick={() => { void toggleRead() }}>{entry.readAt === undefined ? t('view.markRead') : t('view.markUnread')}</button>
                    <button type="button" className={css.button} onClick={() => { void favorite() }}>{entry.favorite ? t('view.unfavorite') : t('view.favorite')}</button>
                    <label className={css.readingMode}>
                      <span>{t('view.readingMode')}</span>
                      <select
                        value={readingMode}
                        onChange={(event) => { void setReadingMode(event.target.value as 'inherit' | 'need' | 'browse') }}
                        data-inbox-reading-mode
                      >
                        <option value="inherit">{t('view.readingInherit', { mode: sourceNeedRead ? t('view.readingNeed') : t('view.readingBrowse') })}</option>
                        <option value="need">{t('view.readingNeed')}</option>
                        <option value="browse">{t('view.readingBrowse')}</option>
                      </select>
                    </label>
                  </div>
                  <span className={css.spacer} />
                  <div className={css.actionGroup}>
                    <button type="button" className={css.button} onClick={() => { void convertToTask() }} disabled={linking || (taskRef !== undefined && taskLink === undefined) || taskLink?.state === 'alive'}>{taskRef === undefined ? t('view.task') : taskLink === undefined ? t('view.taskChecking') : taskLink.state === 'alive' ? t('view.taskDone') : taskLink.state === 'missing' ? t('view.taskReconvert') : t('view.taskRecheck')}</button>
                    <button type="button" className={css.button} onClick={() => { void convertToNote() }} disabled={linking || (noteRef !== undefined && noteLink === undefined) || noteLink?.state === 'alive'}>{noteRef === undefined ? t('view.note') : noteLink === undefined ? t('view.noteChecking') : noteLink.state === 'alive' ? t('view.noteDone') : noteLink.state === 'missing' ? t('view.noteReconvert') : t('view.noteRecheck')}</button>
                  </div>
                </div>
                <div className={css.content} data-inbox-reader-content>{renderMarkdown(entry.content, {
                    externalLinks: true,
                    renderCodeBlock: block => (
                      <FenceCodeBlock lang={block.lang} code={block.code} streaming={false} labels={{ copyLabel: t('markdown.copy'), copiedLabel: t('markdown.copied') }} />
                    ),
                  })}</div>
              </div>
            )}
          </section>
        </div>
      )}
      <Modal
        open={removeTarget !== undefined}
        onClose={() => { if (!busy) setRemoveTarget(undefined) }}
        title={t('view.sourceRemove')}
        tone="warning"
        closeLabel={t('view.close')}
        footer={(
          <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setRemoveTarget(undefined) }}>{t('view.cancel')}</Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => { if (removeTarget !== undefined) void removeSource(removeTarget) }} data-inbox-source-remove-confirm>{t('view.sourceRemove')}</Button>
          </>
        )}
      >
        <p>{t('view.confirmRemoveSource', { name: removeTarget === undefined ? '' : displaySourceName(removeTarget) })}</p>
      </Modal>
      <Modal open={dialog !== undefined} onClose={closeDialog} title={dialogTitle ?? ''} closeLabel={t('view.close')}>
        {dialog === undefined ? null : (
          <div data-inbox-dialog={dialog}>
            {dialog === 'link' && (
              <div className={css.form}>
                <label>{t('view.url')}<input data-modal-autofocus value={draft.url} onChange={event => { setDraft({ ...draft, url: event.target.value }) }} /></label>
                <label>{t('view.title')}<input value={draft.title} onChange={event => { setDraft({ ...draft, title: event.target.value }) }} placeholder={t('view.titleHint')} /></label>
                <div className={css.formActions}><button type="button" className={css.button} onClick={closeDialog}>{t('view.cancel')}</button><button type="button" className={`${css.button} ${css.primary}`} onClick={() => { void submitLink() }} disabled={busy || !/^https?:\/\//u.test(draft.url.trim())}>{t('view.add')}</button></div>
              </div>
            )}
            {dialog === 'source' && (
              <div className={css.form}>
                <label>{t('view.kind')}<select value={draft.kind} onChange={event => { setDraft({ ...draft, kind: event.target.value }) }}><option value="rss">RSS</option><option value="github">GitHub</option></select></label>
                <label>{t('view.url')}<input data-modal-autofocus value={draft.url} onChange={event => { setDraft({ ...draft, url: event.target.value }) }} /></label>
                <label>{t('view.name')}<input value={draft.name} onChange={event => { setDraft({ ...draft, name: event.target.value }) }} /></label>
                {draft.kind === 'github' && <label>{t('view.repo')}<input value={draft.repo} onChange={event => { setDraft({ ...draft, repo: event.target.value }) }} placeholder="owner/repo" /></label>}
                <label>{t('view.interval')}<input type="number" min="0" value={draft.interval} onChange={event => { setDraft({ ...draft, interval: event.target.value }) }} /></label>
                <label>{t('view.readingMode')}<select value={draft.needRead ? 'need' : 'browse'} onChange={event => { setDraft({ ...draft, needRead: event.target.value === 'need' }) }} data-inbox-source-need-read-input><option value="need">{t('view.readingNeed')}</option><option value="browse">{t('view.readingBrowse')}</option></select></label>
                <div className={css.formActions}><button type="button" className={css.button} onClick={closeDialog}>{t('view.cancel')}</button><button type="button" className={`${css.button} ${css.primary}`} onClick={() => { void submitSource() }} disabled={busy}>{t('view.add')}</button></div>
              </div>
            )}
            {dialog === 'sourceEdit' && editTarget !== undefined && (
              <div className={css.form}>
                <label>{t('view.name')}<input data-modal-autofocus value={editDraft.name} onChange={event => { setEditDraft({ ...editDraft, name: event.target.value }) }} /></label>
                <label>{t('view.interval')}<input type="number" min="0" value={editDraft.interval} onChange={event => { setEditDraft({ ...editDraft, interval: event.target.value }) }} /></label>
                <label>{t('view.readingMode')}<select value={editDraft.needRead ? 'need' : 'browse'} onChange={event => { setEditDraft({ ...editDraft, needRead: event.target.value === 'need' }) }} data-inbox-source-edit-need-read><option value="need">{t('view.readingNeed')}</option><option value="browse">{t('view.readingBrowse')}</option></select></label>
                <div className={css.formActions}><button type="button" className={css.button} onClick={closeDialog}>{t('view.cancel')}</button><button type="button" className={`${css.button} ${css.primary}`} onClick={() => { void submitSourceEdit() }} disabled={busy}>{t('view.save')}</button></div>
              </div>
            )}
            {dialog === 'opml' && (
              <div className={css.form}>
                <label>{t('view.opmlLabel')}<textarea data-modal-autofocus rows={8} value={draft.opml} onChange={event => { setDraft({ ...draft, opml: event.target.value }) }} placeholder={t('view.opmlPlaceholder')} /></label>
                <div className={css.formActions}><button type="button" className={css.button} onClick={closeDialog}>{t('view.cancel')}</button><button type="button" className={`${css.button} ${css.primary}`} onClick={() => { void submitOpml() }} disabled={busy || draft.opml.trim() === ''}>{t('view.import')}</button></div>
              </div>
            )}
            {dialog === 'settings' && settingsDraft !== undefined && (
              <div className={css.form}>
                <label>{t('view.retentionDays')}<input type="number" value={settingsDraft.retentionDays} onChange={event => { setSettingsDraft({ ...settingsDraft, retentionDays: Number(event.target.value) }) }} /></label>
                <label>{t('view.maxEntries')}<input type="number" value={settingsDraft.maxEntries} onChange={event => { setSettingsDraft({ ...settingsDraft, maxEntries: Number(event.target.value) }) }} /></label>
                <label>{t('view.maxBytes')}<input type="number" value={settingsDraft.maxBytes} onChange={event => { setSettingsDraft({ ...settingsDraft, maxBytes: Number(event.target.value) }) }} /></label>
                <label>{t('view.githubInterval')}<input type="number" value={Math.round(settingsDraft.githubRefreshMs / 60_000)} onChange={event => { setSettingsDraft({ ...settingsDraft, githubRefreshMs: Number(event.target.value) * 60_000 }) }} /></label>
                <label>{t('view.feedInterval')}<input type="number" value={Math.round(settingsDraft.feedRefreshMs / 60_000)} onChange={event => { setSettingsDraft({ ...settingsDraft, feedRefreshMs: Number(event.target.value) * 60_000 }) }} /></label>
                <div className={css.formActions}>
                  <button type="button" className={css.button} onClick={() => { closeDialog() }}>{t('view.cancel')}</button>
                  <button type="button" className={`${css.button} ${css.primary}`} onClick={() => { void submitSettings() }} disabled={busy}>{t('view.saveSettings')}</button>
                </div>
              </div>
            )}
            {dialog === 'settings' && settingsDraft === undefined ? (
              settingsError === undefined
                ? <div className={css.form} data-inbox-settings-loading><p>{t('view.loading')}</p></div>
                : (
                  <LocalFailure
                    title={t('view.settingsLoadFailed')}
                    message={settingsError}
                    detailLabel={t('view.diagnostic')}
                    data-inbox-settings-error
                    action={<button type="button" className={css.button} onClick={() => { void loadSettings() }}>{t('view.retry')}</button>}
                  />
                )
            ) : null}
            {dialogError !== undefined && <LocalFailure title={t('view.failedGeneric')} message={dialogError} detailLabel={t('view.diagnostic')} data-inbox-dialog-error />}
          </div>
        )}
      </Modal>
      <NoticeLayer items={notice === undefined ? [] : [notice]} label={t('view.notices')} />
      {confirmDialog}
    </div>
  )
}
