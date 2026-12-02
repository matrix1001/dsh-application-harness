// @vitest-environment jsdom
/** Shared doubles, fixtures and mount helpers for the split application-panel suites. */
import { Context } from '@deepseek-ai/cordis'
import { useEffect } from 'react'
import { act, cleanup, fireEvent, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { SlotTestRuntime, type SlotView } from '@deepseek-ai/dsh-client-test-runtime'
import { apply as applyLocale, inject as localeInject } from '@deepseek-ai/dsh-client-locale/client'
import type { ILayout, MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type { CandidateRequest, ClientSessionContext, InputTriggerCandidate, InputTriggerSource } from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { AppDataImportResult, AppDataRestorePreview, AppDataRestoreResult, AppInfo, AppOp, AppStatus, CallOutcome, Caller, CapabilityGrant, DelegationInfo, HistoryRecord, OnboardingState, PendingConfirmation, TaskSnapshot, WatchEvent } from '@matrix1001/dsh-application-harness-host-bridge/client'
import { apply, inject } from '../src/client/index.ts'
import { APPLICATION_PANEL_KEY } from '../src/client/panel-key.ts'
import type { ApplicationView } from '../src/client/contract.ts'
/** One successful Remote answer. */
export function ok<T>(value: T): RemoteResult<T> {
  return { ok: true, value }
}

/** One carrier-level Remote failure (an outcome that never arrived). */
export function carrierFailure<T>(): RemoteResult<T> {
  return { ok: false, error: new RemoteError('gateway/internal', 'the carrier is gone', {}) }
}

/** One application row. */
export function app(id: string, status: AppStatus = 'available', ops: readonly AppOp[] = []): AppInfo {
  const failed = status === 'failed'
  const incomplete = status === 'stop-incomplete'
  return {
    id,
    name: `${id} title`,
    description: `${id} description`,
    version: '1.2.3',
    health: failed || incomplete ? 'degraded' : 'ok',
    activation: failed ? 'disabled' : 'enabled',
    runtime: status === 'available' ? 'ready' : status === 'starting' ? 'starting' : status === 'stopping' || status === 'stop-incomplete' ? 'stopping' : 'stopped',
    ...(failed ? { reason: 'platform.start-failed', detail: `${id} failed to start` } : incomplete ? { reason: 'platform.stop-incomplete', detail: `${id} stop incomplete` } : {}),
    needs: [],
    ops,
  }
}

/** One declared operation. */
export function op(name: string, description = `${name} description`): AppOp {
  return { name, description, params: {}, exposure: {} }
}

/** One settled history record. */
export function record(callId: string, over: Partial<HistoryRecord> = {}): HistoryRecord {
  return {
    callId,
    caller: { kind: 'human' },
    target: 'workbook',
    op: 'write',
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: '2026-01-01T00:00:01.000Z',
    status: 'success',
    ...over,
  }
}

/** One pending confirmation. */
export function confirmation(id: string): PendingConfirmation {
  return {
    id,
    caller: { kind: 'ai', sessionId: 'session-1' },
    capability: 'workbook#delete',
    reason: 'the agent wants to delete a task',
    preview: { effect: 'write', args: '{"id":"task-1"}' },
    interaction: { kind: 'page', clientId: 'peer-1', pageId: 'page-1' },
    at: '2026-01-01T00:00:02.000Z',
  }
}

/** One capability grant. */
export function grant(caller: Caller, capabilities: readonly string[]): CapabilityGrant {
  return { caller, capabilities: [...capabilities], grantedAt: '2026-01-01T00:00:03.000Z' }
}

/** A page that reports one note from an effect, as every real page does. */
export function notePage(): ApplicationView {
  return {
    name: 'Notebook',
    Component: (viewProps) => {
      useEffect(() => viewProps.pageContext.report({
        record: { appId: 'workbook', kind: 'note', id: 'n1' },
        selection: [{ appId: 'workbook', kind: 'note', id: 'n1' }],
        view: 'list',
        draftId: 'draft-1',
        filters: { status: 'open' },
        visibleRange: { from: '2026-01-01', to: '2026-01-31' },
        dirty: true,
        selectionNote: '笔记页选中',
        label: '笔记 n1',
      }), [])
      return <p data-testid="view-body">page</p>
    },
  }
}

/** A page that reports only its label (no record), the ambient-context shape. */
export function labelPage(): ApplicationView {
  return {
    Component: (viewProps) => {
      useEffect(() => viewProps.pageContext.report({ label: '磁盘分析' }), [])
      return <p data-testid="label-page">label page</p>
    },
  }
}

/** A page that renders its own marker, for the navigation and switching cases. */
export function markerPage(marker: string, name?: string): ApplicationView {
  return {
    ...(name === undefined ? {} : { name }),
    Component: () => <p data-testid={`${marker}-page`}>{`${marker} page`}</p>,
  }
}

/** A page whose button asks the shell for a cross-application record. */
export function jumpPage(target: string): ApplicationView {
  return {
    Component: (props) => (
      <button
        type="button"
        data-testid="jump-page"
        onClick={() => {
          props.navigation?.open({ appId: target, record: { appId: target, kind: 'record', id: 'r1' }, view: 'detail' })
        }}
      >jump</button>
    ),
  }
}

/** A page that registers fixed page actions and records them. */
export function actionPage(received: Array<{ action: string; input: unknown }>): ApplicationView {
  return {
    Component: (props) => {
      useEffect(() => props.pageActions?.onAction((action, input) => {
        received.push({ action, input })
        return !(input as { refuse?: boolean } | undefined)?.refuse
      }), [props.pageActions])
      return <p data-testid="action-page">action page</p>
    },
  }
}

/** A page that shares a draft and serves its shared read. */
export function draftPage(received: Array<unknown>): ApplicationView {
  return {
    Component: (props) => {
      useEffect(() => props.drafts?.onRead((input) => {
        received.push(input)
        return { revision: 'r1', values: { '/title': 'shared' } }
      }), [props.drafts])
      useEffect(() => props.drafts?.onUpdate((input) => {
        received.push(input)
        return input.revision === 'old' ? { conflict: true } : { revision: 'r2', values: input.values }
      }), [props.drafts])
      return <><button type="button" data-draft-share onClick={() => { void props.drafts?.share({ draftId: 'd1', fields: ['/title'] }) }}>share</button><button type="button" data-draft-revoke onClick={() => { void props.drafts?.revoke({ draftId: 'd1' }) }}>revoke</button></>
    },
  }
}

/** One controllable watch stream (the shell never sends on the uplink). */
export class FakeWatch {
  readonly frames: WatchEvent[] = []
  disposed = false
  private ended = false
  private failure: unknown
  private wake: (() => void) | undefined

  push(event: WatchEvent): void {
    this.frames.push(event)
    this.wakeUp()
  }

  end(): void {
    this.ended = true
    this.wakeUp()
  }

  fail(error: unknown): void {
    this.failure = error
    this.wakeUp()
  }

  dispose(): void {
    this.disposed = true
    this.end()
  }

  send(): void {}

  async *[Symbol.asyncIterator](): AsyncGenerator<WatchEvent> {
    while (true) {
      const next = this.frames.shift()
      if (next !== undefined) {
        yield next
        continue
      }
      if (this.failure !== undefined) throw this.failure
      if (this.ended) return
      await new Promise<void>((resolve) => { this.wake = resolve })
    }
  }

  private wakeUp(): void {
    const wake = this.wake
    this.wake = undefined
    wake?.()
  }
}

/** A watch that ignores disposal, so a test can deliver a late old-generation failure. */
export class LingerWatch {
  private readonly done = Promise.withResolvers<void>()
  private failure: unknown
  dispose(): void { /* deliberately does not settle the iterator */ }
  fail(error: unknown): void { this.failure = error; this.done.resolve() }
  async *[Symbol.asyncIterator](): AsyncGenerator<WatchEvent> {
    await this.done.promise
    throw this.failure
  }
}

/** The Remote namespace double every case drives. */
/** One delegation record the management/send surfaces read. */
export function delegationRecord(over: Partial<DelegationInfo> = {}): DelegationInfo {
  return {
    id: 'delegation-1',
    appId: 'workbook',
    title: 'Review the draft',
    instructions: 'Review the prepared draft and report what changed',
    status: 'pending',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  }
}

export function fakeRemote() {
  return {
    list: vi.fn(async (): Promise<RemoteResult<readonly AppInfo[]>> => ok<readonly AppInfo[]>([
      app('workbook', 'available', [op('write')]),
      app('disk-analysis', 'available', [op('scan')]),
      app('info-hub'),
    ])),
    call: vi.fn(async (appId: string, opName: string, _args?: unknown, _requestId?: string): Promise<RemoteResult<CallOutcome>> =>
      ok<CallOutcome>({ callId: 'runtime-1', status: 'success', result: { called: `${appId}#${opName}` } })),
    cancel: vi.fn(async (): Promise<RemoteResult<boolean>> => ok(true)),
    dataInfo: vi.fn(async (appId: string) => ok({ appId, path: '/tmp/app-data.sqlite', byteSize: 1024, schemaVersion: 2, documentCount: 1, collections: { notes: 3 }, backups: [] as Array<{ path: string; byteSize: number; modifiedAt: number }>, backupCount: 0 })),
    dataExport: vi.fn(async () => ok({ fileName: 'application-harness-workbook.json', json: '{"version":1}' })),
    dataImportPreview: vi.fn(async (appId: string) => ok({ appId, apps: 1, documents: 1, collections: 0, newDocuments: 1, overwrittenDocuments: 0, removedDocuments: 0, newCollectionItems: 0, overwrittenCollectionItems: 0, removedCollectionItems: 0, planId: 'plan_import_1', expiresAt: Date.now() + 60_000 })),
    dataImport: vi.fn(async (appId: string): Promise<RemoteResult<AppDataImportResult>> => ok({ appId, apps: 1, documents: 1, collections: 0, newDocuments: 1, overwrittenDocuments: 0, removedDocuments: 0, newCollectionItems: 0, overwrittenCollectionItems: 0, removedCollectionItems: 0, backupPath: '/tmp/app-data.before-import.sqlite', reload: 'ok' })),
    dataReload: vi.fn(async () => ok(undefined)),
    dataPruneBackups: vi.fn(async () => ok({ removed: 2 })),
    dataRestorePreview: vi.fn(async (appId: string, backupPath: string): Promise<RemoteResult<AppDataRestorePreview>> => ok<AppDataRestorePreview>({
      appId, backupPath, backupModifiedAt: 1, backupByteSize: 1,
      documents: { backupOnly: 0, currentOnly: 0, modified: 0, unchanged: 0 },
      collections: { backupOnly: 0, currentOnly: 0, modified: 0, unchanged: 0 },
      conflicts: [], conflictCount: 0, truncated: false, metaChanged: [], previewFingerprint: 'fingerprint', planId: 'plan_restore', expiresAt: Date.now() + 60_000,
    })),
    dataRestore: vi.fn(async (appId: string, backupPath: string, _previewFingerprint?: string, _planId?: string, _requestId?: string): Promise<RemoteResult<AppDataRestoreResult>> => ok<AppDataRestoreResult>({
      appId, restoredFrom: backupPath, backupPath: '/tmp/pre-restore.sqlite', documents: 1, collections: 0, reload: 'ok',
    })),
    history: vi.fn(async (): Promise<RemoteResult<readonly HistoryRecord[]>> => ok<readonly HistoryRecord[]>([record('call-1')])),
    tasks: vi.fn(async (): Promise<RemoteResult<readonly TaskSnapshot[]>> => ok<readonly TaskSnapshot[]>([])),
    cancelTask: vi.fn(async (): Promise<RemoteResult<'accepted' | 'settled' | 'not-found'>> => ok('accepted' as const)),
    ensureConversationWorkspace: vi.fn(async (): Promise<RemoteResult<string>> => ok('/home/user/dsh-workspaces/app-conversation/default')),
    applicationSettings: vi.fn(async () => ok({ conversationWorkspace: '/tmp/conversation', screenshot: 'allow' as const })),
    setConversationWorkspace: vi.fn(async (_path: string | null) => ok({ conversationWorkspace: '/tmp/conversation', screenshot: 'allow' as const })),
    setScreenshotAllowed: vi.fn(async (_allowed: boolean) => ok({ conversationWorkspace: '/tmp/conversation', screenshot: 'forbid' as const })),
    developmentSourceRoot: vi.fn(async (_appId: string): Promise<RemoteResult<string | undefined>> => ok('/src/application')),
    clearDevelopmentSession: vi.fn(async (): Promise<RemoteResult<boolean>> => ok(true)),
    setAppConversationContext: vi.fn(async (): Promise<RemoteResult<boolean>> => ok(true)),
    policies: vi.fn(async (): Promise<RemoteResult<readonly import('@matrix1001/dsh-application-harness-host-bridge/client').OperationPolicyEntry[]>> => ok([])),
    setActivation: vi.fn(async (_appId: string, _activation: 'enabled' | 'disabled'): Promise<RemoteResult<readonly AppInfo[]>> => ok([])),
    checkHealth: vi.fn(async (_appId: string): Promise<RemoteResult<readonly AppInfo[]>> => ok<readonly AppInfo[]>([app('workbook')])),
    setAppModel: vi.fn(async (_appId: string, _selection: { provider: string; model: string } | null): Promise<RemoteResult<boolean>> => ok(true)),
    modelCatalog: vi.fn(async (): Promise<RemoteResult<{ providers: readonly unknown[] }>> => ok({ providers: [] })),
    modelUsage: vi.fn(async (): Promise<RemoteResult<import('@matrix1001/dsh-application-harness-host-bridge/client').ModelUsageSummary>> => ok({ calls: 2, succeeded: 1, failed: 1, cancelled: 0, usageMissing: 0, totalDurationMs: 5, inputTokens: 10, outputTokens: 20 })),
    modelLimits: vi.fn(async (): Promise<RemoteResult<{ background: boolean; maxConcurrent?: number; maxCallsPerMinute?: number }>> => ok({ background: true })),
    setModelLimits: vi.fn(async (): Promise<RemoteResult<boolean>> => ok(true)),
    completePageCommand: vi.fn(async (): Promise<RemoteResult<boolean>> => ok(true)),
    shareDraft: vi.fn(async (): Promise<RemoteResult<boolean>> => ok(true)),
    revokeDraftShare: vi.fn(async (): Promise<RemoteResult<boolean>> => ok(true)),
    setPolicy: vi.fn(async (): Promise<RemoteResult<readonly import('@matrix1001/dsh-application-harness-host-bridge/client').OperationPolicyEntry[]>> => ok([])),
    grants: vi.fn(async (): Promise<RemoteResult<readonly CapabilityGrant[]>> => ok<readonly CapabilityGrant[]>([grant({ kind: 'ai', sessionId: 'session-1' }, ['workbook#write'])])),
    onboarding: vi.fn(async (): Promise<RemoteResult<OnboardingState>> => ok<OnboardingState>({ apps: {} })),
    markOnboardingSeen: vi.fn(async (): Promise<RemoteResult<OnboardingState>> => ok<OnboardingState>({ apps: {} })),
    pendingConfirmations: vi.fn(async (): Promise<RemoteResult<readonly PendingConfirmation[]>> => ok<readonly PendingConfirmation[]>([confirmation('confirmation-1')])),
    answerConfirmation: vi.fn(async (): Promise<RemoteResult<boolean>> => ok(true)),
    cancelConfirmation: vi.fn(async (): Promise<RemoteResult<boolean>> => ok(true)),
    grant: vi.fn(async (): Promise<RemoteResult<CapabilityGrant>> => ok(grant({ kind: 'app', appId: 'workbook' }, ['capability:model']))),
    revoke: vi.fn(async (): Promise<RemoteResult<void>> => ok(undefined)),
    delegations: vi.fn(async (): Promise<RemoteResult<readonly DelegationInfo[]>> => ok<readonly DelegationInfo[]>([delegationRecord()])),
    delegation: vi.fn(async (id: string): Promise<RemoteResult<DelegationInfo>> => ok(delegationRecord({ id }))),
    sendDelegation: vi.fn(async (id: string, sessionId: string, supplement?: string): Promise<RemoteResult<DelegationInfo>> =>
      ok(delegationRecord({ id, status: 'active', sessionId, ...(supplement === undefined ? {} : {}) }))),
    cancelDelegation: vi.fn(async (id: string): Promise<RemoteResult<DelegationInfo>> =>
      ok(delegationRecord({ id, status: 'ended', outcome: 'cancelled' }))),
    watch: vi.fn((): FakeWatch => new FakeWatch()),
  }
}

export type RemoteDouble = ReturnType<typeof fakeRemote>

/** One mounted area harness. */
export interface Harness {
  readonly runtime: SlotTestRuntime
  readonly remote: RemoteDouble
  readonly selectPanel: ReturnType<typeof vi.fn>
  /** The watch generation the shell opened (the newest one). */
  stream(): FakeWatch
}

/**
 * Provide the `layout` service the area injects: a stateful double (the real
 * face moves its selection on `selectPanel` and notifies), so a case can assert
 * what a SECOND activation of the same entry means — the entry reads the
 * selection before it moves it.
 */
export function provideLayout(ctx: Context): { selectPanel: ReturnType<typeof vi.fn> } {
  const activePanelId: { current: MainPanelId | null } = { current: null }
  const listeners = new Set<() => void>()
  const selectPanel = vi.fn((id: string | null) => {
    activePanelId.current = id as MainPanelId | null
    for (const listener of [...listeners]) listener()
  })
  const layout = {
    panelInfo: {
      getSnapshot: () => ({ activePanelId: activePanelId.current }),
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
    },
    selectPanel,
    beginNavigation: vi.fn(() => new AbortController().signal),
    toggleSidebar: vi.fn(),
    openRightbar: vi.fn(),
    closeRightbar: vi.fn(),
  } satisfies ILayout
  ctx.provide('layout', layout)
  return { selectPanel }
}

/**
 * Assemble the runtime the area needs: the Remote double with its namespace
 * installed, the layout double, the locale plugin (with the stand-ins its own
 * injects want), both slots the plugin binds into, and the plugin itself.
 * @param configure - optional last touch on the double before the plugin mounts
 *   (a case whose rows or answers differ from the defaults).
 * @param provideServices - optional last touch on the context, for a case that
 *   mounts a service the plugin joins when it is there (the trigger registry).
 * @returns the harness.
 */
export async function mountPanel(
  configure?: (remote: RemoteDouble) => void,
  provideServices?: (ctx: Context) => void,
  extraNamespaces?: Record<string, unknown>,
  seed?: (runtime: SlotTestRuntime) => Promise<void>,
): Promise<Harness> {
  const remote = fakeRemote()
  configure?.(remote)
  const runtime = await SlotTestRuntime.create()
  runtime.remote.provideNamespaces({ applications: remote, ...extraNamespaces })
  const { selectPanel } = provideLayout(runtime.ctx)
  // The locale plugin declares `connection` (informational) and `configForms`
  // (`get` misses = nothing persisted) — minimal stand-ins keep its fiber from
  // suspending without standing in for anything this package reads.
  runtime.ctx.provide('connection', {} as never)
  runtime.ctx.provide('configForms', { get: () => undefined } as never)
  provideServices?.(runtime.ctx)
  await seed?.(runtime)
  await runtime.ctx.plugin({ inject: localeInject, apply: applyLocale }).await()
  await runtime.declare({
    'main': { kind: 'keyed', scope: 'root' },
    'sidebar.panellist': { kind: 'list', scope: 'root' },
    'sidebar.panellist.trailing': { kind: 'list', scope: 'root' },
    'conversation.input.placeholder': { kind: 'chain', scope: 'session' },
  })
  await runtime.mount({ inject: [...inject], apply })
  await settle()
  return {
    runtime,
    remote,
    selectPanel,
    stream: () => remote.watch.mock.results.at(-1)?.value as FakeWatch,
  }
}

/** Let the shell's asynchronous work run inside act. */
export async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) })
}

