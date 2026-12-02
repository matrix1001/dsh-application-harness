/**
 * The applications shell, browser half: the one browser-side owner of the
 * host's `applications` surface.
 *
 * It does three things and nothing else:
 *
 * - it provides `ctx.applicationViews`, the registry a client package
 *   registers its own application page and settings into (cross-plugin
 *   collaboration is a Cordis service + `import type`, never a value import);
 * - it runs ONE shell (`shell.ts`) over the Remote namespace: the list and its
 *   readiness, calls with cancellation, progress, the change fan, the
 *   reconnect re-read, history, grants and the out-of-session confirmations —
 *   everything a browser user needs and no projection machinery;
 * - it binds the panel: a keyed `main` entry (the application area: header,
 *   application tabs and all-applications menu, the selected page and management) and the
 *   sidebar rail entry that selects it. The area's own layout preferences and
 *   each application's view state are persisted here, apart from business data.
 *
 * No Session is involved anywhere: the panel is a global surface, so it works
 * the same with no conversation open.
 * @module @matrix1001/dsh-application-harness-client-applications/client
 */
import type { Context } from '@deepseek-ai/cordis'
// Type-only: the ctx.remote merge (the generated `applications` namespace).
import type {} from '@deepseek-ai/dsh-api-remotes/client'
// Type-only: pulls the generated `applications` namespace merge (the host
// bridge's `/remote` contribution) into this compilation face.
import type {} from '@matrix1001/dsh-application-harness-host-bridge/remote'
// Type-only: the client root services this face reaches (ctx.slots) and the
// `layout` face (`selectPanel`), the keyed `main` slot, the sidebar's
// panellist row, and the locale seat.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
// Type-only: the platform Session row's leading marker slot this plugin fills.
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
// Side-effect: the shared scale is defined at `:root` (see tokens.module.css).
// Imported here — not in an application view — because the area, the management
// dialog and the sidebar all read it, and the dialog is portalled outside the area.
import './tokens.module.css'
import applicationsRemote from '@matrix1001/dsh-application-harness-host-bridge/remote'
import { APPLICATION_PANEL_KEY } from './panel-key.ts'
import { createApplicationViews, type ApplicationViews } from './views.ts'
import { createPreferences } from './preferences.ts'
import { createViewport, type ViewportService } from './viewport.ts'
import { createManageService, type ManageService } from './manage.ts'
import { createDock, type DockService } from './dock.ts'
import { OpenInAreaAction, type HeaderActionProps } from './OpenInAreaAction.tsx'
import { createDelegation, type DelegationService } from './delegation.ts'
import { ApplicationsShell, type ApplicationsRemote } from './shell.ts'
import { ApplicationsArea, type ApplicationsAreaInjected } from './ApplicationsArea.tsx'
import { APP_HTTP_NAMESPACE, type NetworkProxySection } from './NetworkSettings.tsx'
import type { AreaSettingsRemote } from './AreaSettings.tsx'
import { capturePage } from './screenshot.ts'
import { ApplicationsIcon } from './ApplicationsIcon.tsx'
import { ApplicationsRailBadge } from './rail.tsx'
import { SessionRowMarker } from './session-marker.tsx'
import { TurnScopeControl } from './turn-scope.tsx'
import { ApplicationsPlaceholder } from './placeholder.tsx'
import { composerPlaceholder, displayName } from './model.ts'
import { createPageContext } from './page-context.ts'
import { createAppNavigation } from './navigation.ts'
import type { AppNavigation } from './navigation.ts'
import { createPageSource } from './page-source.ts'
import { createApplicationSource } from './application-source.ts'
import { ConversationPanel, type ApplicationsConversationInjected } from './ApplicationsConversation.tsx'
import { createAppConversation, readWorkspaceArchive, readWorkspaceGroups, type AppConversationPage, type AppConversationSessions, type AppConversationService, type AppConversationWorkspaces } from './app-conversation.ts'
import { createDevelopmentSession } from './development.ts'
import type { ConversationSession } from './conversation-session.ts'
import { en, NS, zh, type ApplicationsKey } from './locales.ts'
import type { ApplicationViewData, ApplicationViewProps, ApplicationViewportFace, ApplicationViewRegistry, PageContextInput, PageContextService } from './contract.ts'
import type { JsonValue } from '@matrix1001/dsh-application-harness-host-bridge/client'

// The shared contract of this package's browser API: the shapes another
// client package names through `import type` (the registry it registers into,
// the props its page and settings render with, and the page context a page
// reports). The implementation values stay internal — a view reports through
// the face its props carry, never by reaching a service.
export type {
  ApplicationSettingsProps, ApplicationUiPatch, ApplicationUiState, ApplicationUiStore, ApplicationView,
  ApplicationViewData, ApplicationViewportFace, ApplicationViewProps, ApplicationViewRegistry,
  AppNavigationFace, LeaveGuard, ManageRequest, ManageTab, PageContext, PageContextFace, PageContextInput, PageContextService,
  PageRecordKind, PageRecordRef, RouteIntent, ViewportInput,
} from './contract.ts'
export type { ManageService } from './manage.ts'
export type { ApplicationsState } from './shell.ts'
export type { ViewportReport, ViewportService } from './viewport.ts'
export { APPLICATION_PANEL_KEY } from './panel-key.ts'
export type { ApplicationPreferences } from './preferences.ts'
export type { ApplicationsKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** The applications area and rail entry copy. */
    applications: ApplicationsKey
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * The application page registry: one registration per appId (page and/or
     * settings), declared by the package that owns the application
     * (`ctx.applicationViews.register`).
     */
    applicationViews: ApplicationViewRegistry
  }
}

/**
 * Required services: the typed Client Remote (the namespace this plugin
 * mounts itself — see {@link openApplications}, so `remote.applications` is
 * deliberately NOT an inject), the slot registry and layout frame the panel
 * binds into, and the dictionaries.
 *
 * The trigger registry is deliberately NOT here: the panel works with no chat
 * surface mounted at all, so the page reference source registers through
 * `ctx.inject(['inputTriggers'])` — present, it joins the `@` menu; absent, the
 * shell is exactly what it was.
 */
