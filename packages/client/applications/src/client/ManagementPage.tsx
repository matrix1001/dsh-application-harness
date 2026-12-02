/**
 * The application area's management page: a page one level above the
 * application page, with its own header, its own persistent application list
 * and the four areas the target design names (status, permissions, data and
 * settings). It is not a second application page: the application tabs, the
 * conversation pane and the application's own menu belong to the app level,
 * and the page has its own navigation instead. The application frame stays
 * mounted underneath (hidden by the area), so drafts, selections and scroll
 * positions survive; selecting an application here only changes the subject of
 * the detail, never the application the area will return to.
 *
 * The page's list is the navigation: search, sort, the current application's
 * "in use" marker, and the cross-application queues for confirmations and
 * running work. The detail shows one application and its four areas. Nothing
 * here approves anything by itself: grants, revocations and confirmation
 * answers are the shell's commands, whose real results the page re-reads.
 * @module @matrix1001/dsh-application-harness-client-applications/client/ManagementPage
 */
import { createElement, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import {
  Button, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconGlobeOutlineRegular, Tooltip,
} from '@matrix1001/dsh-application-harness-client-chrome'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { AppDataExport, AppDataImportPreview, AppDataImportResult, AppDataInfo, AppDataPruneResult, AppDataRestorePreview, AppDataRestoreResult, AppInfo, Caller, ConfirmationDecision, DelegationInfo, OperationPolicy, TaskState } from '@matrix1001/dsh-application-harness-host-bridge/client'
import type {
  ApplicationSettingsProps, ApplicationView, ApplicationViewProps, ManageRequest, ManageTab,
} from './contract.ts'
import type { AreaNotice } from './notices.ts'
import type { ApplicationsState } from './shell.ts'
import { StatusControl } from './StatusControl.tsx'
import { AppIcon } from './AppIcon.tsx'
import { StatusBadge } from './StatusBadge.tsx'
import { reasonLabel } from './reason.ts'
import { confirmationSentence, describeNeed, displayDescription, displayName,
  hasPage, hasSettings, historyInto, statusOf, statusView, type NeedDescription } from './model.ts'
import { ConfirmationsList, HistoryList, NeedsList, PoliciesList, ProcessList } from './Lists.tsx'
import { NETWORK_SETTING_SCROLL_KEY, manageScrollKey, type ManageScrollMemory } from './manage.ts'
import { NETWORK_PROXY_INPUT_ID, NetworkSettings, type NetworkProxySection } from './NetworkSettings.tsx'
import { AreaSettings, type AreaSettingsRemote } from './AreaSettings.tsx'
import { useSurfaceScroll } from './surface-scroll.ts'
import { FailureNote } from './ManagementFailureNote.tsx'
import { ManagementDataTab } from './ManagementDataTab.tsx'
import { ManagementDeveloperTab } from './ManagementDeveloperTab.tsx'
import type { InfoSection } from './ManagementInfoTypes.ts'
import { ManagementModelTab } from './ManagementModelTab.tsx'
import { ManagementStatusTab } from './ManagementStatusTab.tsx'
import type { ApplicationsKey } from './locales.ts'
import css from './ApplicationsArea.module.css'
import listCss from './ApplicationsLists.module.css'

/** The four management areas, in render order (settings is dropped when the application has none). */
const MANAGE_AREAS: readonly { readonly key: ManageTab; readonly label: ApplicationsKey }[] = [
  { key: 'status', label: 'area.status' },
  { key: 'permissions', label: 'area.permissions' },
  { key: 'data', label: 'area.data' },
  { key: 'settings', label: 'area.settings' },
]

/** The areas one application actually has (settings only when it registers any). */
function areasOf(view: ApplicationView | undefined): readonly ManageTab[] {
  return MANAGE_AREAS.filter(area => area.key !== 'settings' || hasSettings(view)).map(area => area.key)
}

/** The area a detail opens at when the caller names none that exists. */
export function defaultTab(): ManageTab {
  return 'status'
}

/** The id the detail's area panel carries, and the tabs point at. */
const PANEL_ID = 'applications-manage-panel'

/** One area tab's element id (the tab/panel pair a screen reader reads together). */
function areaTabId(appId: string, area: ManageTab): string {
  return `applications-manage-${appId}-${area}`
}

/** The order one attention-needing application sorts at (lower first). */
function attentionRank(app: AppInfo, t: TranslateNS<'applications'>): number {
  switch (statusView(app, t).tone) {
    case 'error': return 0
    case 'warn': return 1
    case 'idle': return 2
    default: return 3
  }
}

/** What the page renders from and every command it can run. */
export interface ManagementPageProps {
  readonly state: ApplicationsState
  readonly views: ReadonlyMap<string, ApplicationView>
  readonly request: ManageRequest
  /** Whether the area content width is narrow enough for list/detail pages (below WIDE). */
  readonly narrow: boolean
  /** The application the area would show after leaving this page. */
  readonly currentApp: AppInfo | undefined
  /** Its registration, for the current application's display name. */
  readonly currentView: ApplicationView | undefined
  /** The user's saved tab order, the default order of the list. */
  /** Move between the list and one application's detail, and between areas. */
  readonly onNavigate: (request: ManageRequest) => void
  /** Return to the current application page. */
  readonly onReturn: () => void
  /** The shell-level notices shown by the management header's status control. */
  readonly notices: readonly AreaNotice[]
  /** Open one application's page (a real application switch). */
  readonly onOpenApp: (appId: string) => void
  /** The application network proxy form; undefined when the platform settings client is not mounted. */
  readonly networkProxy: () => ConfigForm<NetworkProxySection> | undefined
  /** The area-level settings host commands. */
  readonly areaSettings: AreaSettingsRemote
  /** The props one application's settings page is rendered with. */
  readonly settingsProps: (appId: string) => ApplicationSettingsProps
  /** The props one application's page is rendered with (the debug form uses its call pair). */
  readonly viewProps: (appId: string) => ApplicationViewProps
  /** Where the page remembers its scroll positions (the framework instance owns it). */
  readonly scroll: ManageScrollMemory
  readonly loadHistory: (appId?: string) => void
  /** Read the host's background-task projections. */
  readonly loadTasks: () => void
  /** Read one application's unified-store data facts. */
  readonly loadDataInfo: (appId: string) => Promise<AppDataInfo>
  /** Rebuild the unified store file and reclaim free pages (whole-database maintenance). */
  readonly compactData?: () => Promise<{ byteSize?: number }>
  /** Preview restoring one application from a whole-database backup. */
  readonly restorePreview: (appId: string, backupPath: string) => Promise<AppDataRestorePreview>
  /** Restore one application from a backup. */
  readonly restoreData: (appId: string, planId: string, requestId: string) => Promise<AppDataRestoreResult>
  /** Export one application's unified-store namespace (JSON download). */
  readonly exportData: (appId: string) => Promise<AppDataExport>
  /** Validate one application JSON import before any write. */
  readonly previewDataImport: (appId: string, json: string) => Promise<AppDataImportPreview>
  /** Import one application JSON after a pre-import backup. */
  readonly importData: (appId: string, planId: string, requestId: string) => Promise<AppDataImportResult>
  /** Retry the reload an import could not complete (the app stays held). */
  readonly reloadImportedData?: (appId: string) => Promise<void>
  /** Delete old pre-import snapshots beyond the newest keep (explicit action). */
  readonly pruneBackups?: (keep: number) => Promise<AppDataPruneResult>
  readonly loadGrants: () => void
  readonly loadPolicies: () => void
  readonly loadConfirmations: () => void
  readonly setPolicy: (appId: string, op: string, policy: OperationPolicy) => Promise<boolean>
  readonly setActivation: (appId: string, activation: 'enabled' | 'disabled') => Promise<boolean>
  /** Run one application's declared health check now (the status area's check action). */
  readonly checkHealth: (appId: string) => Promise<boolean>
  readonly setAppModel: (appId: string, selection: { provider: string; model: string } | null) => Promise<boolean>
  readonly loadModelCatalog: () => Promise<import('@matrix1001/dsh-application-harness-host-bridge/client').ModelCatalog>
  readonly loadModelUsage: (appId: string) => Promise<import('@matrix1001/dsh-application-harness-host-bridge/client').ModelUsageSummary>
  readonly loadModelLimits: (appId: string) => Promise<import('@matrix1001/dsh-application-harness-host-bridge/client').ModelLimits>
  readonly setModelLimits: (appId: string, limits: import('@matrix1001/dsh-application-harness-host-bridge/client').ModelLimits) => Promise<boolean>
  readonly grant: (caller: Caller, capabilities: readonly string[]) => Promise<boolean>
  readonly revoke: (caller: Caller, selector?: string) => Promise<boolean>
  readonly answer: (id: string, decision: ConfirmationDecision) => Promise<boolean>
  /** Withdraw a pending confirmation. */
  readonly cancelConfirmation: (id: string) => Promise<boolean>
  /** Subscribe to one application's change notices (a delegation state change re-reads its list). */
  readonly subscribeChanges?: (appId: string, listener: () => void) => () => void
  /** Read the host's delegation records (the permissions area). */
  readonly delegations: (appId?: string) => Promise<readonly DelegationInfo[]>
  /** End one delegation on the human's request. */
  readonly cancelDelegation: (id: string, appId?: string) => Promise<DelegationInfo>
  /** Show the Session that executes one delegation. */
  readonly openDelegation: (id: string, appId?: string) => Promise<boolean>
  readonly t: TranslateNS<'applications'>
}

/** What the page shows when a row is selected from the list. */
type QueueKind = 'confirmations' | 'running' | 'delegations'

/**
 * Render the management page.
 * @param props - the state, the request, the application underneath and the commands.
 * @returns the page element.
 */
export function ManagementPage(props: ManagementPageProps): ReactNode {
  const { state, views, request, narrow, currentApp, currentView, t } = props
  const apps = state.apps
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<'order' | 'name' | 'status'>('order')
  const [queue, setQueue] = useState<QueueKind>()
  const [delegationRows, setDelegationRows] = useState<readonly DelegationInfo[]>([])
  const [delegationsReading, setDelegationsReading] = useState(false)
  const [delegationsFailed, setDelegationsFailed] = useState(false)
  const loadDelegations = useCallback((): void => {
    setDelegationsReading(true)
    setDelegationsFailed(false)
    void props.delegations().then((rows) => {
      setDelegationRows(rows)
      setDelegationsReading(false)
    }).catch(() => {
      setDelegationsFailed(true)
      setDelegationsReading(false)
    })
  }, [props.delegations])
  const [developerOpen, setDeveloperOpen] = useState(request.focus === 'debug')
  const [healthRun, setHealthRun] = useState<{ readonly appId: string; readonly failed: boolean }>()
  const searchRef = useRef<HTMLInputElement>(null)
  const backRef = useRef<HTMLButtonElement>(null)
  const previousApp = useRef<string | undefined>(request.appId)
  const opened = useRef(false)

  const runningTasks = state.tasks.filter(task => task.state === 'running' || task.state === 'cancelling')
  const delegationNeeds = delegationRows.filter(record => record.status === 'needs-person')
  const counts = {
    confirmations: state.confirmations.length,
    running: state.runningCalls.length + runningTasks.length,
    delegations: delegationNeeds.length,
  }
  // A failed queue read is itself a reason to open the queue: its retry lives there.
  const attention = {
    confirmations: state.confirmationsFailed,
    running: state.tasksFailed,
    delegations: delegationsFailed,
  }

  // A queue that empties while it is open must not keep an empty page.
  useEffect(() => {
    if (queue === 'confirmations' && counts.confirmations === 0 && !attention.confirmations) setQueue(undefined)
    if (queue === 'running' && counts.running === 0 && !attention.running) setQueue(undefined)
    if (queue === 'delegations' && counts.delegations === 0 && !attention.delegations && !delegationsReading) setQueue(undefined)
  }, [queue, counts.confirmations, counts.running, counts.delegations, attention.confirmations, attention.running, attention.delegations, delegationsReading])

  // The page reads the cross-application queues and the chosen application's
  // detail facts; every read is the shell's own command.
  useEffect(() => { props.loadConfirmations() }, [props.loadConfirmations])
  useEffect(() => { props.loadTasks() }, [props.loadTasks])
  useEffect(() => { loadDelegations() }, [loadDelegations])
  useEffect(() => { if (request.focus === 'delegations') setQueue('delegations') }, [request.focus])

  const networkForm = props.networkProxy()
  const setting = request.setting
  const explicit = request.appId === undefined ? undefined : apps?.find(app => app.id === request.appId)
  const selected = setting !== undefined ? undefined : explicit ?? (request.appId === undefined && !narrow ? currentApp : undefined)
  const selectedView = selected === undefined ? undefined : views.get(selected.id)
  const areas = areasOf(selectedView)
  const area = request.tab !== undefined && areas.includes(request.tab) ? request.tab : defaultTab()
  const view: 'list' | 'detail' | 'split' = narrow
    ? (queue !== undefined || setting !== undefined || explicit !== undefined ? 'detail' : 'list')
    : 'split'

  // The requested sub-section (the header's history/debug shortcuts) is a
  // property of the entry, not of the area selection; opening another app
  // resets the developer fold.
  useEffect(() => { setDeveloperOpen(request.focus === 'debug') }, [request.appId, request.focus])

  // Each area reads what it shows when it opens.
  useEffect(() => {
    if (selected === undefined) return
    if (area === 'permissions') props.loadGrants()
    if (area === 'data') props.loadHistory(selected.id)
  }, [selected?.id, area, props.loadGrants, props.loadHistory])

  // A new page (or a new application) moves focus into the page; a later area
  // click keeps focus on the tab the human used. The application frame is
  // hidden underneath, so the element that opened the page is not a stable
  // focus target: the page's own search, back action or area tab is.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (setting !== undefined) {
        // The area-level settings page is the one detail with a text control of
        // its own: focus the proxy field (or the back action when it is not
        // rendered) instead of the application search.
        const control = document.getElementById(NETWORK_PROXY_INPUT_ID)
        if (control !== null) control.focus()
        else backRef.current?.focus()
        opened.current = true
      } else if (!opened.current) {
        opened.current = true
        if (narrow && request.appId !== undefined) backRef.current?.focus()
        else if (!narrow && request.appId !== undefined) {
          const tab = document.getElementById(areaTabId(request.appId, area))
          ;(tab ?? searchRef.current)?.focus()
        } else searchRef.current?.focus()
      } else if (narrow && view === 'detail' && request.appId !== previousApp.current) {
        backRef.current?.focus()
      }
      previousApp.current = request.appId
    }, 0)
    return () => { clearTimeout(timer) }
  }, [view, narrow, queue, request.appId, setting, area])

  // The page is not a modal: Escape is its own "back one level" action.
  // Menus, open nested dialogs and text fields keep the key they already own.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const element = event.target instanceof Element ? event.target : undefined
      if (element !== undefined
        && element.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]') !== null) return
      event.preventDefault()
      if (narrow && view === 'detail') {
        setQueue(undefined)
        props.onNavigate({ tab: defaultTab() })
      } else {
        props.onReturn()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [narrow, view, props])

  const rows = useMemo(() => {
    const ordered = apps ?? []
    const needle = query.trim().toLocaleLowerCase()
    const matched = needle === ''
      ? ordered
      : ordered.filter((app) => {
        const name = displayName(app, views.get(app.id))
        const description = displayDescription(app, views.get(app.id))
        return `${name}\n${description}\n${app.id}`.toLocaleLowerCase().includes(needle)
      })
    if (sort === 'order') return matched
    const sorted = [...matched]
    if (sort === 'name') {
      sorted.sort((left, right) => displayName(left, views.get(left.id)).localeCompare(displayName(right, views.get(right.id)), undefined, { sensitivity: 'base' }))
    } else {
      sorted.sort((left, right) => attentionRank(left, t) - attentionRank(right, t)
        || displayName(left, views.get(left.id)).localeCompare(displayName(right, views.get(right.id)), undefined, { sensitivity: 'base' }))
    }
    return sorted
  }, [apps, query, sort, views, t])

  const selectedId = explicit?.id ?? (queue === undefined && setting === undefined && !narrow ? currentApp?.id : undefined)

  const selectApp = (appId: string): void => {
    setQueue(undefined)
    props.onNavigate({ appId, tab: defaultTab() })
  }
  const selectQueue = (kind: QueueKind): void => {
    setQueue(kind)
  }
  const backToList = (): void => {
    setQueue(undefined)
    props.onNavigate({ tab: defaultTab() })
  }
  const selectArea = (next: ManageTab): void => {
    if (selected === undefined) return
    props.onNavigate({ appId: selected.id, tab: next })
  }
  const runHealthCheck = (appId: string): void => {
    setHealthRun({ appId, failed: false })
    void props.checkHealth(appId).then((ok) => {
      setHealthRun(ok ? undefined : { appId, failed: true })
    }).catch(() => { setHealthRun({ appId, failed: true }) })
  }
  const currentName = currentApp === undefined ? undefined : displayName(currentApp, currentView)
  const headerSubject = setting === 'area' ? t('manage.area') : currentName

  return (
    <section
      className={css.managePage}
      data-manage-page
      data-narrow={narrow ? 'true' : undefined}
      data-view={view}
      aria-label={t('manage.title')}
    >
      <header className={css.manageHeader} data-manage-header>
        <Tooltip label={t('manage.returnApp', { name: currentName ?? currentApp?.id ?? '' })} delayMs={500}>
          <button
            type="button"
            className={css.manageHeaderIcon}
            data-manage-return
            aria-label={t('manage.returnApp', { name: currentName ?? currentApp?.id ?? '' })}
            onClick={props.onReturn}
          >
            <IconChevronLeftOutlineRegular size={16} />
          </button>
        </Tooltip>
        <h1 className={css.manageHeaderTitle} data-manage-page-title>
          {t('manage.title')}
          {headerSubject !== undefined && <span className={css.manageHeaderCurrent} data-manage-current-name>{` / ${headerSubject}`}</span>}
        </h1>
        <span className={css.manageHeaderSpacer} />
        <StatusControl notices={props.notices} panelId="app-status-panel-manage" t={t} />
      </header>

      {state.error !== undefined && (
        <FailureNote title={t('manage.errorTitle')} detail={state.error} detailLabel={t('manage.diagnostic')} data-manage-error />
      )}

      <div className={css.manageMain}>
        <ManageAppList
          loading={apps === undefined}
          rows={rows}
          total={apps?.length ?? 0}
          views={views}
          query={query}
          onQuery={setQuery}
          sort={sort}
          onSort={setSort}
          selectedId={selectedId}
          currentId={currentApp?.id}
          queue={queue}
          counts={counts}
          attention={attention}
          onSelect={selectApp}
          onQueue={selectQueue}
          setting={setting}
          onSetting={() => { setQueue(undefined); props.onNavigate({ setting: 'area' }) }}
          searchRef={searchRef}
          scroll={props.scroll}
          t={t}
        />
        {view !== 'list' && (
          <div className={css.manageDetailPane} data-manage-detail-pane>
            {setting !== undefined ? (
              <ManageNetworkSetting
                form={networkForm}
                areaSettings={props.areaSettings}
                narrow={narrow}
                onBackToList={backToList}
                backRef={backRef}
                scroll={props.scroll}
                t={t}
              />
            ) : queue !== undefined ? (
              <ManageQueue
                {...props}
                kind={queue}
                narrow={narrow}
                onBackToList={backToList}
                backRef={backRef}
                delegationRows={delegationNeeds}
                delegationsReading={delegationsReading}
                delegationsFailed={delegationsFailed}
                loadDelegations={loadDelegations}
              />
            ) : selected !== undefined ? (
              <ManageDetail
                {...props}
                app={selected}
                view={selectedView}
                area={area}
                areas={areas}
                current={selected.id === currentApp?.id}
                focus={request.focus}
                developerOpen={developerOpen}
                onDeveloperToggle={setDeveloperOpen}
                narrow={narrow}
                onBackToList={backToList}
                onArea={selectArea}
                onOpenApp={props.onOpenApp}
                healthRun={healthRun}
                runHealthCheck={runHealthCheck}
                backRef={backRef}
                t={t}
              />
            ) : (
              <p className={css.manageEmpty} data-manage-empty>{t('manage.noSelection')}</p>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

/** The persistent application list: the page's own navigation. */
function ManageAppList({
  loading, rows, total, views, query, onQuery, sort, onSort, selectedId, currentId, queue, counts,
  setting, onSetting, onSelect, onQueue, searchRef, scroll, t, attention,
}: {
  readonly loading: boolean
  readonly rows: readonly AppInfo[]
  readonly total: number
  readonly views: ReadonlyMap<string, ApplicationView>
  readonly query: string
  readonly onQuery: (value: string) => void
  readonly sort: 'order' | 'name' | 'status'
  readonly onSort: (value: 'order' | 'name' | 'status') => void
  readonly selectedId: string | undefined
  readonly currentId: string | undefined
  readonly queue: QueueKind | undefined
  readonly counts: { readonly confirmations: number; readonly running: number; readonly delegations: number }
  readonly attention: { readonly confirmations: boolean; readonly running: boolean; readonly delegations: boolean }
  /** Which area-level settings page the list's fixed entry currently shows. */
  readonly setting: 'area' | undefined
  /** Open the area-level settings page. */
  readonly onSetting: () => void
  readonly onSelect: (appId: string) => void
  readonly onQueue: (kind: QueueKind) => void
  readonly searchRef: RefObject<HTMLInputElement | null>
  readonly scroll: ManageScrollMemory
  readonly t: TranslateNS<'applications'>
}): ReactNode {
  const list = useRef<HTMLDivElement>(null)
  useSurfaceScroll(list, { key: 'list', ready: true, memory: scroll })
  return (
    <aside className={css.manageListPane} data-manage-list-pane aria-label={t('area.list')}>
      <div className={css.manageListTools}>
        <div className={css.manageSearchRow}>
          <input
            ref={searchRef}
            className={css.manageSearch}
            data-manage-search
            type="search"
            value={query}
            placeholder={t('manage.search')}
            aria-label={t('manage.search')}
            onChange={(event) => { onQuery(event.target.value) }}
          />
          {query !== '' && (
            <button type="button" className={css.manageSearchClear} data-manage-search-clear aria-label={t('manage.clear')} onClick={() => { onQuery('') }}>×</button>
          )}
        </div>
        <label className={css.manageSortRow}>
          <span>{t('manage.sort')}</span>
          <select data-manage-sort aria-label={t('manage.sort')} value={sort} onChange={(event) => { onSort(event.target.value as 'order' | 'name' | 'status') }}>
            <option value="order">{t('manage.sortOrder')}</option>
            <option value="name">{t('manage.sortName')}</option>
            <option value="status">{t('manage.sortStatus')}</option>
          </select>
        </label>
      </div>
      <div className={css.manageListScroll} ref={list} data-manage-list-scroll>
        {(counts.confirmations > 0 || attention.confirmations) && (
          <button
            type="button"
            className={css.manageQueueEntry}
            data-manage-queue="confirmations"
            aria-pressed={queue === 'confirmations'}
            onClick={() => { onQueue('confirmations') }}
          >
            <span>{t('manage.pending')}</span>
            <span className={css.manageQueueCount}>{counts.confirmations}</span>
          </button>
        )}
        {(counts.running > 0 || attention.running) && (
          <button
            type="button"
            className={css.manageQueueEntry}
            data-manage-queue="running"
            aria-pressed={queue === 'running'}
            onClick={() => { onQueue('running') }}
          >
            <span>{t('manage.running')}</span>
            <span className={css.manageQueueCount}>{counts.running}</span>
          </button>
        )}
        {(counts.delegations > 0 || attention.delegations) && (
          <button
            type="button"
            className={css.manageQueueEntry}
            data-manage-queue="delegations"
            aria-pressed={queue === 'delegations'}
            onClick={() => { onQueue('delegations') }}
          >
            <span>{t('manage.delegations')}</span>
            <span className={css.manageQueueCount}>{counts.delegations}</span>
          </button>
        )}
        <p className={listCss.sectionTitle} data-manage-list-title>{t('manage.apps', { count: String(total) })}</p>
        {loading
          ? <p className={listCss.hint} data-manage-loading>{t('loading')}</p>
          : rows.length === 0
            ? <p className={listCss.hint} data-manage-search-empty>{query === '' ? t('state.empty') : t('manage.searchEmpty')}</p>
            : (
              <ul className={css.manageRows} data-manage-list>
                {rows.map((app) => {
                  const view = views.get(app.id)
                  const name = displayName(app, view)
                  const current = app.id === currentId
                  return (
                    <li key={app.id}>
                      <button
                        type="button"
                        className={css.manageRow}
                        data-manage-row={app.id}
                        data-status={statusOf(app)}
                        data-selected={selectedId === app.id ? 'true' : undefined}
                        aria-current={selectedId === app.id ? 'true' : undefined}
                        onClick={() => { onSelect(app.id) }}
                      >
                        <AppIcon view={view} size={20} />
                        <span className={css.manageRowMain}>
                          <span className={css.manageRowName}>{name}</span>
                          <span className={css.manageRowDesc}>{displayDescription(app, view)}</span>
                        </span>
                        {current && <span className={css.manageCurrent}>{t('manage.current')}</span>}
                        {!hasPage(view) && <span className={css.manageRowHint}>{t('manage.noPage')}</span>}
                        <StatusBadge compact runtime={app.runtime} status={statusOf(app)} {...(app.health === undefined ? {} : { health: app.health })} activation={app.activation} {...(app.reason === undefined ? {} : { reason: app.reason })} t={t} />
                        <IconChevronRightOutlineRegular size={16} className={css.manageRowChevron} />
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
      </div>
      <div className={css.manageListFoot} data-manage-list-foot>
        <button
          type="button"
          className={css.manageListSetting}
          data-manage-setting="area"
          aria-current={setting === 'area' ? 'true' : undefined}
          onClick={onSetting}
        >
          <IconGlobeOutlineRegular size={16} />
          <span>{t('manage.area')}</span>
        </button>
      </div>
    </aside>
  )
}

/** The cross-application queue the fixed list entries open. */
function ManageQueue(props: ManagementPageProps & {
  readonly kind: QueueKind
  readonly narrow: boolean
  readonly onBackToList: () => void
  readonly backRef: RefObject<HTMLButtonElement | null>
  readonly delegationRows: readonly DelegationInfo[]
  readonly delegationsReading: boolean
  readonly delegationsFailed: boolean
  readonly loadDelegations: () => void
}): ReactNode {
  const { kind, state, views, answer, cancelConfirmation, viewProps, loadTasks, loadConfirmations, scroll, narrow, onBackToList, backRef, t } = props
  const body = useRef<HTMLDivElement>(null)
  useSurfaceScroll(body, { key: `queue:${kind}`, ready: true, memory: scroll })
  const runningTasks = state.tasks.filter(task => task.state === 'running' || task.state === 'cancelling')
  const [delegationBusy, setDelegationBusy] = useState<string>()
  const [delegationError, setDelegationError] = useState<string>()
  const openDelegation = async (id: string): Promise<void> => {
    setDelegationBusy(id)
    setDelegationError(undefined)
    const ok = await props.openDelegation(id)
    if (!ok) setDelegationError(t('delegations.failed'))
    setDelegationBusy(undefined)
  }
  const endDelegation = async (id: string): Promise<void> => {
    setDelegationBusy(id)
    setDelegationError(undefined)
    try {
      await props.cancelDelegation(id)
      props.loadDelegations()
    } catch {
      setDelegationError(t('delegations.failed'))
    } finally {
      setDelegationBusy(undefined)
    }
  }
  return (
    <section className={css.manageQueue} data-manage-queue-view={kind}>
      <header className={css.manageQueueHead}>
        {narrow && (
          <button type="button" className={css.manageBack} data-manage-back ref={backRef} onClick={onBackToList}>
            <IconChevronLeftOutlineRegular size={14} /> {t('manage.backToList')}
          </button>
        )}
        <h2 className={css.manageQueueTitle}>{kind === 'confirmations' ? t('manage.queue.confirmations') : kind === 'running' ? t('manage.queue.running') : t('manage.queue.delegations')}</h2>
      </header>
      <div className={css.manageQueueBody} ref={body} data-manage-queue-body>
        {kind === 'confirmations' && (
          <section data-manage-confirmations>
          <ConfirmationsList
            confirmations={state.confirmations}
            answer={answer}
            cancelConfirmation={cancelConfirmation}
            sentence={request => confirmationSentence(request, state.apps ?? [], views, t)}
            loaded={state.confirmationsLoaded}
            reading={state.confirmationsReading}
            failed={state.confirmationsFailed}
            onRetry={loadConfirmations}
            t={t}
          />
          </section>
        )}
        {kind === 'running' && (
          <>
            <section className={css.manageSection} data-manage-active-tasks>
              <p className={listCss.sectionTitle}>{t('tasks.all')}</p>
              <ul className={listCss.records}>
                {state.runningCalls.map(call => {
                  const app = state.apps?.find(candidate => candidate.id === call.appId)
                  const name = app === undefined ? call.appId : displayName(app, views.get(app.id))
                  return (
                    <li key={call.requestId} className={listCss.record} data-manage-active-task={call.requestId}>
                      <p className={listCss.recordMessage}><code>{call.op}</code> · {name}</p>
                      <p className={css.caption}>{t('tasks.started', { time: new Date(call.startedAt).toLocaleTimeString() })}</p>
                      <button type="button" className={css.debugToggle} data-manage-active-task-cancel onClick={() => { viewProps(call.appId).cancel(call.requestId) }}>{t('tasks.cancel')}</button>
                    </li>
                  )
                })}
              </ul>
              {state.runningCalls.length === 0 && <p className={listCss.hint}>{t('tasks.empty')}</p>}
            </section>
            <section className={css.manageSection} data-manage-background-tasks>
              <p className={listCss.sectionTitle}>{t('tasks.background')}</p>
              {state.tasksFailed && (
                <button type="button" className={css.debugToggle} data-manage-tasks-retry onClick={loadTasks}>{t('tasks.retry')}</button>
              )}
              {state.tasksReading && <p className={css.caption} data-manage-tasks-reading>{t('tasks.loading')}</p>}
              <ul className={listCss.records}>
                {runningTasks.map(task => {
                  const app = state.apps?.find(candidate => candidate.id === task.appId)
                  const name = app === undefined ? task.appId : displayName(app, views.get(app.id))
                  return (
                    <li key={task.taskId} className={listCss.record} data-manage-background-task={task.taskId}>
                      <p className={listCss.recordMessage}>{task.title} · {name}</p>
                      <p className={css.caption}>{taskStateLabel(t, task.state)}{task.progress === undefined ? '' : ` · ${task.progress.message}`}</p>
                      <button type="button" className={css.debugToggle} data-manage-background-task-cancel onClick={() => { viewProps(task.appId).cancelTask?.(task.taskId) }}>{t('tasks.cancel')}</button>
                    </li>
                  )
                })}
              </ul>
              {runningTasks.length === 0 && <p className={listCss.hint}>{t('tasks.none')}</p>}
            </section>
          </>
        )}
        {kind === 'delegations' && (
          <section className={css.manageSection} data-manage-delegations>
            {props.delegationsFailed && (
              <button type="button" className={css.debugToggle} data-manage-delegations-retry onClick={props.loadDelegations}>{t('reads.retry')}</button>
            )}
            {props.delegationsReading && <p className={css.caption} data-manage-delegations-reading>{t('reads.loading')}</p>}
            {delegationError !== undefined && <p className={css.needError} role="alert" data-manage-delegations-error>{delegationError}</p>}
            {props.delegationRows.length === 0
              ? <p className={listCss.hint} data-manage-delegations-empty>{t('delegations.empty')}</p>
              : (
                <ul className={listCss.records}>
                  {props.delegationRows.map((record) => {
                    const app = state.apps?.find(candidate => candidate.id === record.appId)
                    const name = app === undefined ? record.appId : displayName(app, views.get(app.id))
                    const question = record.latestReport?.question ?? record.latestReport?.summary ?? record.title
                    const busy = delegationBusy === record.id
                    return (
                      <li key={record.id} className={listCss.record} data-manage-delegation={record.id}>
                        <p className={listCss.recordMessage}>{name} · {record.title}</p>
                        <p className={listCss.recordMessage} data-manage-delegation-question>{t('delegations.question', { question })}</p>
                        <div className={listCss.actions}>
                          <Button type="button" size="sm" disabled={busy} data-manage-delegation-open onClick={() => { void openDelegation(record.id) }}>
                            {t('delegations.openSession')}
                          </Button>
                          <Button type="button" size="sm" disabled={busy} data-manage-delegation-end onClick={() => { void endDelegation(record.id) }}>
                            {t('delegations.end')}
                          </Button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
          </section>
        )}
      </div>
    </section>
  )
}

/** The area-level settings page: the application network proxy. */
function ManageNetworkSetting(props: {
  readonly form: ConfigForm<NetworkProxySection> | undefined
  readonly areaSettings: AreaSettingsRemote
  readonly narrow: boolean
  readonly onBackToList: () => void
  readonly backRef: RefObject<HTMLButtonElement | null>
  readonly scroll: ManageScrollMemory
  readonly t: TranslateNS<'applications'>
}): ReactNode {
  const body = useRef<HTMLDivElement>(null)
  useSurfaceScroll(body, { key: NETWORK_SETTING_SCROLL_KEY, ready: true, memory: props.scroll })
  return (
    <section className={css.manageDetail} data-manage-setting-detail="area">
      {props.narrow && (
        <div className={css.manageBackRow}>
          <button type="button" className={css.manageBack} data-manage-back ref={props.backRef} onClick={props.onBackToList}>
            <IconChevronLeftOutlineRegular size={14} /> {props.t('manage.backToList')}
          </button>
        </div>
      )}
      <div className={css.manageDetailHead}>
        <span className={css.manageSettingIcon} aria-hidden="true"><IconGlobeOutlineRegular size={24} /></span>
        <div className={css.manageDetailMain}>
          <h2 className={css.manageDetailTitle} data-manage-setting-title>{props.t('manage.area')}</h2>
          <p className={css.manageDetailDesc}>{props.t('manage.areaDesc')}</p>
        </div>
      </div>
      <div className={css.manageSettingBody} ref={body} data-manage-setting-body>
        <NetworkSettings form={props.form} t={props.t} />
        <AreaSettings remote={props.areaSettings} t={props.t} />
      </div>
    </section>
  )
}

/** One application's detail: identity, status facts, the four areas and the settings host. */
function ManageDetail(props: ManagementPageProps & {
  readonly app: AppInfo
  readonly view: ApplicationView | undefined
  readonly area: ManageTab
  readonly areas: readonly ManageTab[]
  readonly current: boolean
  readonly focus: ManageRequest['focus']
  readonly developerOpen: boolean
  readonly onDeveloperToggle: (open: boolean) => void
  readonly narrow: boolean
  readonly onBackToList: () => void
  readonly onArea: (area: ManageTab) => void
  readonly onOpenApp: (appId: string) => void
  readonly healthRun: { readonly appId: string; readonly failed: boolean } | undefined
  readonly runHealthCheck: (appId: string) => void
  readonly backRef: RefObject<HTMLButtonElement | null>
}): ReactNode {
  const {
    app, view, area, areas, current, focus, developerOpen, onDeveloperToggle, narrow, onBackToList,
    onArea, onOpenApp, healthRun, runHealthCheck, backRef, settingsProps, t,
  } = props
  const body = useRef<HTMLDivElement>(null)
  useSurfaceScroll(body, {
    key: area === 'settings' ? undefined : manageScrollKey(app.id, area),
    ready: true,
    memory: props.scroll,
  })
  // The header's "Call history" shortcut lands on the data area's history
  // section; the read may still be in flight, so the section exists (loading)
  // and is scrolled into view after this area paints.
  useEffect(() => {
    if (area !== 'data' || focus !== 'history') return undefined
    const timer = setTimeout(() => {
      body.current?.querySelector<HTMLElement>('[data-manage-history]')?.scrollIntoView?.({ block: 'start' })
    }, 0)
    return () => { clearTimeout(timer) }
  }, [area, focus, app.id])
  return (
    <section className={css.manageDetail} data-manage-detail data-app-id={app.id}>
      {narrow && (
        <div className={css.manageBackRow}>
          <button type="button" className={css.manageBack} data-manage-back ref={backRef} onClick={onBackToList}>
            <IconChevronLeftOutlineRegular size={14} /> {t('manage.backToList')}
          </button>
        </div>
      )}
      <div className={css.manageDetailHead}>
        <AppIcon view={view} size={24} />
        <div className={css.manageDetailMain}>
          <h2 className={css.manageDetailTitle} data-manage-detail-name>{displayName(app, view)}</h2>
          <p className={css.manageDetailDesc}>{displayDescription(app, view)}</p>
        </div>
        {current && <span className={css.manageCurrent}>{t('manage.current')}</span>}
        <StatusBadge runtime={app.runtime} status={statusOf(app)} {...(app.health === undefined ? {} : { health: app.health })} activation={app.activation} {...(app.reason === undefined ? {} : { reason: app.reason })} t={t} />
        {!current && hasPage(view) && (
          <Button size="sm" variant="outline" data-manage-open-app onClick={() => { onOpenApp(app.id) }}>
            {t('manage.openApp')}
          </Button>
        )}
        {!hasPage(view) && <span className={css.manageRowHint}>{t('manage.noPage')}</span>}
      </div>

      <div
        className={css.manageHealth}
        data-manage-health
        data-runtime={app.runtime}
        data-health={app.health}
        data-activation={app.activation}
        {...(app.reason === undefined ? {} : { 'data-reason': app.reason })}
      >
        {app.reason !== undefined && <span className={css.manageHealthReason} data-health-reason>{reasonLabel(app.reason, t)}</span>}
        {(app.reason !== undefined || app.detail !== undefined) && (
          <details className={css.manageDiagnostic} data-manage-diagnostic>
            <summary>{t('manage.diagnostic')}</summary>
            {app.reason !== undefined && <code data-health-reason-code>{app.reason}</code>}
            {app.detail !== undefined && <span data-health-detail>{app.detail}</span>}
          </details>
        )}
        <span className={css.manageHealthActions}>
          <Button
            size="sm"
            variant="outline"
            data-health-check
            disabled={healthRun?.appId === app.id && !healthRun.failed}
            onClick={() => { runHealthCheck(app.id) }}
          >
            {healthRun?.appId === app.id && !healthRun.failed ? t('health.checking') : t('health.check')}
          </Button>
        </span>
        {healthRun?.appId === app.id && healthRun.failed && (
          <span className={css.manageHealthError} role="alert" data-health-error>{t('health.checkFailed')}</span>
        )}
      </div>

      <nav className={css.manageTabs} role="tablist" aria-label={t('area.list')}>
        {MANAGE_AREAS.filter(entry => areas.includes(entry.key)).map(entry => (
          <button
            key={entry.key}
            type="button"
            role="tab"
            id={areaTabId(app.id, entry.key)}
            data-manage-tab={entry.key}
            tabIndex={entry.key === area ? 0 : -1}
            aria-selected={entry.key === area}
            aria-controls={PANEL_ID}
            onClick={() => { onArea(entry.key) }}
            onKeyDown={(event) => { onAreaKey(event, areas, area, app.id, onArea) }}
          >
            {t(entry.label)}
          </button>
        ))}
      </nav>

      <div
        className={css.manageBody}
        ref={body}
        data-manage-body
        data-manage-tab={area}
        role="tabpanel"
        id={PANEL_ID}
        aria-labelledby={areaTabId(app.id, area)}
      >
        <div data-manage-area="status" hidden={area !== 'status'}>
          <StatusArea
            {...props}
            app={app}
            view={view}
            active={area === 'status'}
            developerOpen={developerOpen}
            onDeveloperToggle={onDeveloperToggle}
            t={t}
          />
        </div>
        <div data-manage-area="permissions" hidden={area !== 'permissions'}>
          <PermissionsArea {...props} app={app} view={view} active={area === 'permissions'} t={t} />
        </div>
        <div data-manage-area="data" hidden={area !== 'data'}>
          <DataArea {...props} app={app} view={view} active={area === 'data'} focus={focus} t={t} />
        </div>
        {view?.Settings !== undefined && (
          <div className={css.settingsHost} data-manage-settings style={{ display: area === 'settings' ? 'flex' : 'none' }}>
            {createElement(view.Settings, { ...settingsProps(app.id), key: app.id })}
          </div>
        )}
      </div>
    </section>
  )
}

/** Status and version: facts, activation and the developer's folded declarations. */
function StatusArea(props: ManagementPageProps & {
  readonly app: AppInfo
  readonly view: ApplicationView | undefined
  readonly active: boolean
  readonly developerOpen: boolean
  readonly onDeveloperToggle: (open: boolean) => void
}): ReactNode {
  return (
    <>
      <InfoTab {...props} section="status" active={props.active} />
      <details
        className={css.manageDeveloper}
        data-manage-developer
        open={props.developerOpen}
        onToggle={(event) => { props.onDeveloperToggle(event.currentTarget.open) }}
      >
        <summary>{props.t('manage.developer')}</summary>
        <InfoTab {...props} section="developer" />
      </details>
    </>
  )
}

/** Permissions and connections: needs, policies, model and delegations. */
function PermissionsArea(props: ManagementPageProps & {
  readonly app: AppInfo
  readonly view: ApplicationView | undefined
  readonly active: boolean
}): ReactNode {
  const { app, view } = props
  return (
    <>
      <PermissionsTab {...props} app={app} />
      <InfoTab {...props} app={app} view={view} section="model" active={props.active} />
      <DelegationsTab {...props} app={app} />
    </>
  )
}

/** Data and records: the store facts, exports, background tasks and call history. */
function DataArea(props: ManagementPageProps & {
  readonly app: AppInfo
  readonly view: ApplicationView | undefined
  readonly active: boolean
  readonly focus: ManageRequest['focus']
}): ReactNode {
  return (
    <>
      <InfoTab {...props} section="data" active={props.active} />
      <TasksTab state={props.state} app={props.app} viewProps={props.viewProps} loadTasks={props.loadTasks} t={props.t} />
      <HistoryTab {...props} app={props.app} />
    </>
  )
}

/** Area keyboard navigation (the WAI-ARIA tablist model), with the DOM focus following the selection. */
function onAreaKey(
  event: KeyboardEvent<HTMLButtonElement>,
  areas: readonly ManageTab[],
  current: ManageTab,
  appId: string,
  onArea: (area: ManageTab) => void,
): void {
  const index = areas.indexOf(current)
  const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
  const next = step !== 0
    ? areas[(index + step + areas.length) % areas.length]
    : event.key === 'Home' ? areas[0]
      : event.key === 'End' ? areas[areas.length - 1]
        : undefined
  if (next === undefined) return
  event.preventDefault()
  onArea(next)
  const target = event.currentTarget.ownerDocument.getElementById(areaTabId(appId, next))
  target?.focus()
  target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
}

/** 权限: what this application may use, whom it may call, and who may reach it. */
function PermissionsTab(props: ManagementPageProps & { readonly app: AppInfo }): ReactNode {
  const { app, state, views, grant, revoke, setPolicy, t } = props
  const caller: Caller = { kind: 'app', appId: app.id }
  const describe = (need: string): NeedDescription => describeNeed(need, state.apps ?? [], views, t)
  return (
    <>
      <NeedsList
        title={t('perm.capabilities')}
        empty={t('perm.noCapabilities')}
        caller={caller}
        needs={app.needs}
        grants={state.grants}
        describe={describe}
        grant={grant}
        revoke={revoke}
        loaded={state.grantsLoaded}
        reading={state.grantsReading}
        failed={state.grantsFailed}
        onRetry={props.loadGrants}
        t={t}
      />
      {app.process === undefined ? null : <ProcessList process={app.process} t={t} />}
      <PoliciesList
        app={app}
        policies={state.policies}
        setPolicy={setPolicy}
        loaded={state.policiesLoaded}
        reading={state.policiesReading}
        failed={state.policiesFailed}
        onRetry={props.loadPolicies}
        t={t}
      />
    </>
  )
}

/** 历史: the calls whose TARGET is this application (never a global window presented as its own). */
function HistoryTab(props: ManagementPageProps & { readonly app: AppInfo }): ReactNode {
  const { app, state, t } = props
  // The shell loads history FOR THIS TARGET and drops a late answer for a
  // target the page left; the list still guards the old array so a switch
  // never paints A's records under B's name.
  const current = state.historyTarget === app.id
  const records = current ? historyInto(state.history, app.id) : []
  return (
    <section className={css.manageSection} data-manage-history>
      <p className={listCss.sectionTitle}>{t('history.title')}</p>
      <p className={css.caption}>{t('history.scope', { count: records.length })}</p>
      <HistoryList
        records={records}
        loaded={current && state.historyLoaded}
        reading={state.historyReading && state.historyTarget === app.id}
        failed={state.historyFailed && current}
        onRetry={() => { props.loadHistory(app.id) }}
        t={t}
      />
    </section>
  )
}

const TASK_STATE_KEYS: Record<TaskState, ApplicationsKey> = {
  running: 'tasks.state.running',
  cancelling: 'tasks.state.cancelling',
  succeeded: 'tasks.state.succeeded',
  failed: 'tasks.state.failed',
  cancelled: 'tasks.state.cancelled',
  interrupted: 'tasks.state.interrupted',
}

function taskStateLabel(t: TranslateNS<'applications'>, state: TaskState): string {
  return t(TASK_STATE_KEYS[state])
}

/** 任务: the calls this application has in flight and the latest progress they reported. */
/** The label the management list shows for one delegation state. */
function delegationStateLabel(t: TranslateNS<'applications'>, record: DelegationInfo): string {
  if (record.status === 'pending') return t('delegation.state.pending')
  if (record.status === 'active') return t('delegation.state.active')
  if (record.status === 'needs-person') return t('delegation.state.needsPerson')
  switch (record.outcome) {
    case 'completed': return t('delegation.state.completed')
    case 'failed': return t('delegation.state.failed')
    case 'cancelled': return t('delegation.state.cancelled')
    case 'interrupted': return t('delegation.state.interrupted')
    default: return t('delegation.state.unavailable')
  }
}

/**
 * 委托: the host's delegation records for THIS application. The list is read
 * when the tab opens (the platform record is the source of truth; a page never
 * caches outcomes), and the actions are the platform's own — open the bound
 * execution Session, or end the delegation. The page does not show the
 * Session transcript, and the report content is untrusted application data.
 */
function DelegationsTab(props: ManagementPageProps & { readonly app: AppInfo }): ReactNode {
  const { app, delegations, cancelDelegation, openDelegation, t } = props
  const [records, setRecords] = useState<readonly DelegationInfo[]>([])
  const [loaded, setLoaded] = useState(false)
  const [failed, setFailed] = useState(false)
  const [busyId, setBusyId] = useState<string>()
  const [error, setError] = useState<string>()
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const load = (): void => {
    setFailed(false)
    void delegations(app.id).then((value) => {
      setRecords(value)
      setLoaded(true)
    }).catch(() => { setFailed(true); setLoaded(true) })
  }
  const loadRef = useRef(load)
  loadRef.current = load
  const scheduleReload = useCallback(() => {
    clearTimeout(debounce.current)
    debounce.current = setTimeout(() => { loadRef.current() }, 200)
  }, [])
  useEffect(() => {
    setLoaded(false)
    load()
    // The application identity is the load key; a newer read supersedes the old list.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the read is keyed by the app alone
  }, [app.id])
  useEffect(() => {
    const off = props.subscribeChanges?.(app.id, scheduleReload)
    return () => {
      off?.()
      clearTimeout(debounce.current)
    }
  }, [app.id, props.subscribeChanges, scheduleReload])
  const act = (id: string, action: () => Promise<unknown>): void => {
    setBusyId(id)
    setError(undefined)
    void action().then(() => {
      setBusyId(undefined)
      load()
    }).catch((reason: unknown) => {
      setBusyId(undefined)
      setError(reason instanceof Error ? reason.message : String(reason))
    })
  }
  return (
    <section className={css.manageSection} data-manage-delegations>
      {!loaded && <p className={css.caption} data-manage-delegations-loading>{t('delegation.loading')}</p>}
      {loaded && failed && (
        <button type="button" className={css.debugToggle} data-manage-delegations-retry onClick={load}>{t('delegation.retry')}</button>
      )}
      {error === undefined ? null : <FailureNote title={t('manage.delegationsFailed')} detail={error} detailLabel={t('manage.diagnostic')} data-manage-delegations-error />}
      {loaded && !failed && records.length === 0 && (
        <p className={css.caption} data-manage-delegations-empty>{t('delegation.empty')}</p>
      )}
      {records.length === 0 ? null : (
        <ul className={listCss.records}>
          {records.map(record => (
            <li key={record.id} className={listCss.record} data-manage-delegation={record.id}>
              <p className={listCss.recordMessage}>{record.title}</p>
              <p className={css.caption} data-manage-delegation-state={record.status}>
                {delegationStateLabel(t, record)}
                {record.latestReport === undefined ? '' : ` · ${record.latestReport.summary}`}
              </p>
              {record.latestReport?.question === undefined ? null : (
                <p className={css.caption} data-manage-delegation-question>
                  {t('delegation.question')} {record.latestReport.question}
                </p>
              )}
              {record.sessionId === undefined ? null : (
                <p className={css.caption} data-manage-delegation-session>{record.sessionId}</p>
              )}
              {record.status === 'pending'
                ? <p className={css.caption} data-manage-delegation-pending>{t('delegation.pendingHint')}</p>
                : null}
              <div className={css.developActions}>
                {record.sessionId === undefined ? null : (
                  <button
                    type="button"
                    className={css.debugToggle}
                    data-manage-delegation-open
                    disabled={busyId === record.id}
                    onClick={() => { act(record.id, async () => { await openDelegation(record.id, app.id) }) }}
                  >
                    {t('delegation.open')}
                  </button>
                )}
                {record.status === 'ended' ? null : (
                  <button
                    type="button"
                    className={css.debugToggle}
                    data-manage-delegation-cancel
                    disabled={busyId === record.id}
                    onClick={() => { act(record.id, async () => { await cancelDelegation(record.id, app.id) }) }}
                  >
                    {t('delegation.cancel')}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function TasksTab({ state, app, viewProps, loadTasks, t }: {
  readonly state: ApplicationsState
  readonly app: AppInfo
  readonly viewProps: (appId: string) => ApplicationViewProps
  readonly loadTasks: () => void
  readonly t: TranslateNS<'applications'>
}): ReactNode {
  const calls = state.runningCalls.filter(call => call.appId === app.id)
  const tasks = state.tasks.filter(task => task.appId === app.id)
  const [visibleTasks, setVisibleTasks] = useState(50)
  useEffect(() => { setVisibleTasks(50) }, [app.id])
  const shownTasks = tasks.slice(0, visibleTasks)
  const notices = state.progress.filter(notice => notice.appId === app.id).slice(0, 5)
  const outcome = state.outcomes.get(app.id)
  const code = outcome !== undefined && 'code' in outcome ? outcome.code : undefined
  return (
    <section className={css.manageSection} data-manage-tasks>
      <p className={listCss.sectionTitle}>{t('tasks.background')}</p>
      {state.tasksReading && <p className={css.caption} data-manage-tasks-reading>{t('tasks.loading')}</p>}
      {state.tasksFailed && (
        <>
          <button type="button" className={css.debugToggle} data-manage-tasks-retry onClick={loadTasks}>{t('tasks.retry')}</button>
          <p className={css.caption} data-manage-tasks-error>{state.error ?? ''}</p>
        </>
      )}
      {tasks.length === 0
        ? (state.tasksLoaded && !state.tasksFailed ? <p className={css.caption} data-manage-background-tasks-empty>{t('tasks.none')}</p> : null)
        : (
          <ul className={listCss.records}>
            {shownTasks.map(task => (
              <li key={task.taskId} className={listCss.record} data-manage-background-task={task.taskId}>
                <p className={listCss.recordMessage}>{task.title} <code>{task.kind}</code></p>
                <p className={css.caption}>{taskStateLabel(t, task.state)}{task.progress === undefined ? '' : ` · ${task.progress.message}`}</p>
                {(task.state === 'running' || task.state === 'cancelling') && (
                  <button type="button" className={css.debugToggle} data-manage-background-task-cancel onClick={() => { viewProps(app.id).cancelTask?.(task.taskId) }}>{t('tasks.cancel')}</button>
                )}
              </li>
            ))}
          </ul>
        )}
      {tasks.length > shownTasks.length ? (
        <button
          type="button"
          className={css.debugToggle}
          data-manage-background-task-more
          onClick={() => { setVisibleTasks(value => value + 50) }}
        >
          {t('tasks.showMore', { count: String(tasks.length - shownTasks.length) })}
        </button>
      ) : null}
      <p className={listCss.sectionTitle}>{t('tasks.title')}</p>
      {calls.length === 0
        ? <p className={css.caption} data-manage-tasks-empty>{t('tasks.empty')}</p>
        : (
          <ul className={listCss.records}>
            {calls.map(call => (
              <li key={call.requestId} className={listCss.record} data-manage-task={call.requestId}>
                <p className={listCss.recordMessage}><code>{call.op}</code></p>
                <p className={css.caption}>{t('tasks.started', { time: new Date(call.startedAt).toLocaleTimeString() })}</p>
                <button type="button" className={css.debugToggle} data-manage-task-cancel onClick={() => { viewProps(app.id).cancel(call.requestId) }}>{t('tasks.cancel')}</button>
              </li>
            ))}
          </ul>
        )}
      {notices.length > 0 && (
        <div data-manage-task-progress>
          <p className={listCss.sectionTitle}>{t('tasks.progress')}</p>
          <ul className={listCss.records}>
            {notices.map(notice => (
              <li key={`${notice.callId}:${notice.message}`} className={listCss.record}>
                <p className={listCss.recordMessage}><code>{notice.op}</code> {notice.message}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
      {outcome !== undefined && (
        <p className={css.caption} data-manage-task-outcome>
          {t('tasks.last')}: {outcome.status}{code === undefined ? '' : ` · ${code}`}
        </p>
      )}
    </section>
  )
}

/** 信息: dispatches the four independently owned detail sections. */
function InfoTab(props: ManagementPageProps & {
  readonly app: AppInfo
  readonly view: ApplicationView | undefined
  readonly section: InfoSection
  readonly active?: boolean
}): ReactNode {
  return (
    <section className={css.manageSection} data-manage-info>
      {props.section === 'status' && <ManagementStatusTab {...props} />}
      {props.section === 'model' && <ManagementModelTab {...props} />}
      {props.section === 'data' && <ManagementDataTab {...props} />}
      {props.section === 'developer' && <ManagementDeveloperTab {...props} />}
    </section>
  )
}