/** Seed the Workspace registry with explicit Session membership. */
export async function seedWorkspaces(
  runtime: SlotTestRuntime,
  rows: readonly { readonly workspaceId: string; readonly sessionIds: readonly string[] }[],
  phase: 'pending' | 'ready' = 'ready',
): Promise<void> {
  await runtime.workspaces.update((draft) => {
    draft.phase = phase
    draft.items = rows.map(row => ({
      workspaceId: row.workspaceId,
      path: `/${row.workspaceId}`,
      title: row.workspaceId,
      sessionIds: row.sessionIds,
      createdAt: '',
      updatedAt: '',
    })) as never
  })
}

/** Render the keyed main entry (the area). */
export function renderPanel(harness: Harness): SlotView<'main'> {
  return harness.runtime.renderSlot('main', {}, { entryKey: APPLICATION_PANEL_KEY })
}

/**
 * Register one application's contribution into the live registry. Inside act:
 * the area subscribes to the registry, so a late registration re-renders it.
 * @returns the unregister export function.
 */
export function register(harness: Harness, appId: string, view: ApplicationView): () => void {
  let dispose: () => void = () => {}
  act(() => { dispose = harness.runtime.ctx.applicationViews.register(appId, view) })
  return dispose
}

/** One application's tab in the header. */
export function navRow(panel: SlotView<'main'>, appId: string): HTMLElement {
  const row = panel.container.querySelector(`[data-app-tab="${appId}"]`)
  if (!(row instanceof HTMLElement)) throw new Error(`the header has no tab for ${appId}`)
  return row
}