export const inject = ['remote', 'slots', 'locale', 'layout', 'uiSession', 'uiSession.sessionStatus']

/**
 * Open the typed `applications` namespace: the composition's own mount when it
 * has one (a host-provided Client assembly), this plugin's mount otherwise.
 *
 * The namespace is read through the STORE (`ctx.get`), not the declared face:
 * this plugin MOUNTS the namespace for the ordinary profile (the platform's
 * Client assembly selects its own platform namespaces and knows nothing about
 * this harness's `/remote` contribution), and cordis's `ctx.remote.<ns>`
 * property access refuses without an `inject` declaration — while declaring
 * `inject: ['remote.applications']` would deadlock, since the plugin would
 * wait for a service only its own apply provides. The read stays typed by the
 * generated declaration; no hand-written cast pretends it is not there.
 * @param ctx - the client root context.
 * @returns the namespace and, when this call mounted it, the unmount disposer.
 */
async function openApplications(ctx: Context): Promise<{ remote: ApplicationsRemote; dispose?: () => Promise<void> }> {
  const installed = ctx.get('remote.applications') as ApplicationsRemote | undefined
  if (installed !== undefined) return { remote: installed }
  const dispose = await ctx.remote.$mount(applicationsRemote)
  return {
    remote: ctx.get('remote.applications') as ApplicationsRemote,
    dispose: async () => { await dispose() },
  }
}

/** The platform session-list rows this client can read, reduced to the fields the dock needs. */
function sessionRows(sessions: AppConversationSessions): {
  readonly byId: Readonly<Record<string, { readonly sessionId: string; readonly title?: string }>>
  readonly archivedSessionIds?: readonly string[]
} | undefined {
  const list = (sessions as unknown as {
    readonly list?: { getSnapshot(): { readonly byId: Readonly<Record<string, { readonly sessionId: string; readonly title?: string }>>; readonly archivedSessionIds?: readonly string[] } }
  }).list
  return list?.getSnapshot()
}

/**
 * Bind the center column: one keyed `main` entry for this area's whole life
 * (the platform mounts and unmounts it as the selection moves), with the
 * shell's state, the registrations and the layout preferences as its inject
 * face. Each page's props are the shell's own data surface plus that
 * application's own faces, so reporting is always stamped with the application
 * the area rendered and a page can only ever write its OWN view state.
 * @param ctx - the client root context.
 * @param shell - the running shell.
 * @param views - the registry the area resolves the selected page through.
 * @param preferences - the area's persisted layout preferences.
 * @param pageContext - the page-context store every page reports through.
 * @param viewport - the viewport store the business surface scrolls by.
 */
function bindPanel(
  ctx: Context,
  applicationsConversationInjected: ApplicationsConversationInjected,
  shell: ApplicationsShell,
  views: ApplicationViews,
  preferences: ReturnType<typeof createPreferences>,
  pageContext: PageContextService,
  viewport: ViewportService,
  navigation: AppNavigation,
  manage: ManageService,
  dock: DockService,
  delegation: DelegationService,
  openAppConversation: () => Promise<ConversationSession | undefined>,
  appConversationTargets: () => readonly { readonly workspaceId: string; readonly sessionId: string }[],
  currentWorkspaceId: () => string | undefined,
  createAppConversation: () => Promise<ConversationSession>,
  selectAppConversation: (sessionId: string) => Promise<ConversationSession | undefined>,
  setupAppConversation: () => Promise<ConversationSession>,
  createDevelopmentSession: (appId: string) => Promise<string>,
  archiveDevelopmentSession: (sessionId: string) => Promise<void>,
  developmentTargets: (appId: string) => readonly { readonly appId: string; readonly sessionId: string }[],
  developmentSourceRoot: (appId: string) => Promise<string | undefined>,
  hasDevelopmentSessions: () => boolean,
  selectDevelopmentSession: (sessionId: string) => Promise<string | undefined>,
  retainDevelopmentSession: (sessionId: string) => Promise<ConversationSession | undefined>,
  sessionTitle: (sessionId: string) => string | undefined,
  setAppConversationContextEnabled: (enabled: boolean, sessionId: string) => Promise<void>,
  setPageContextSession: (sessionId: string | undefined) => void,
  pageSessionIds: () => readonly string[],
  subscribeChanges: (appId: string, listener: () => void) => () => void,
  shareDraft: (draftId: string, fields?: readonly string[]) => Promise<boolean>,
  revokeDraft: (draftId: string) => Promise<boolean>,
  currentPageId: () => string | undefined,
  areaSettings: AreaSettingsRemote,
): void {
  // A page keys its mount read on the call face, so each application gets ONE
  // stable function that reads the current page id at call time.
  const pageCallFaces = new Map<string, ApplicationViewData['call']>()
  const pageCallFace = (appId: string): ApplicationViewData['call'] => {
    const existing = pageCallFaces.get(appId)
    if (existing !== undefined) return existing
    const face: ApplicationViewData['call'] = (op, args, requestId) => shell.call(appId, op, args, requestId, appId, currentPageId())
    pageCallFaces.set(appId, face)
    return face
  }
  // One reporting face per application, stable for the panel's life: a page
  // keys an effect on it (report once per view, not once per repaint).
  const viewportFaces = new Map<string, ApplicationViewportFace>()
  const viewportFace = (appId: string): ApplicationViewportFace => {
    const existing = viewportFaces.get(appId)
    if (existing !== undefined) return existing
    const face: ApplicationViewportFace = { report: (input) => viewport.report(appId, input) }
    viewportFaces.set(appId, face)
    return face
  }
  // Page controllers register fixed-action handlers here; the command listener
  // below routes set-filters/select to the currently mounted application page.
  const pageActionHandlers = new Map<string, Set<(action: 'set-filters' | 'select', input: JsonValue) => boolean | void | Promise<boolean | void>>>()
  const pageActionFaces = new Map<string, import('./contract.ts').PageActionFace>()
  const pageActionFace = (appId: string): import('./contract.ts').PageActionFace => {
    const existing = pageActionFaces.get(appId)
    if (existing !== undefined) return existing
    const face = {
      onAction(handler: (action: 'set-filters' | 'select', input: JsonValue) => boolean | void | Promise<boolean | void>) {
        const handlers = pageActionHandlers.get(appId) ?? new Set()
        handlers.add(handler)
        pageActionHandlers.set(appId, handlers)
        return () => { handlers.delete(handler) }
      },
    }
    pageActionFaces.set(appId, face)
    return face
  }
  // Host page commands are executed only by the client that owns the app
  // conversation Session; another client leaves the command unanswered.
  /* v8 ignore next 3 -- the close notification only drops transient page action handlers */
  ctx.effect(() => shell.onPageClosed(notice => {
    if (pageSessionIds().includes(notice.sessionId)) pageActionHandlers.clear()
  }), 'applications: page close')
  ctx.effect(() => shell.onPageCommand(async (command) => {
    if (!pageSessionIds().includes(command.sessionId)) return undefined
    if (command.action === 'screenshot') {
      const host = document.querySelector('[data-app-view-host]')
      if (!(host instanceof HTMLElement)) return { accepted: false, error: 'no visible application page' }
      try {
        const captured = await capturePage(host)
        return { accepted: true, result: captured as unknown as JsonValue }
      } catch (cause) {
        return { accepted: false, error: cause instanceof Error ? cause.message : String(cause) }
      }
    }
    if (command.action === 'draft-read') {
      const handler = draftReadHandlers.get(command.appId)?.values().next().value
      if (handler === undefined) return false
      const input = (command.input ?? {}) as unknown as { draftId: string; fields?: readonly string[] }
      const result = await handler(input)
      return { accepted: true, result: result as unknown as JsonValue }
    }
    if (command.action === 'draft-update') {
      const handler = draftUpdateHandlers.get(command.appId)?.values().next().value
      if (handler === undefined) return false
      const input = (command.input ?? {}) as unknown as { draftId: string; revision: string; values: JsonValue }
      const result = await handler(input)
      return { accepted: true, result: result as unknown as JsonValue }
    }
    if (command.action === 'set-filters' || command.action === 'select') {
      const handlers = pageActionHandlers.get(command.appId)
      if (handlers === undefined) return false
      for (const handler of handlers) {
        const accepted = await handler(command.action, (command.input ?? {}) as JsonValue)
        if (accepted !== false) return true
      }
      return false
    }
    try {
      return await navigation.openAndWait({
        appId: command.appId,
        ...(command.view === undefined ? {} : { view: command.view }),
        ...(command.record === undefined ? {} : { record: { appId: command.appId, kind: command.record.kind, id: command.record.id } }),
      })
    } catch {
      /* v8 ignore next -- a malformed page command must not escape the listener */
      return false
    }
  }), 'applications: owner-session page commands')
  const draftReadHandlers = new Map<string, Set<(input: { readonly draftId: string; readonly fields?: readonly string[] }) => import('./contract.ts').PageDraftResult | Promise<import('./contract.ts').PageDraftResult>>>()
  const draftUpdateHandlers = new Map<string, Set<(input: { readonly draftId: string; readonly revision: string; readonly values: JsonValue }) => import('./contract.ts').PageDraftResult | { readonly conflict: true } | Promise<import('./contract.ts').PageDraftResult | { readonly conflict: true }>>>()
  const draftFaces = new Map<string, import('./contract.ts').PageDraftsFace>()
  const draftFace = (appId: string): import('./contract.ts').PageDraftsFace => {
    const existing = draftFaces.get(appId)
    if (existing !== undefined) return existing
    const face = {
      share: async (input: { readonly draftId: string; readonly fields?: readonly string[] }) => await shareDraft(input.draftId, input.fields),
      revoke: async (input: { readonly draftId: string }) => await revokeDraft(input.draftId),
      onRead(handler: (input: { readonly draftId: string; readonly fields?: readonly string[] }) => import('./contract.ts').PageDraftResult | Promise<import('./contract.ts').PageDraftResult>) {
        const handlers = draftReadHandlers.get(appId) ?? new Set()
        handlers.add(handler)
        draftReadHandlers.set(appId, handlers)
        return () => { handlers.delete(handler) }
      },
      onUpdate(handler: (input: { readonly draftId: string; readonly revision: string; readonly values: JsonValue }) => import('./contract.ts').PageDraftResult | { readonly conflict: true } | Promise<import('./contract.ts').PageDraftResult | { readonly conflict: true }>) {
        const handlers = draftUpdateHandlers.get(appId) ?? new Set()
        handlers.add(handler)
        draftUpdateHandlers.set(appId, handlers)
        return () => { handlers.delete(handler) }
      },
    }
    draftFaces.set(appId, face)
    return face
  }
  // The page-context face is stable for the same reason: a page keys its
  // report effect on it. Rebuilding it on every panel render would re-run that
  // effect, report again, notify this panel, and loop (React "maximum update
  // depth") — the visible app page would crash the main slot.
  const pageContextFaces = new Map<string, ApplicationViewProps['pageContext']>()
  const pageContextFace = (appId: string): ApplicationViewProps['pageContext'] => {
    const existing = pageContextFaces.get(appId)
    if (existing !== undefined) return existing
    const face = { report: (input: PageContextInput) => pageContext.report(appId, input) }
    pageContextFaces.set(appId, face)
    return face
  }

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: APPLICATION_PANEL_KEY,
    locale: NS,
    children: { 'applications.conversation': { kind: 'single', scope: 'session', inject: applicationsConversationInjected } },
    inject: (): ApplicationsAreaInjected => ({
      hooks: {
        applications: shell.state,
        views,
        preferences,
        viewport,
        manage,
        dock,
        delegation: delegation.state,
        pageContext: { getSnapshot: () => pageContext.current(), subscribe: pageContext.subscribe },
      },
      navigation,
      updatePreferences: (patch) => { preferences.set({ ...preferences.getSnapshot(), ...patch }) },
      manageScroll: manage.scroll,
      // Optional platform service: the app-http row's settings form exists only
      // when the settings client is mounted, so the management page hides the
      // area-level setting in deployments that carry no settings surface.
      networkProxy: () => ctx.get('configForms')?.get<NetworkProxySection>(APP_HTTP_NAMESPACE),
      areaSettings,
      openAppConversation,
      appConversationTargets,
      createAppConversation,
      selectAppConversation,
      setupAppConversation,
      createDevelopmentSession,
      archiveDevelopmentSession,
      developmentTargets,
      developmentSourceRoot,
      hasDevelopmentSessions,
      selectDevelopmentSession,
      retainDevelopmentSession,
      consumeDock: () => { dock.consume() },
      sessionTitle,
      openSession: (sessionId) => {
        const workspace = ctx.get('uiWorkspace') as { openSession?: (id: string) => void } | undefined
        workspace?.openSession?.(sessionId)
      },
      setAppConversationContextEnabled,
      setPageContextSession,
      currentPageId,
      subscribeChanges,
      loadTasks: () => { void shell.loadTasks() },
      openManage: (request) => { manage.open(request) },
      closeManage: () => { manage.close() },
      /* v8 ignore next -- UI responder for a pending delegation send */
      answerDelegation: result => { delegation.answer(result) },
      /* v8 ignore next 2 -- the management delegation list is exercised through the dialog */
      delegations: async appId => await shell.delegations(appId),
      /* v8 ignore next 2 -- the send dialog delegates to the shell */
      sendDelegation: async (id, sessionId, supplement, appId) => { await shell.sendDelegation(id, sessionId, supplement, appId) },
      /* v8 ignore next 2 -- the management cancel action delegates to the shell */
      cancelDelegation: async (id, appId) => await shell.cancelDelegation(id, appId),
      /* v8 ignore next 2 -- the open-execution action delegates to the shell */
      openDelegation: async (id, appId) => await shell.openDelegation(id, appId),
      select: (appId) => { if (appId !== undefined) void navigation.select(appId) },
      refresh: () => { void shell.refresh() },
      close: () => { ctx.layout.selectPanel(null) },
      viewProps: (appId) => {
        const route = navigation.state.getSnapshot().route
        return {
        ...shell.viewProps(appId),
        call: pageCallFace(appId),
        pageContext: pageContextFace(appId),
        pageActions: pageActionFace(appId),
        drafts: draftFace(appId),
        /* v8 ignore next -- route is one-shot and covered by the navigation suites */
        ...(route?.appId === appId ? { route } : {}),
        /* v8 ignore next 6 -- the face delegates to the navigation service */
        navigation: {
          open: (input) => navigation.open(input),
          back: () => navigation.back(),
          canBack: () => navigation.state.getSnapshot().canBack,
          consumeRoute: () => navigation.consumeRoute(),
        },
        /* v8 ignore next -- the leave-guard registration is exercised through the views */
        registerLeaveGuard: (guard) => navigation.registerGuard(appId, guard),
        viewport: viewportFace(appId),
        applicationName: (id: string) => {
          const known = shell.state.getSnapshot().apps?.find(candidate => candidate.id === id)
          return known === undefined ? undefined : displayName(known, views.views().get(id))
        },
        // The application's own way into its management page — the permission
        // tab it may open is where the human decides, and the callback cannot
        // name another application (it is bound here).
        openManagement: manage.opener(appId),
        ui: views.state(appId, currentWorkspaceId()),
        }
      },
      settingsProps: (appId) => ({
        ...shell.viewProps(appId),
        appId,
        openManagement: manage.opener(appId),
        ui: views.state(appId, currentWorkspaceId()),
      }),
      loadHistory: (appId) => { void shell.loadHistory(appId) },
      loadDataInfo: (appId) => shell.dataInfo(appId),
      compactData: () => shell.dataCompact(),
      restorePreview: (appId, backupPath) => shell.restorePreview(appId, backupPath),
      restoreData: (appId, planId, requestId) => shell.restoreData(appId, planId, requestId),
      exportData: (appId) => shell.dataExport(appId),
      previewDataImport: (appId, json) => shell.previewDataImport(appId, json),
      importData: (appId, planId, requestId) => shell.importData(appId, planId, requestId),
      reloadImportedData: (appId) => shell.dataReload(appId),
      pruneBackups: (keep) => shell.pruneBackups(keep),
      loadGrants: () => { void shell.loadGrants() },
      loadPolicies: () => { void shell.loadPolicies() },
      setPolicy: (appId, op, policy) => shell.setPolicy(appId, op, policy),
      setActivation: (appId, activation) => shell.setActivation(appId, activation),
      checkHealth: (appId) => shell.checkHealth(appId),
      setAppModel: (appId, selection) => shell.setAppModel(appId, selection),
      loadModelCatalog: () => shell.modelCatalog(),
      loadModelUsage: (appId) => shell.modelUsage(appId),
      loadModelLimits: (appId) => shell.modelLimits(appId),
      setModelLimits: (appId, limits) => shell.setModelLimits(appId, limits),
      loadConfirmations: () => { void shell.loadConfirmations() },
      grant: (caller, capabilities) => shell.grant(caller, capabilities),
      revoke: (caller, selector) => shell.revoke(caller, selector),
      markOnboardingSeen: (appId, fingerprint) => shell.markOnboardingSeen(appId, fingerprint),
      answer: (id, decision) => shell.answer(id, decision),
      cancelConfirmation: (id) => shell.cancelConfirmation(id),
    }),
  }, ApplicationsArea))
}