/** The application tab strip. */
export function nav(panel: SlotView<'main'>): HTMLElement {
  const element = panel.container.querySelector('[data-app-tabs]')
  if (!(element instanceof HTMLElement)) throw new Error('the area rendered no application tabs')
  return element
}

/** The open management page (the area keeps it inside the application frame). */
export function dialog(): HTMLElement {
  const element = document.body.querySelector('[data-manage-page]')
  if (!(element instanceof HTMLElement)) throw new Error('the management dialog is not open')
  return element
}

/** Testing Library queries bound to the open management page. */
export function inDialog() {
  return within(dialog())
}

/** One element the dialog must have rendered, by selector. */
export function inDocument(selector: string): HTMLElement {
  const element = document.body.querySelector(selector)
  if (!(element instanceof HTMLElement)) throw new Error(`nothing matches ${selector}`)
  return element
}

/** Open one data action's confirm dialog through its trigger, then confirm it. */
export async function confirmDataAction(trigger: Element | null): Promise<void> {
  if (trigger === null) throw new Error('nothing to confirm')
  fireEvent.click(trigger)
  await waitFor(() => { expect(document.body.querySelector('[data-data-confirm-dialog]')).not.toBeNull() })
  fireEvent.click(inDocument('[data-data-confirm-yes]'))
  await waitFor(() => { expect(document.body.querySelector('[data-data-confirm-dialog]')).toBeNull() })
}