/**
 * Join the `@` menu as the `page` source, once a trigger registry is up. The
 * registration is an effect of the injected scope: the registry appearing later
 * still gets the source, and the source leaves with the shell.
 * @param ctx - the client root context.
 * @param pageContext - the page-context store the source offers as a chip.
 */
function bindReferenceSources(
  ctx: Context,
  shell: ApplicationsShell,
  views: ApplicationViewRegistry,
  pageContext: PageContextService,
  pageSessions: {
    readonly isOwner: (sessionId: string) => boolean
    readonly boundApp: (sessionId: string) => string | undefined
  },
): void {
  ctx.inject(['inputTriggers'], (scope) => {
    const t = ctx.locale.bind(NS)
    const page = createPageSource(pageContext, t, pageSessions)
    const application = createApplicationSource(shell.state, views, pageContext, pageSessions, t)
    scope.effect(() => scope.inputTriggers.registerSource(page), 'applications: page reference source')
    scope.effect(() => scope.inputTriggers.registerSource(application), 'applications: application reference source')
  })
}

/**
 * Bind the sidebar rail entry: the list id IS the main panel key, so the
 * platform's own rail button selects this panel and resolves its label from
 * here.
 * @param ctx - the client root context.
 */
function bindRailEntry(ctx: Context): void {
  const t = ctx.locale.bind(NS)
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: APPLICATION_PANEL_KEY,
    order: 0,
    locale: NS,
    label: () => t('panel'),
  }, ApplicationsIcon))
  ctx.slots.inject('sidebar.panellist.trailing', () => ctx.slots.register({
    name: 'sidebar.panellist.trailing',
    id: APPLICATION_PANEL_KEY,
    order: 0,
    locale: NS,
  }, ApplicationsRailBadge))
}

/**
 * Client plugin body: dictionaries, the view registry, the layout preferences,
 * the shell (with its reconnect and teardown), and the panel bindings.
 * @param ctx - the client root context.
 * @returns the disposer unwinding the namespace mount (the Cordis fiber owns
 *   the registrations, effects and the provided service).
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'applications: dictionaries')
  const t = ctx.locale.bind(NS)

  const views = createApplicationViews()
  // Fiber-owned: unregistered with the plugin, woken dependents included.
  ctx.provide('applicationViews', views)

  // The area's own layout preferences (which application, folded or not) —
  // kept apart from business data, drafts and grants, and scoped to this
  // deployment's own storage entry.
  const preferences = createPreferences()

  // The page context the panel's views report into, and the `@page` chip that
  // offers it. Nothing about it survives the mount: both the store and the
  // source die with the fiber (the store's value is only ever as fresh as the
  // view that reported it).
  const pageContext = createPageContext()
  const viewport = createViewport()
  // What the management page shows: the framework instance owns it, so the
  // callbacks bound to an application's pages stay valid across the area
  // unmounting and remounting (`manage.ts` says why).
  const manage = createManageService()
  const dock = createDock()
  const delegation = createDelegation()
  // A registration that goes away takes its scroll positions with it: the
  // memory belongs to this instance and holds nothing for an application the
  // registry no longer has.
  ctx.effect(() => views.subscribe(() => { manage.scroll.retain(new Set(views.views().keys())) }),
    'applications: management scroll memory')

  const opened = await openApplications(ctx)
  const openSession = (sessionId: string): void => {
    const workspace = ctx.get('uiWorkspace') as { openSession?: (id: string) => void } | undefined
    workspace?.openSession?.(sessionId)
  }
  const shell = new ApplicationsShell(opened.remote, {
    initialAppId: preferences.getSnapshot().lastAppId,
    /* v8 ignore next -- the send dialog is exercised through the panel */
    delegationRequest: async record => await delegation.request(record),
    openSession,
  })
  const navigation = createAppNavigation({
    currentAppId: () => shell.state.getSnapshot().activeAppId,
    /* v8 ignore next 11 -- the shell-level navigation location is exercised through UI tests */
    currentLocation: () => {
      const appId = shell.state.getSnapshot().activeAppId
      if (appId === undefined) return undefined
      const page = pageContext.current()
      return {
        appId,
        ...(page?.record === undefined ? {} : { record: page.record }),
        ...(page?.view === undefined ? {} : { view: page.view }),
      }
    },
    select: (appId) => { shell.select(appId) },
  })
  ctx.effect(() => () => { shell.dispose() }, 'applications: shell')
  // Remember where the human was, so a reload comes back to it (a removed
  // application falls back in the area, never silently in storage).
  ctx.effect(() => shell.state.subscribe(() => {
    const { activeAppId } = shell.state.getSnapshot()
    if (activeAppId === undefined || activeAppId === preferences.getSnapshot().lastAppId) return
    preferences.set({ ...preferences.getSnapshot(), lastAppId: activeAppId })
  }), 'applications: last application')
  // The platform's connection owns reconnect; the shell only converges the
  // browser side on the new generation (rows re-read, views re-read, watch
  // stream reopened) — the shell's own doc says why.
  ctx.effect(() => ctx.on('connection/reset', () => { shell.reconnect() }), 'applications: reconnect')

  // The application area's conversation has its own dedicated Session, not the
  // main Session borrowed while the panel is open. The target service creates
  // that Session in a dedicated Workspace on first use and remembers the ids;
  // the pane binds the retained reference exactly as the platform's Session
  // seat expects. The host marks the Session so its scoped tool bridge attaches
  // the application operations to this Agent only.
  let appConversation: AppConversationService | undefined
  const appConversationTargets = (): readonly { readonly workspaceId: string; readonly sessionId: string }[] => appConversation?.targets() ?? []
  let createDevelopment: ((appId: string) => Promise<string>) | undefined
  let selectDevelopment: ((sessionId: string) => Promise<string | undefined>) | undefined
  let retainDevelopment: ((sessionId: string) => Promise<ConversationSession | undefined>) | undefined
  let titleOf: ((sessionId: string) => string | undefined) | undefined
  let archivedSessionIds: () => readonly string[] = () => []
  let developmentSessionId: string | undefined
  /** The dock's displayed Session: only it carries page context. */
  let pageContextSessionId: string | undefined
  /** Host-assigned page ids of the development Sessions this client reported. */
  const developmentPageIds = new Map<string, string>()
  /** The development Session whose page context this client last reported. */
  let shownDevelopmentSessionId: string | undefined
  /** Sessions whose page-context attachment the human turned off. */
  const pageContextDisabled = new Set<string>()
  const pagePointer = (): AppConversationPage | undefined => {
    const page = pageContext.current()
    if (page === undefined) return undefined
    return {
      appId: page.appId,
      label: page.label,
      ...(page.record === undefined ? {} : { record: page.record }),
      ...(page.view === undefined ? {} : { view: page.view }),
      ...(page.draftId === undefined ? {} : { draftId: page.draftId }),
      ...(page.selection === undefined ? {} : { selection: page.selection }),
      ...(page.filters === undefined ? {} : { filters: page.filters }),
      ...(page.visibleRange === undefined ? {} : { visibleRange: page.visibleRange }),
      ...(page.dirty === undefined ? {} : { hasUnsavedChanges: page.dirty }),
    }
  }
  const reportPage = (): void => {
    const page = pagePointer()
    const appTarget = appConversation?.target()
    const appVisible = appTarget !== undefined && pageContextSessionId === appTarget.sessionId
    void appConversation?.setPage(appVisible ? page : undefined)
    if (developmentSessionId !== undefined) {
      // A development Session is bound to ONE application. Never feed it a
      // page from another one, and only report while it is the displayed
      // Session with the attachment switched on.
      const boundApp = preferences.getSnapshot().developmentSessions?.find(entry => entry.sessionId === developmentSessionId)?.appId
      const visible = pageContextSessionId === developmentSessionId && !pageContextDisabled.has(developmentSessionId)
      const developmentPage = visible && page !== undefined && page.appId === boundApp ? page : undefined
      const developmentSession = developmentSessionId
      /* v8 ignore next -- a page-context transport failure is best effort; the next report retries */
      void opened.remote.setAppConversationContext(developmentSession, developmentPage as JsonValue | undefined ?? null)
        .then((result) => {
          if (!result.ok) return
          if (result.value === null) developmentPageIds.delete(developmentSession)
          else developmentPageIds.set(developmentSession, result.value)
        })
        .catch(() => {})
    }
  }
  /** Clear one development Session's host page pointer (best effort). */
  const clearDevelopmentContext = (sessionId: string): void => {
    developmentPageIds.delete(sessionId)
    /* v8 ignore next -- a page-context transport failure is best effort; the next report retries */
    void opened.remote.setAppConversationContext(sessionId, null).catch(() => {})
  }
  /** The page id of the page the dock currently displays, for a page-bound call. */
  const currentPageId = (): string | undefined => {
    const sessionId = pageContextSessionId
    if (sessionId === undefined) return undefined
    if (appConversation?.target()?.sessionId === sessionId) return appConversation.pageId(sessionId)
    return developmentPageIds.get(sessionId)
  }
  /** Display one development Session and drop the previous development pointer. */
  const displayDevelopmentSession = (sessionId: string): void => {
    if (shownDevelopmentSessionId !== undefined && shownDevelopmentSessionId !== sessionId) clearDevelopmentContext(shownDevelopmentSessionId)
    shownDevelopmentSessionId = sessionId
    pageContextSessionId = sessionId
    reportPage()
  }
  /** Display one Session and drop a previous development pointer when it changes. */
  const displayContextSession = (sessionId: string | undefined): void => {
    const development = sessionId !== undefined && (sessionId === developmentSessionId
      || (preferences.getSnapshot().developmentSessions ?? []).some(entry => entry.sessionId === sessionId))
    if (shownDevelopmentSessionId !== undefined && shownDevelopmentSessionId !== sessionId) clearDevelopmentContext(shownDevelopmentSessionId)
    shownDevelopmentSessionId = development ? sessionId : undefined
    pageContextSessionId = sessionId
    reportPage()
  }
  ctx.inject(['sessions', 'workspaces'], (scope) => {
    const sessions = scope.get('sessions') as unknown as AppConversationSessions
    const workspaces = scope.get('workspaces') as unknown as AppConversationWorkspaces
    archivedSessionIds = () => [...(readWorkspaceArchive(workspaces) ?? [])]
    appConversation = createAppConversation({
      sessions,
      workspaces,
      remote: opened.remote,
      preferences,
    })
    createDevelopment = async (appId) => {
      // The source root is the application's own directory in this checkout,
      // derived by the host. It is never a human choice: a development Session
      // is scoped to one application, and its file boundary is that directory.
      const source = await opened.remote.developmentSourceRoot?.(appId)
      if (source === undefined || !source.ok || source.value === undefined) {
        throw new Error(`the source of application "${appId}" is not in this checkout`)
      }
      const sessionId = await createDevelopmentSession({ sessions, workspaces }, appId, source.value)
      const snapshot = preferences.getSnapshot()
      /* v8 ignore next 4 -- the panel's create flow persists this mapping */
      preferences.set({
        ...snapshot,
        developmentSessions: [
          ...(snapshot.developmentSessions ?? []).filter(entry => entry.sessionId !== sessionId),
          { appId, sessionId, usedAt: Date.now() },
        ],
      })
      // The dialog has not shown this Session yet: remember it, but leave the
      // page pointer on whatever the dock currently displays. Opening the
      // Session (selectDevelopment/retain) is what moves the pointer.
      developmentSessionId = sessionId
      return sessionId
    }
    selectDevelopment = async (sessionId) => {
      // Selection only moves the page-context pointer; the pane's single
      // reference comes from retainDevelopment below. Retaining here too would
      // leak one reference (and its event window) per selection.
      developmentSessionId = sessionId
      displayDevelopmentSession(sessionId)
      // Remember recency so the creation dialog lists the Session a person
      // actually returns to first.
      const snapshot = preferences.getSnapshot()
      const list = snapshot.developmentSessions ?? []
      if (list.some(entry => entry.sessionId === sessionId)) {
        preferences.set({
          ...snapshot,
          developmentSessions: list.map(entry => entry.sessionId === sessionId ? { ...entry, usedAt: Date.now() } : entry),
        })
      }
      return sessionId
    }
    retainDevelopment = async (sessionId) => {
      const reference = sessions.retain(sessionId, { source: 'applicationHarnessDock', facets: { conversation: true } })
      developmentSessionId = sessionId
      displayDevelopmentSession(sessionId)
      return reference
    }
    titleOf = (sessionId) => sessionRows(sessions)?.byId[sessionId]?.title
    /**
     * Merge the host's authoritative development bindings into the browser
     * mapping. Liveness is read from the Workspace registry — every Workspace,
     * not only the one the area currently displays — because a development
     * Session works in the human-chosen source Workspace while the area is
     * displayed in its own one. A Session that is accounted nowhere and not
     * archived is the only one the host binding may be cleared for.
     */
    const reconcileDevelopment = async (): Promise<void> => {
      if (opened.remote.appAreaSessions === undefined) return
      const result = await opened.remote.appAreaSessions().catch(() => ({ ok: false as const }))
      if (!result.ok) return
      const groups = readWorkspaceGroups(workspaces)
      // A pending registry cannot prove a Session gone; wait for the next update.
      if (groups === undefined || !groups.ready) return
      const alive = (sessionId: string): boolean => groups.sessions.has(sessionId) || groups.archived.has(sessionId)
      const previous = (preferences.getSnapshot().developmentSessions ?? []).filter(entry => alive(entry.sessionId))
      const byId = new Map(previous.map(entry => [entry.sessionId, entry]))
      for (const entry of result.value.development) {
        const known = byId.get(entry.sessionId)
        byId.set(entry.sessionId, known === undefined ? entry : { ...entry, ...(known.usedAt === undefined ? {} : { usedAt: known.usedAt }) })
      }
      preferences.set({ ...preferences.getSnapshot(), developmentSessions: [...byId.values()] })
    }
    let reconcileQueue: Promise<void> = Promise.resolve()
    /** Serialize reconciliation; Workspace updates arrive in bursts. */
    const queueReconcile = (): void => {
      reconcileQueue = reconcileQueue.then(reconcileDevelopment).catch(() => {})
    }
    const stopWorkspaceWatch = workspaces.list?.subscribe?.(() => { queueReconcile() })
    void appConversation?.reconcile().catch(() => {})
    queueReconcile()
    reportPage()
    return () => {
      stopWorkspaceWatch?.()
      appConversation = undefined; createDevelopment = undefined; selectDevelopment = undefined; retainDevelopment = undefined; titleOf = undefined; archivedSessionIds = () => []
    }
  })
  // The application area's dedicated conversation follows the page on screen:
  // the browser reports the same pointer the pane's chip shows, and the host
  // context reader verifies it at send time. Leaving the area clears it.
  ctx.effect(() => {
    const stop = pageContext.subscribe(reportPage)
    reportPage()
    return stop
  }, 'applications: application conversation page context')
  // The embedded hero reuses the platform's Workspace navigation, exactly as
  // the main occurrence's `openWorkspace` does. The parent's child declaration
  // and the child's registration share one face.
  const applicationsConversationInjected: ApplicationsConversationInjected = {
    openWorkspace: async (workspaceId, adopt) => {
      const navigation = ctx.get('uiWorkspace') as {
        openWorkspace?: ApplicationsConversationInjected['openWorkspace']
      } | undefined
      if (typeof navigation?.openWorkspace !== 'function') {
        throw new Error('applications: the Workspace UI is not mounted')
      }
      await navigation.openWorkspace(workspaceId, adopt)
    },
  }
  ctx.slots.inject('applications.conversation', () => ctx.slots.register({
    name: 'applications.conversation',
    inject: () => applicationsConversationInjected,
  }, ConversationPanel))
  const areaSettings: AreaSettingsRemote = {
    load: async () => {
      const result = await opened.remote.applicationSettings()
      if (!result.ok) throw new Error('the application settings could not be read')
      return result.value
    },
    setConversationWorkspace: async (path) => {
      const result = await opened.remote.setConversationWorkspace(path)
      if (!result.ok) throw new Error('the conversation directory could not be saved')
      return result.value
    },
    setScreenshotAllowed: async (allowed) => {
      const result = await opened.remote.setScreenshotAllowed(allowed)
      if (!result.ok) throw new Error('the screenshot setting could not be saved')
      return result.value
    },
  }
  /**
   * Archive one development Session: the platform hides it from every list
   * while keeping it restorable. The browser drops its page-scoped state but
   * keeps the mapping, because unarchiving must bring the tab back.
   * @param sessionId - the development Session to archive.
   */
  const archiveDevelopment = async (sessionId: string): Promise<void> => {
    const service = ctx.get('workspaces') as unknown as AppConversationWorkspaces | undefined
    const archive = service?.archiveSession
    if (service === undefined || archive === undefined) throw new Error('archiving is unavailable in this deployment')
    await archive.call(service, sessionId)
    pageContextDisabled.delete(sessionId)
    clearDevelopmentContext(sessionId)
    if (developmentSessionId === sessionId) developmentSessionId = undefined
    if (shownDevelopmentSessionId === sessionId) shownDevelopmentSessionId = undefined
    if (pageContextSessionId === sessionId) pageContextSessionId = undefined
  }

  bindPanel(ctx, applicationsConversationInjected, shell, views, preferences, pageContext, viewport, navigation, manage, dock, delegation,
    async () => await appConversation?.open(),
    appConversationTargets,
    () => appConversation?.target()?.workspaceId,
    /* v8 ignore next -- panel-only creation action */
    async () => await appConversation!.create(),
    /* v8 ignore next -- panel-only selection action */
    async sessionId => await appConversation?.select(sessionId),
    async () => await appConversation!.setup(),
    async appId => {
      /* v8 ignore next -- the inject face exists only after the Session/Workspace services are ready */
      if (createDevelopment === undefined) throw new Error('development sessions are unavailable')
      return await createDevelopment(appId)
    },
    archiveDevelopment,
    appId => {
      const archived = new Set(archivedSessionIds())
      return (preferences.getSnapshot().developmentSessions ?? []).filter(entry => entry.appId === appId && !archived.has(entry.sessionId))
    },
    async appId => {
      const result = await opened.remote.developmentSourceRoot?.(appId)
      return result?.ok === true ? result.value : undefined
    },
    () => {
      const archived = new Set(archivedSessionIds())
      return (preferences.getSnapshot().developmentSessions ?? []).some(entry => !archived.has(entry.sessionId))
    },
    async sessionId => await selectDevelopment?.(sessionId),
    async sessionId => await retainDevelopment?.(sessionId),
    sessionId => titleOf?.(sessionId),
    async (enabled, sessionId) => {
      /* v8 ignore next -- a development Session is handled by the disabled-set path below */
      if (appConversation?.target()?.sessionId === sessionId) {
        await appConversation.setContextEnabled(enabled, sessionId)
        return
      }
      /* v8 ignore next -- development attachment is switched by the dock chip */
      if (enabled) pageContextDisabled.delete(sessionId)
      else pageContextDisabled.add(sessionId)
      reportPage()
    },
    (sessionId) => displayContextSession(sessionId),
    // Command ownership follows the DISPLAYED development Session, not one that
    // was merely created or selected in a dialog.
    () => [appConversation?.target()?.sessionId, shownDevelopmentSessionId].filter((id): id is string => id !== undefined),
    (appId, listener) => shell.onChanged(appId, listener),
    async (draftId, fields) => {
      const sessionId = appConversation?.target()?.sessionId
      if (sessionId === undefined || typeof opened.remote.shareDraft !== 'function') return false
      const result = await opened.remote.shareDraft(sessionId, draftId, fields)
      return result.ok && result.value
    },
    async (draftId) => {
      const sessionId = appConversation?.target()?.sessionId
      if (sessionId === undefined || typeof opened.remote.revokeDraftShare !== 'function') return false
      const result = await opened.remote.revokeDraftShare(sessionId, draftId)
      return result.ok && result.value
    },
    currentPageId,
    areaSettings)
  // The trailing badge needs live state, and the platform's trailing slot
  // declaration carries no business inject face: contribute one root hook.
  ctx.slots.provideRoot({ hooks: { applicationsRail: shell.state, applicationsPreferences: preferences } })
  bindRailEntry(ctx)
  ctx.slots.inject('sidebar.session.row.leading', () => ctx.slots.register({
    name: 'sidebar.session.row.leading',
    id: 'applications.session-marker',
    order: 0,
    locale: NS,
  }, SessionRowMarker))
  // The built-in editor's guidance follows the Session's ownership: the
  // application-area conversation and a development conversation mean
  // something different from an ordinary chat.
  ctx.slots.inject('conversation.input.placeholder', () => ctx.slots.register({
    name: 'conversation.input.placeholder',
    priority: 10,
    select: ({ sessionId }) => {
      const hint = composerPlaceholder(
        sessionId,
        appConversationTargets().map(target => target.sessionId),
        preferences.getSnapshot().developmentSessions ?? [],
        (appId) => {
          const view = views.views().get(appId)
          const named = typeof view?.name === 'function' ? view.name() : view?.name
          return named ?? appId
        },
      )
      if (hint === undefined) return null
      const t = ctx.locale.bind(NS)
      return { text: hint.app === undefined ? t('conversation.placeholderApp') : t('conversation.placeholderDevelopment', { app: hint.app }) }
    },
  }, ApplicationsPlaceholder))
  bindReferenceSources(ctx, shell, views, pageContext, {
    isOwner: sessionId => appConversationTargets().some(target => target.sessionId === sessionId)
      || (preferences.getSnapshot().developmentSessions ?? []).some(entry => entry.sessionId === sessionId),
    boundApp: sessionId => (preferences.getSnapshot().developmentSessions ?? []).find(entry => entry.sessionId === sessionId)?.appId,
  })
  // The DSH conversation header offers the same Session to the app-area dock.
  ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions',
    id: 'applications.open-in-area',
    order: 10,
  }, (slotProps: HeaderActionProps) => {
    const sessionId = slotProps.sessionId
    const appConversation = appConversationTargets().some(target => target.sessionId === sessionId)
    const development = (preferences.getSnapshot().developmentSessions ?? []).find(entry => entry.sessionId === sessionId)
    const kind: import('./dock.ts').DockTabKind | undefined = appConversation ? 'app-conversation' : development !== undefined ? 'development' : undefined
    // An ordinary Session does not belong to the app area and gets no header bridge.
    if (kind === undefined) return null
    return OpenInAreaAction({
      sessionId,
      kind,
      ...(development === undefined ? {} : { appId: development.appId }),
      dock,
      selectPanel: () => { ctx.layout.selectPanel(APPLICATION_PANEL_KEY) },
      label: t('dock.openInArea'),
    })
  }))
  // The ordinary conversation's temporary @ scope: show it and let the human
  // revoke it while the turn is still running.
  ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
    name: 'conversation.session.header.actions',
    id: 'applications.turn-scope',
    order: 20,
  }, (slotProps: HeaderActionProps) => {
    const sessionId = slotProps.sessionId
    const owned = appConversationTargets().some(target => target.sessionId === sessionId)
      || (preferences.getSnapshot().developmentSessions ?? []).some(entry => entry.sessionId === sessionId)
    if (owned) return null
    return TurnScopeControl({ sessionId, remote: opened.remote, t })
  }))

  shell.start()
  return async () => { await opened.dispose?.() }
}

export * from './navigation.ts'