/** Open the management surface at its list, from the all-applications menu. */
export function openManageList(panel: SlotView<'main'>): void {
  const entry = panel.container.querySelector('[data-app-all]')
  if (!(entry instanceof HTMLElement)) throw new Error('the header offers no all-applications entry')
  fireEvent.click(entry)
  fireEvent.click(inDocument('[data-app-manage-list]'))
}

/**
 * Mount the area against a stub trigger registry that records what joins it
 * and removes it again on the registration's disposer.
 * @returns the harness and the live source list.
 */
export async function mountWithTriggers(): Promise<Harness & { registered: InputTriggerSource[] }> {
  const registered: InputTriggerSource[] = []
  const harness = await mountPanel(undefined, (ctx) => {
    ctx.reflect.provide('inputTriggers', {
      registerSource: (source: InputTriggerSource) => {
        registered.push(source)
        return () => { const at = registered.indexOf(source); if (at >= 0) registered.splice(at, 1) }
      },
      sessionOf: () => { throw new Error('the page source resolves no controller') },
    } as never)
  })
  return { ...harness, registered }
}

/** Ask one source for its rows, the way the pipeline does on `@`. */
export function rowsFor(source: InputTriggerSource, sessionId: string): Promise<readonly InputTriggerCandidate[]> {
  return source.candidates(
    { sessionId } as ClientSessionContext,
    { query: '', position: 'inline', drilled: false, signal: new AbortController().signal } satisfies CandidateRequest,
  )
}

export function rows(source: InputTriggerSource): Promise<readonly InputTriggerCandidate[]> {
  return rowsFor(source, 'session-1')
}

/**
 * jsdom has no ResizeObserver. The platform's Tooltip and the area's own
 * narrow-width observer both construct one; the stand-in keeps their effects
 * from crashing without pretending a layout exists. Narrow behavior is
 * covered by the browser lane, where the real observer runs.
 */
export class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** The page source among the sources this plugin registered. */
export function pageSource(harness: Harness & { registered: InputTriggerSource[] }): InputTriggerSource {
  const source = harness.registered.find(candidate => candidate.name === 'page')
  if (source === undefined) throw new Error('no page source registered')
  return source
}

/** The application source among the sources this plugin registered. */
export function applicationSource(harness: Harness & { registered: InputTriggerSource[] }): InputTriggerSource {
  const source = harness.registered.find(candidate => candidate.name === 'application')
  if (source === undefined) throw new Error('no application source registered')
  return source
}
export function installPanelHooks(): void {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    // The area's preferences and the per-application view state persist through
    // localStorage: a case must never inherit the previous one's choices.
    localStorage.clear()
  })
}
