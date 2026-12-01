/**
 * The browser's one door to the applications this host runs: the `applications`
 * Remote namespace over the application runtime.
 *
 * Everything here is a VIEW of `ctx.applications` — the runtime owns
 * registration, the one call path (identity, availability, declaration,
 * parameters, openness, grant or confirmation) and the lifecycle. The bridge
 * adds exactly what a browser needs and nothing else: the application rows,
 * the call path with a cancel handle, the basic history, grant management,
 * the confirmation channel (the caller's own AI session dialog when that
 * session has an open turn, otherwise the out-of-session table), application
 * stop, and one watch stream carrying change, progress and confirmation events.
 *
 * **The identity is fixed at this door.** Every call this surface makes is
 * `{ kind: 'human' }` — the browser IS the human's way in, and an identity is
 * never read from the request. AI and peer calls reach the same runtime through
 * their own entry points, never through here.
 *
 * **The confirmation channel is the bridge.** The runtime asks a
 * {@link ConfirmationPort} whenever a call needs the user's consent; with no
 * channel a `confirm` operation is refused. This bridge is that channel, with
 * two routes that both fail closed: a call made inside a running session turn
 * asks through the platform's User Approval service (the agent that is driving
 * the turn answers for its own session dialog), and everything else parks in
 * the browser table until a browser answers it (`answerConfirmation`). A full
 * table, an approval service that cannot deliver the question, and an answered
 * question that was withdrawn all report `unavailable` — a question nobody can
 * hold is a call nobody may run.
 * @module @matrix1001/dsh-application-harness-host-bridge
 */

import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync, unlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { declaredCallOps, platformCapability } from '@matrix1001/dsh-application-harness-runtime'
import AppStore from '@matrix1001/dsh-application-harness-store'
import { SqliteDataStore } from '@matrix1001/dsh-application-harness-store/sqlite-store'
import type { DataStoreExport } from '@matrix1001/dsh-application-harness-store/sqlite-store'
import { GrantFileStore } from './grants.ts'
import { PolicyFileStore } from './policies.ts'
import { ActivationFileStore } from './activation.ts'
import { ModelSelectionStore } from './models.ts'
import { ModelUsageStore, type ModelUsageRecord } from './usage.ts'
import { ModelLimitGate, ModelLimitStore } from './limits.ts'
import { SettingsFileStore, SETTINGS_DEFAULTS, withinDirectory, type AppSettings } from './settings.ts'
import { classifyDirectory, type AppRootCacheEntry, type IdentityInputs, type SessionIdentity } from './identity.ts'
import { DelegationStore, MAX_DELEGATION_SUPPLEMENT, delegationContextMessage } from './delegations.ts'
import type { DelegationReportInput } from './delegations.ts'
import { FileHistory } from './history.ts'
import { FileTasks } from './tasks.ts'
import { OnboardingFileStore } from './onboarding.ts'
import { DataPlanStore, type DataPlanEntry } from './data-plans.ts'
import { eventCapability } from '@matrix1001/dsh-application-harness-runtime'
import type {
  ApplicationRuntime, AppDeclaration, AppRegistration, ConfirmationAnswer, ConfirmationPort, ConfirmationRequest, ObjectRef, OperationPolicy, OperationPolicyEntry, RuntimeState,
} from '@matrix1001/dsh-application-harness-runtime'
// The in-session confirmation route asks the platform's User Approval service
// for the agent that is driving the current turn, so these three type-only
// imports are the seams it resolves through (`ctx.approval`, `ctx.agents`) and
// the session vocabulary its turn check speaks. Absent at runtime in a
// composition without them, which the route tolerates by falling back to the
// browser table.
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ApprovalService } from '@deepseek-ai/dsh-user-approval'
// The wire vocabulary is taken from `./types` — the browser-facing declarations
// this package owns. The runtime's own vocabulary is re-exported there where it
// is already a wire type, and mirrored where the runtime keeps it out of its
// public type subpath (`CallOutcome`, `HistoryRecord`) or where it is not a
// wire type at all (`JsonValue`).
import type {
  AppDataBackup, AppDataExport, AppDataImportPreview, AppDataImportResult, AppDataInfo, AppDataPruneResult, AppDataRestoreConflict, AppDataRestorePreview, AppDataRestoreResult, AppInfo, AppStatus, CallOutcome, Caller, CapabilityGrant, ConfirmationDecision, ConfirmationOutcome,
  DelegationInfo, HistoryRecord, InteractionContext, JsonValue, ModelCatalog, ModelLimits, ModelUsageSummary, ObjectResolutionResult, OnboardingState, PageCommand, PendingConfirmation, TaskCancelResult, TaskSnapshot, WatchEvent,
} from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * The bridge's own row. Optional on purpose: a composition may mount the
     * runtime without a browser face (the keyless examples do), and the wire
     * surface is only there when this row is.
     */
    applicationBridge?: ApplicationBridge
  }
}

/** How many confirmations may wait for a human answer at once. */
/** How long a page command waits for its owner client before failing closed. */
const PAGE_COMMAND_TIMEOUT_MS = 5_000

export const CONFIRMATION_CAPACITY = 32

/** How many frames one watch stream may buffer before it asks the client to resync. */
export const WATCH_QUEUE_CAPACITY = 256

/** The `app-bridge` row's config. */
export interface Config {
  /**
   * Where the durable grant table lives. Absent = the harness home's
   * `application-harness/grants.json` (the same `dshHomePath` convention as the
   * application store), so the row mounts with no config at all and approvals
   * still survive a restart. A deployment that wants another location names it
   * here.
   */
  grantsPath?: string
  /** Where the operation policy table lives; absent = the harness home. */
  policiesPath?: string
  /** Where the disabled-application set lives; absent = the harness home. */
  activationPath?: string
  /** Where the application-area settings live; absent = the harness home. */
  settingsPath?: string
  /** Where the per-application fixed model routes live; absent = the harness home. */
  modelSelectionsPath?: string
  /** Where the per-application model usage aggregates live; absent = the harness home. */
  modelUsagePath?: string
  /** Where the per-application model limits live; absent = the harness home. */
  modelLimitsPath?: string
  /**
   * Where the first-run onboarding record lives. Absent = the harness home's
   * `application-harness/onboarding.json`. This is a notification record (which card the
   * human already answered), never authorization: the grants stay in
   * `grants.json`.
   */
  onboardingPath?: string
  /**
   * Where the durable call history lives. Absent = the harness home's
   * `application-harness/history.jsonl`. The bridge owns the file and feeds the
   * runtime's history sink, so history survives a restart.
   */
  historyPath?: string
  /** Where the durable task projection lives. Absent = `application-harness/tasks.jsonl`. */
  tasksPath?: string
  /**
   * Where the application conversation's Session identity lives. Absent =
   * `application-harness/app-conversation.json`. The host marks this Session at boot and
   * after every explicit registration, so the full application tool surface is
   * independent of which browser entry opened the conversation.
   */
  /**
   * Where the durable delegation records live. Absent = the harness home's
   * `application-harness/delegations.json` (the same convention as the other
   * host records). The file holds every application's delegations, so the host
   * owns it, not an application.
   */
  delegationsPath?: string
}

/**
 * One confirmation waiting for its answer: the record the browser reads, the
 * listener that ends it with its call, and the resolver the runtime awaits.
 */
interface PendingConfirmationEntry {
  readonly request: PendingConfirmation
  /** The runtime's own cancellation signal for the waiting call. */
  readonly signal: AbortSignal
  /** Ends this entry when the signal aborts; removed again when it settles. */
  readonly abort: () => void
  readonly settle: (answer: ConfirmationAnswer) => void
}

/** The one transfer bound: an export larger than this cannot be imported back. */
const MAX_TRANSFER_BYTES = 64 * 1024 * 1024
/** Refuse an import body before JSON.parse allocates a tree for it. */
const MAX_IMPORT_BYTES = MAX_TRANSFER_BYTES
/** Refuse to produce an export the same page could not import. */
const MAX_EXPORT_BYTES = MAX_TRANSFER_BYTES
/** Refuse deeply nested imports; a JSON export is a document tree, not a stack. */
const MAX_IMPORT_DEPTH = 40
const MAX_IMPORT_NODES = 200_000

/** Walk a parsed JSON tree once, refusing excessive depth/node count. */
function assertBoundedJson(value: unknown): void {
  let nodes = 0
  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }]
  while (stack.length > 0) {
    const next = stack.pop()!
    nodes += 1
    if (nodes > MAX_IMPORT_NODES) throw new Error(`the import exceeds ${String(MAX_IMPORT_NODES)} nodes`)
    if (next.depth > MAX_IMPORT_DEPTH) throw new Error(`the import exceeds depth ${String(MAX_IMPORT_DEPTH)}`)
    if (Array.isArray(next.value)) {
      for (const entry of next.value) stack.push({ value: entry, depth: next.depth + 1 })
    } else if (next.value !== null && typeof next.value === 'object') {
      for (const entry of Object.values(next.value)) stack.push({ value: entry, depth: next.depth + 1 })
    }
  }
}

/**
 * The host application surface. One instance per host; it mounts only with an
 * application runtime (`ctx.applications`), and unmounting it stops every
 * application and closes every watch stream.
 */
/**
 * Keep only the fields a partial share named. The page controller is asked to
 * filter too; this second fence is the host's, because the page's values are
 * untrusted wire data and an older page may return the whole draft.
 * @param values - the page's values object.
 * @param fields - the shared JSON-pointer scope, or undefined for the whole draft.
 * @returns the values object restricted to the shared scope.
 */
function sharedDraftValues(values: JsonValue, fields: readonly string[] | undefined): JsonValue {
  // Callers have already validated that `values` is an object.
  if (fields === undefined) return values
  return Object.fromEntries(Object.entries(values as Record<string, JsonValue>).filter(([field]) => fields.includes(field))) as JsonValue
}

export class ApplicationBridge extends TypertRemoteService {
  /**
   * The runtime is the only thing this surface views; without it there is
   * nothing to expose, so the row does not mount at all.
   */
  static inject = ['applications', 'applicationStore']

  /** The row config schema: validated before the plugin starts (fail loud). */
  static Config = Schema.object({ grantsPath: Schema.string(), policiesPath: Schema.string(), activationPath: Schema.string(), onboardingPath: Schema.string(), historyPath: Schema.string(), tasksPath: Schema.string(), modelSelectionsPath: Schema.string(), modelUsagePath: Schema.string(), modelLimitsPath: Schema.string(), delegationsPath: Schema.string(), settingsPath: Schema.string() })

  private readonly runtime: ApplicationRuntime
  /** The host-side first-run record (fail-open reads, atomic serialized writes). */
  private readonly onboardingStore: OnboardingFileStore
  /** Per-application fixed model routes (absent = follow the platform default). */
  private readonly modelSelections: ModelSelectionStore
  /** Per-application model usage aggregates (telemetry, fail-open). */
  private readonly modelUsageStore: ModelUsageStore
  private readonly modelLimitsStore: ModelLimitStore
  private readonly modelLimitGate = new ModelLimitGate()
  /** The durable call history (JSONL, best-effort, loaded before `history()` answers). */
  private readonly historyFile: FileHistory
  /** The durable background-task projection (JSONL, control plane only). */
  private readonly taskFile: FileTasks
  /** The unified application store this data page reads and exports. */
  /** The store service's file path (':memory:' when it has no file). */
  private readonly dataPath: string
  /** The single owner of the application database. */
  private readonly appStore: AppStore
  /** The durable application-area settings (conversation directory, screenshot switch). */
  private readonly settingsStore: SettingsFileStore
  private readonly settingsReady: Promise<void>
  private settings: AppSettings = SETTINGS_DEFAULTS
  /** The last settings read failure; screenshot capability fail-closes on it. */
  private settingsProblem: string | undefined
  /**
   * The host's durable delegation records. The application port and the
   * browser's management surface both read this one store; it is also where the
   * execution report tool writes.
   */
  private readonly delegationStore: DelegationStore
  /** The scoped tool bridge, when the row is mounted; registration marks its Session. */
  private appTools: {
    mark(sessionId: string): void
    unmark?(sessionId: string): void
    has?(sessionId: string): boolean
    markDevelopment?(sessionId: string, appId: string): void
    refresh?(sessionId: string, live?: boolean): Promise<void> | void
  } | undefined
  /** The persisted application-conversation Session, when one exists. */
  private readonly conversationSessionIds = new Set<string>()
  /** The one startup read; explicit registration awaits it before writing. */
  private readonly conversationReady: Promise<void>
  private readonly developmentReady: Promise<void>
  /** The durable disabled-application set and its startup read. */
  private readonly activationFile: ActivationFileStore
  private readonly activationReady: Promise<void>
  private readonly modelSelectionsReady: Promise<void>
  private readonly modelUsageReady: Promise<void>
  private readonly modelLimitsReady: Promise<void>
  private readonly disabledApps = new Set<string>()
  /**
   * Set only when the durable activation table exists but cannot be read. The
   * resolver then reports every application, including late registrations, as
   * disabled; the file is never overwritten. A successful explicit activation
   * write repairs the table and clears this.
   */
  private activationFailure: string | undefined
  /** Log the delegation-store failure once per process, not once per step. */
  private delegationProblemReported = false
  /** The delegation whose execution context was already appended, by Session. */
  private readonly delegationContextSent = new Map<string, string>()
  /** Page commands waiting for an owner client answer. */
  /** Page id → owner Session, and the user-shared draft metadata. */
  private readonly pageOwners = new Map<string, string>()
  /** Session → the Peer that last reported its page (the page-command owner). */
  private readonly pagePeers = new Map<string, string>()
  private readonly draftShares = new Map<string, { readonly sessionId: string; readonly pageId: string; readonly draftId: string; readonly fields?: readonly string[] }>()
  private readonly pageCommands = new Map<string, { readonly pageId?: string; readonly peer: string; readonly resolve: (accepted: boolean, error?: string, result?: JsonValue) => void; readonly timer: ReturnType<typeof setTimeout> }>()
  private readonly developmentSessions = new Map<string, Set<string>>()
  /** Per app-root validation cache for directory-derived identity. */
  private readonly identityCache = new Map<string, AppRootCacheEntry>()
  /** Page-instance and snapshot ids, assigned by the host, never by the page. */
  private pageSerial = 0
  private snapshotSerial = 0
  private readonly pageIds = new Map<string, string>()
  /** Applications whose activation this bridge is changing right now. */
  private readonly changingActivation = new Set<string>()
  /**
   * In-flight cancellable calls, keyed by the id their caller named them with
   * (`requestId`): the runtime mints its own call id internally and only hands
   * it over with the outcome, so the caller's id is the only name a call can be
   * cancelled by while it runs. A set, not one controller: two calls may name
   * the same id (a caller bug, but one that must not silently overwrite the
   * first controller and make it uncancellable), and each entry is removed only
   * by its OWN call, so a fast call cannot erase a slow one's handle.
   */
  private readonly inFlight = new Map<string, Set<AbortController>>()
  /** Confirmations asked but not yet answered, in ask order. */
  private readonly confirmations = new Map<string, PendingConfirmationEntry>()
  /** Live watch streams; each gets every event from the moment it opens. */
  private readonly watchers = new Map<WatchQueue, string>()
  /** Open watch streams per Peer: the last one leaving cancels its page questions. */
  private readonly watchPeers = new Map<string, number>()
  /**
   * The import queue: one import (backup, write, reload) at a time across the
   * whole database. Two imports must not take overlapping snapshots or
   * interleave their maintenance holds.
   */
  private importChain: Promise<unknown> = Promise.resolve()
  private serial = 0
  /** Short-lived import/restore preview plans, keyed by plan id. */
  private readonly dataPlans = new DataPlanStore()

  /**
   * Mount the surface: take the runtime, become its confirmation channel, and
   * tie the subscriptions and the teardown to this row's fiber.
   * @param ctx - the owning context (with the runtime injected).
   * @param _config - the validated row config (no tunables).
   */
  constructor(ctx: Context, config: Config = {}) {
    super(ctx, 'applicationBridge', { namespace: 'applications' })
    const runtime = ctx.applications
    if (runtime === undefined) throw new Error('the host bridge requires the application runtime (ctx.applications)')
    this.runtime = runtime
    // Close the start gate BEFORE app rows mount (they follow this row in the
    // bundle patch). The resolver is the second half: a row that mounts after
    // the read still sees the disabled set/read failure, so it never starts.
    runtime.useActivationResolver((appId) => (this.activationFailure !== undefined || this.disabledApps.has(appId) ? 'disabled' : undefined))
    runtime.holdStarts()
    // The durable grant table (D6): without one the runtime's grants live for
    // this process only, so a product path that produced an approval ("allow
    // and remember" below, or the `grant` face) could never survive a restart.
    // The bridge owns it because the grants are the host's authorization
    // record, next to the application store under the harness home.
    runtime.useGrantStore(new GrantFileStore(config.grantsPath ?? dshHomePath('application-harness/grants.json')))
    runtime.usePolicyStore(new PolicyFileStore(config.policiesPath ?? dshHomePath('application-harness/policies.json')))
    this.onboardingStore = new OnboardingFileStore(
      config.onboardingPath ?? dshHomePath('application-harness/onboarding.json'),
      (problem) => { this.ctx.logger.warn(problem) },
    )
    // Load in the background: a corrupt record is reported once and treated as
    // empty; the card's own read awaits the same record.
    void this.onboardingStore.load()
    // Durable call history (SPEC §3.3.2): the runtime's sink is the file-backed
    // queue; `history()` awaits its startup load so a reload never shows an
    // empty list while the file is still being read.
    const appStore = this.ctx.applicationStore
    if (appStore === undefined) throw new Error('the host bridge requires the application store (ctx.applicationStore)')
    this.appStore = appStore
    /* v8 ignore next -- AppStore without a file is the in-memory embedding case */
    this.dataPath = this.appStore.dbPath ?? ':memory:'
    /* v8 ignore next -- deployment supplies settingsPath; the fallback is a bare-row boot */
    this.settingsStore = new SettingsFileStore(config.settingsPath ?? dshHomePath('application-harness/settings.json'))
    this.settingsReady = this.loadSettings()
    this.conversationReady = this.rebuildFromWorkspaces()
    this.developmentReady = this.conversationReady
    this.delegationStore = new DelegationStore({
      path: config.delegationsPath ?? dshHomePath('application-harness/delegations.json'),
      onChange: (changedAppId) => { this.broadcast({ kind: 'changed', appId: changedAppId }) },
      onSessionChange: async (sessionId, live) => {
        try {
          await this.appTools?.refresh?.(sessionId, live)
        } catch (error) {
          // The delegation mutation is already committed; a visibility failure
          // must not turn a delivered send into an error. The report tool will
          // be picked up by the next state-driven refresh or the next Agent.
          this.ctx.logger.warn(`tool visibility for ${sessionId} was not refreshed: ${String(error)}`)
        }
      },
      onProblem: (problem) => { this.ctx.logger.warn(problem) },
    })
    runtime.useDelegationStore(this.delegationStore)
    this.activationFile = new ActivationFileStore(config.activationPath ?? dshHomePath('application-harness/activation.json'))
    this.activationReady = this.loadActivation()
    this.modelSelections = new ModelSelectionStore(config.modelSelectionsPath ?? dshHomePath('application-harness/model-selections.json'))
    this.modelSelectionsReady = this.modelSelections.load().catch((error: unknown) => {
      this.ctx.logger.warn(`model selection table could not be read: ${String(error)}`)
    })
    const modelUsagePath = config.modelUsagePath ?? dshHomePath('application-harness/model-usage.json')
    this.modelUsageStore = new ModelUsageStore(modelUsagePath)
    this.modelUsageReady = this.modelUsageStore.load().catch((error: unknown) => {
      this.ctx.logger.warn(`model usage ${modelUsagePath} could not be read: ${String(error)}`)
    })
    const modelLimitsPath = config.modelLimitsPath ?? dshHomePath('application-harness/model-limits.json')
    this.modelLimitsStore = new ModelLimitStore(modelLimitsPath)
    this.modelLimitsReady = this.modelLimitsStore.load().catch((error: unknown) => {
      this.ctx.logger.warn(`model limits ${modelLimitsPath} could not be read: ${String(error)}`)
    })

    // Applications register in their own order after this row mounts. A
    // directory-derived mark can only be built once the application exists, so
    // rebuild whenever the registry changes.
    ctx.effect(() => this.runtime.onLifecycle(() => {
      void this.rebuildFromWorkspaces()
    }), 'application-harness: directory marks follow the application registry')

    // A listing mark has no meaning once its application leaves the registry.
    // The Session itself stays; only the in-memory mark and scope are dropped.
    ctx.effect(() => this.runtime.onLifecycle((notice) => {
      const sessions = this.developmentSessions.get(notice.appId)
      if (sessions === undefined || this.runtime.list().some(entry => entry.declaration.id === notice.appId)) return
      for (const sessionId of sessions) this.appTools?.unmark?.(sessionId)
      this.developmentSessions.delete(notice.appId)
    }), 'application-harness: development listing marks follow application removal')

    // A development Session starts from the standard preset, so the prompt is
    // where it learns its application, source focus and boundary. The section
    // reads the live binding at assembly time; clearing the binding withdraws
    // it on the next turn.
    ctx.inject(['systemPrompt'], (inner) => {
      const systemPrompt = inner.get('systemPrompt') as {
        section(input: { name: string; order: number; text: (context: { readonly session?: { readonly id: string } }) => string }): () => void
      }
      systemPrompt.section({
        name: 'application-harness/development-session',
        order: -900,
        text: (context) => this.developmentPrompt(context.session?.id),
      })
    })
    ctx.provide('appDrafts', {
      read: async (sessionId: string, input: { readonly pageId: string; readonly draftId: string; readonly fields?: readonly string[] }) => await this.readDraft(sessionId, input),
      update: async (sessionId: string, input: { readonly pageId: string; readonly draftId: string; readonly revision: string; readonly values: JsonValue }) => await this.updateDraft(sessionId, input),
    } as never)
    ctx.provide('appPages', {
      open: async (sessionId: string, input: { readonly view?: string; readonly record?: { readonly kind: string; readonly id: string } }) => await this.openPage(sessionId, input),
      act: async (sessionId: string, input: { readonly pageId: string; readonly snapshotId: string; readonly action: 'navigate' | 'set-filters' | 'select'; readonly input?: unknown }) => await this.actPage(sessionId, input),
      screenshot: async (sessionId: string) => await this.screenshotPage(sessionId),
    } as never)
    // The listing marks only decide what the area shows. This guard is the
    // authorization fence: an application tool is refused once the Session's
    // live working directory leaves the directory its mark came from (for
    // example after entering a Worktree). Returning restores the capability.
    const tools = this.ctx.get('tools') as {
      guard?: (guard: (execution: { readonly name: string; readonly agent?: { readonly session: { readonly id: string } } }) => string | { readonly reason: string; readonly info?: { readonly name: string; readonly code: string } } | undefined) => () => void
    } | undefined
    /* v8 ignore next -- compositions without a tool registry install no guard */
    ctx.effect(() => tools?.guard?.(execution => this.denyOutOfDirectory(execution)) ?? (() => {}), 'application-harness: directory-scoped capability fence')
    ctx.provide('applicationModelSettings', {
      selection: (appId: string) => this.modelSelections.get(appId),
    } as never)
    ctx.provide('applicationModelLimits', {
      get: async (appId: string) => { await this.modelLimitsReady; return this.modelLimitsStore.get(appId) },
      begin: async (appId: string, background: boolean) => {
        await this.modelLimitsReady
        return this.modelLimitGate.begin(appId, background, this.modelLimitsStore.get(appId))
      },
    } as never)
    ctx.provide('applicationModelUsage', {
      record: async (appId: string, record: ModelUsageRecord) => {
        await this.modelUsageReady
        try {
          await this.modelUsageStore.record(appId, record)
        } catch (error) {
          this.ctx.logger.warn(`model usage for ${appId} could not be saved: ${String(error)}`)
        }
      },
    } as never)
    ctx.inject(['appTools'], (scope) => {
      this.appTools = scope.get('appTools') as {
        mark(sessionId: string): void
        unmark?(sessionId: string): void
        has?(sessionId: string): boolean
        markDevelopment?(sessionId: string, appId: string): void
        refresh?(sessionId: string, live?: boolean): Promise<void> | void
      } | undefined
      void this.conversationReady.then(() => {
        for (const sessionId of this.conversationSessionIds) this.appTools?.mark(sessionId)
      })
      /* v8 ignore next 8 -- restored app Sessions are marked by the readiness callback */
      if (this.appTools !== undefined) {
        for (const sessionId of this.conversationSessionIds) this.appTools.mark(sessionId)
        /* v8 ignore start -- restored bindings are marked by the readiness callback below */
        for (const [appId, sessions] of this.developmentSessions) {
          for (const sessionId of sessions) this.appTools.markDevelopment?.(sessionId, appId)
        }
        /* v8 ignore stop */
      }
      // A development binding restored from disk may have loaded before the
      // appTools injection existed; mark every restored Session now.
      void this.developmentReady.then(() => {
        for (const [appId, sessions] of this.developmentSessions) {
          for (const sessionId of sessions) this.appTools?.markDevelopment?.(sessionId, appId)
        }
      })
      return () => { this.appTools = undefined }
    })
    this.historyFile = new FileHistory(
      config.historyPath ?? dshHomePath('application-harness/history.jsonl'),
      /* v8 ignore next -- corrupt-file logging fallback; the parser and data paths are covered separately */
      (problem) => { this.ctx.logger.warn(problem) },
    )
    this.taskFile = new FileTasks(
      config.tasksPath ?? dshHomePath('application-harness/tasks.jsonl'),
      /* v8 ignore next -- corrupt-file logging fallback; the parser and data paths are covered separately */
      (problem) => { this.ctx.logger.warn(problem) },
    )
    runtime.useHistory(this.historyFile)
    runtime.useConfirmation({ ask: (request) => this.ask(request) })
    // The application port the tool bridge reports through: the tool asks by
    // Session, and the store resolves the one live delegation bound to it.
    ctx.provide('appDelegations', {
      active: async (sessionId: string) => await this.delegationStore.activeForSession(sessionId),
      report: async (sessionId: string, input: DelegationReportInput) => {
        const record = await this.delegationStore.report(sessionId, input)
        return { delegationId: record.id, status: record.status }
      },
    } as never)
    // The execution half of a delegation: while one is bound to a Session, the
    // platform adds its trusted context to every step of that Session. The
    // application and the human message cannot produce this source.
    ctx.effect(() => ctx.on('agent/pre-step', async ({ agent }, next) => {
      const decision = await next()
      if (decision.kind === 'reject') return decision
      let record: DelegationInfo | undefined
      try {
        record = await this.delegationStore.activeForSession(agent.session.id)
      } catch (error) {
        // A corrupt delegation table makes the EXECUTION context unavailable;
        // it must not block every conversation's step. The report tool and
        // delegation operations still fail closed through the same store.
        if (!this.delegationProblemReported) {
          this.delegationProblemReported = true
          this.ctx.logger.warn(`the delegation execution context is unavailable; ordinary sessions continue without it: ${String(error)}`)
        }
        return decision
      }
      if (record === undefined) {
        this.delegationContextSent.delete(agent.session.id)
        return decision
      }
      // Append the execution context once per delegation: the step loop would
      // otherwise write an identical user message into the transcript on every
      // step (including pure tool continuations).
      if (this.delegationContextSent.get(agent.session.id) === record.id) return decision
      this.delegationContextSent.set(agent.session.id, record.id)
      return { ...decision, messages: [...decision.messages, delegationContextMessage(record)] }
    }), 'host bridge: delegation execution context')
    ctx.effect(() => runtime.onChange((notice) => { this.broadcast({ kind: 'changed', appId: notice.appId }) }), 'host bridge: application change notices')
    ctx.effect(() => runtime.onLifecycle(({ appId }) => {
      if (this.activationFailure !== undefined && !this.changingActivation.has(appId)) {
        // A late row is mounted after the failed read: keep it disabled too.
        // The in-flight explicit setActivation owns its own lifecycle events.
        this.disabledApps.add(appId)
        /* v8 ignore next 3 -- a registered app can be disabled; this reports an impossible stop refusal */
        void this.runtime.setActivation(appId, 'disabled').catch((error: unknown) => {
          this.ctx.logger.warn(`application ${appId} could not be disabled after the activation failure: ${String(error)}`)
        })
      } else {
        void this.applyActivation(appId)
      }
      this.broadcast({ kind: 'lifecycle', appId, apps: this.rows() })
    }), 'host bridge: application lifecycle')
    ctx.effect(() => runtime.onProgress((notice) => { this.broadcast({ kind: 'progress', notice }) }), 'host bridge: application progress')
    ctx.effect(() => runtime.onTask((notice) => {
      this.taskFile.record(notice.task as TaskSnapshot)
      this.broadcast({ kind: 'task', appId: notice.appId, task: notice.task as TaskSnapshot })
    }), 'host bridge: application tasks')
    ctx.effect(() => () => this.shutdown(), 'host bridge: stop every application and close the watch streams')
  }

  // ---- the application rows -------------------------------------------------

  /**
   * Every application this host runs, in registration order: identity, status
   * (with the start failure when it failed), and each operation's description,
   * declared parameters and openness. A failed application stays visible — it
   * is a state to show, not one to hide.
   * @returns one row per application.
   */
  @Remote
  list(): readonly AppInfo[] {
    return this.rows()
  }

  // ---- the application data ---------------------------------------------------

  /**
   * Resolve one application's unified-store namespace. The store keys rows by
   * the declared namespace, not by the application id (`workspace-review`
   * declares `review`); using the id here would silently read an empty
   * namespace. Non-unified storage is refused at the data-management boundary.
   * @param appId - the registered application.
   * @returns the declared namespace (falling back to the id for old registrations).
   */
  private unifiedNamespace(appId: string): string {
    const declared = this.runtime.list().find(entry => entry.declaration.id === appId)?.declaration.data
    if (declared !== undefined && declared.kind !== 'unified') {
      throw new Error(`application ${appId} declares ${declared.kind} data; only unified namespaces use this operation`)
    }
    return appId
  }

  /** Refuse a data-management call for an id this host does not run. */
  private requireRegisteredApp(appId: string): void {
    if (!this.runtime.list().some(entry => entry.declaration.id === appId)) {
      throw new Error(`application ${appId} is not registered; an orphan namespace is not a data target`)
    }
  }

  /**
   * The unified store's facts for ONE application. Reading a database that does
   * not exist never creates it: an absent file is an empty application, not a
   * reason to write.
   * @param appId - the application whose namespace is reported.
   * @returns path, size, schema version and collection counts.
   */
  @Remote
  dataInfo(appId: string): AppDataInfo {
    this.requireRegisteredApp(appId)
    const declared = this.runtime.list().find(entry => entry.declaration.id === appId)?.declaration.data
    if (declared?.kind === 'none') {
      return {
        appId,
        path: '',
        byteSize: 0,
        schemaVersion: 0,
        documentCount: 0,
        collections: {},
        backups: [],
        backupCount: 0,
      }
    }
    if (declared?.kind === 'own-sqlite' && declared.path !== undefined) {
      const path = join(dirname(this.dataPath), declared.path)
      return fileDataInfo(appId, path, declared.schemaVersion)
    }
    if (declared !== undefined && declared.kind !== 'unified') {
      /* v8 ignore next -- a declarable files declaration always carries a path */
      const path = declared.path === undefined ? this.dataPath : join(dirname(this.dataPath), declared.path)
      return fileDataInfo(appId, path, declared.schemaVersion)
    }
    const namespace = this.unifiedNamespace(appId)
    const { backups, backupCount } = this.dataBackups()
    const stats = this.appStore.dataStats(namespace)
    const byteSize = this.appStore.byteSize()
    let walByteSize: number | undefined
    if (this.dataPath !== ':memory:') {
      /* v8 ignore next 2 -- the WAL file is OS/SQLite state; a closed test database has no WAL */
      try { walByteSize = statSync(`${this.dataPath}-wal`).size } catch { walByteSize = undefined }
    }
    /* v8 ignore next -- an on-disk database has a size; the absent case is the in-memory fixture */
    const totalByteSize = byteSize === undefined ? undefined : byteSize + (walByteSize ?? 0)
    return {
      appId,
      path: this.dataPath === ':memory:' ? '' : this.dataPath,
      ...(byteSize === undefined ? {} : { byteSize }),
      /* v8 ignore next 2 -- a live SQLite database always has a WAL; the absent branch is the in-memory case */
      ...(walByteSize === undefined ? {} : { walByteSize }),
      /* v8 ignore next -- totalByteSize follows the same on-disk/in-memory split */
      ...(totalByteSize === undefined ? {} : { totalByteSize }),
      schemaVersion: Math.max(declared?.schemaVersion ?? 0, stats.schemaVersion),
      documentCount: stats.documentCount,
      collections: stats.collections,
      backups,
      backupCount,
    }
  }

  /** Rebuild the unified database file and answer its new size (maintenance). */
  @Remote
  dataCompact(): { byteSize?: number } {
    this.appStore.compact()
    const byteSize = this.appStore.byteSize()
    return byteSize === undefined ? {} : { byteSize }
  }

  /**
   * The pre-import snapshots beside the unified database, newest first. A
   * snapshot is the WHOLE application-data database (the import path filters
   * one namespace, but the backup is consistent for every app), so the page
   * labels it accordingly and restores only one app at a time.
   * @returns the five newest snapshots and the total count.
   */
  private dataBackups(): { backups: AppDataBackup[]; backupCount: number } {
    const snapshots = this.backupSnapshots()
    return { backups: snapshots.slice(0, 5), backupCount: snapshots.length }
  }

  /** Every pre-import snapshot beside the database, newest first. */
  private backupSnapshots(): AppDataBackup[] {
    if (this.dataPath === ':memory:') return []
    const directory = dirname(this.dataPath)
    /* v8 ignore next -- the app-store parent exists; an externally deleted directory is defensive */
    if (!existsSync(directory)) return []
    const prefix = `${basename(this.dataPath)}.before-import-`
    return readdirSync(directory).filter(name => name.startsWith(prefix)).flatMap((name) => {
      const path = join(directory, name)
      try {
        const stat = statSync(path)
        if (!stat.isFile()) return []
        return [{ path, byteSize: stat.size, modifiedAt: stat.mtimeMs }]
      } catch {
        return []
      }
    }).sort((a, b) => b.modifiedAt - a.modifiedAt)
  }

  /**
   * Delete the oldest pre-import snapshots beyond the newest `keep`. This is the
   * explicit maintenance action behind the data page's second-confirm button;
   * one unreadable/deletable file is reported and skipped, never silently
   * counted as removed.
   * @param keep - how many newest whole-database snapshots to keep.
   * @returns how many files were actually removed.
   */
  /** Keep a small automatic rollback window after a successful import/restore. */
  private async pruneBackupsAfterCommit(): Promise<void> {
    try {
      await this.dataPruneBackups(5)
    } catch (error) {
      /* v8 ignore next -- a failed housekeeping unlink is logged; it must not fail the committed import */
      this.ctx.logger.warn(`application-data backup cleanup failed: ${String((error as Error)?.message ?? error)}`)
    }
  }

  @Remote
  async dataPruneBackups(keep: number): Promise<AppDataPruneResult> {
    if (!Number.isInteger(keep) || keep < 1) throw new Error('the backup retention count must be a positive integer')
    let removed = 0
    for (const snapshot of this.backupSnapshots().slice(keep)) {
      try {
        unlinkSync(snapshot.path)
        removed += 1
      } catch (error) {
        /* v8 ignore next -- fs removals throw Errors; the stringified fallback is defensive */
        this.ctx.logger.warn(`application-data backup could not be removed ${snapshot.path}: ${String((error as Error)?.message ?? error)}`)
      }
    }
    return { removed }
  }

  /**
   * Export ONE application's namespace as a JSON dump. A missing namespace is
   * an empty export, not a path to another application's rows.
   * @param appId - the application to export.
   * @returns the suggested file name and the JSON text.
   */
  @Remote
  dataExport(appId: string): AppDataExport {
    this.requireRegisteredApp(appId)
    const namespace = this.unifiedNamespace(appId)
    const dump = this.appStore.exportAll()
    const app = dump.apps[namespace]
    const filtered: DataStoreExport = { version: 1, exportedAt: dump.exportedAt, apps: app === undefined ? {} : { [namespace]: app } }
    // Compact form: this is a transfer document, and indentation would push a
    // 50 MiB inbox past the import bound the same page enforces.
    const json = `${JSON.stringify(filtered)}\n`
    if (Buffer.byteLength(json, 'utf8') > MAX_EXPORT_BYTES) {
      throw new Error(`the export exceeds ${String(MAX_EXPORT_BYTES)} bytes; use the SQLite backup path instead`)
    }
    return { fileName: `application-harness-${appId}.json`, json }
  }

  /**
   * Validate one application JSON import in memory. The dump is filtered to
   * `appId`, so a full-store export can never restore another application's
   * rows through this page.
   * @param appId - the application whose namespace the import would touch.
   * @param json - the exported JSON text.
   * @returns the row counts a real import would write.
   */
  @Remote
  dataImportPreview(appId: string, json: string): AppDataImportPreview {
    this.requireRegisteredApp(appId)
    const namespace = this.unifiedNamespace(appId)
    const filtered = this.filterImport(appId, namespace, json)
    const memory = new SqliteDataStore({ dbPath: ':memory:' })
    try {
      const summary = memory.importAll(filtered, { mode: 'merge' })
      const current = this.currentAppData(namespace)
      const preview: Omit<AppDataImportPreview, 'planId' | 'expiresAt'> = {
        appId,
        apps: summary.apps,
        documents: summary.documents,
        collections: summary.collections,
        ...this.importDelta(current, filtered.apps[namespace]!),
      }
      return this.dataPlans.attach('import', appId, { json }, this.planFingerprint(current, json), preview)
    } finally {
      memory.close()
    }
  }

  /**
   * Preview restoring ONE application from a whole-database backup. The backup
   * is copied aside and read through the store, so the snapshot itself is never
   * written; the live database is read for the diff only. Nothing is changed.
   * @param appId - the application to restore.
   * @param backupPath - a `.before-import-*` sibling of the live database.
   * @returns the exact-replace diff, bounded conflicts and a one-shot fingerprint.
   */
  @Remote
  dataRestorePreview(appId: string, backupPath: string): AppDataRestorePreview {
    this.requireRegisteredApp(appId)
    const namespace = this.unifiedNamespace(appId)
    const plan = this.restorePlan(appId, namespace, backupPath)
    return this.dataPlans.attach('restore', appId, { backupPath: plan.preview.backupPath }, plan.preview.previewFingerprint, plan.preview)
  }

  /**
   * Restore ONE application from a backup by exact namespace replacement. The
   * rest of the database is untouched; a pre-restore whole-database backup is
   * written first; a running application is held and reloaded like an import.
   * @param appId - the application to restore.
   * @param backupPath - a `.before-import-*` sibling of the live database.
   * @param previewFingerprint - the fingerprint returned by the preview; a
   *   changed current/backup pair is refused rather than silently overwriting.
   *   It is compared again after the application's in-flight work has drained,
   *   which is the write window a pre-drain check cannot see (DATA-001).
   * @returns the counts, pre-restore backup and reload outcome.
   */
  @Remote
  async dataRestore(appId: string, planId: string, requestId: string): Promise<AppDataRestoreResult> {
    return await this.serializedImport(async () => {
      const taken = this.dataPlans.take(planId, 'restore', appId, requestId)
      if (taken.replay !== undefined) return taken.replay as AppDataRestoreResult
      const backupPath = taken.plan.payload.backupPath!
      const previewFingerprint = taken.plan.baseRevision
      const registration = this.runtime.list().find(entry => entry.declaration.id === appId)
      /* v8 ignore next 2 -- a plan can only be previewed for a registered app; unregistering between preview and commit is a defensive race */
      if (registration === undefined) throw new Error(`application ${appId} is not registered; an orphan namespace is not a restore target`)
      const status = registration.status()
      if (status === 'starting' || status === 'stopping' || status === 'stop-incomplete') {
        throw new Error(`application ${appId} is ${status}; wait until it is available or stopped before restoring`)
      }
      const namespace = this.unifiedNamespace(appId)
      const plan = this.restorePlan(appId, namespace, backupPath)
      if (previewFingerprint !== plan.preview.previewFingerprint) {
        throw new Error(`application ${appId} changed since the restore preview; preview again`)
      }
      const lease = status === 'available' ? await this.runtime.beginMaintenance(appId) : undefined
      let result: Omit<AppDataRestoreResult, 'reload' | 'reloadError'>
      try {
        // Compare the baseline AGAIN inside the hold: the check above ran before
        // the drain, and a call that was already in flight can commit while
        // beginMaintenance waits for it. Replacing the namespace then would
        // overwrite more than the preview showed the user.
        const currentFingerprint = this.restoreFingerprint(plan.preview.backupPath, this.currentAppData(namespace), plan.backup)
        if (currentFingerprint !== plan.preview.previewFingerprint) {
          throw new Error(`application ${appId} changed since the restore preview; preview again`)
        }
        const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')
        const backup = this.appStore.backupTo(`${this.dataPath}.before-import-${stamp}`)
        const counts = this.appStore.replaceNamespace(namespace, plan.backup)
        result = {
          appId,
          restoredFrom: plan.preview.backupPath,
          backupPath: backup,
          documents: counts.documents,
          collections: counts.collections,
        }
      } catch (error) {
        if (lease !== undefined) await lease.release()
        throw error
      }
      let reload: AppDataRestoreResult['reload'] = lease === undefined ? 'skipped' : 'ok'
      let reloadError: string | undefined
      if (lease !== undefined) {
        try {
          await this.runtime.reload(appId)
          await lease.release()
        } catch (error) {
          reload = 'failed'
          reloadError = String((error as Error)?.message ?? error)
        }
      }
      const committed = { ...result, reload, ...(reloadError === undefined ? {} : { reloadError }) }
      this.broadcast({ kind: 'changed', appId })
      this.dataPlans.complete(taken.plan, requestId, committed)
      await this.pruneBackupsAfterCommit()
      return committed
    })
  }

  /** Drop a preview plan explicitly (the data page's cancel path). */
  @Remote
  discardDataPlan(planId: string): boolean {
    return this.dataPlans.discard(planId)
  }

  /** The import plan's base: current namespace plus the submitted JSON. */
  private planFingerprint(current: DataStoreExport['apps'][string] | undefined, json: string): string {
    return createHash('sha256').update(JSON.stringify({ current: current ?? null, json })).digest('hex')
  }

  /** Refuse a commit whose base changed after the preview. */
  private assertImportPlan(plan: DataPlanEntry): void {
    const base = this.planFingerprint(this.currentAppData(this.unifiedNamespace(plan.appId)), plan.payload.json!)
    if (base !== plan.baseRevision) throw new Error('the application data changed since the import preview; preview again')
  }

  /** Read a backup into an app namespace and build the exact-replace preview. */
  private restorePlan(appId: string, namespace: string, backupPath: string): { preview: Omit<AppDataRestorePreview, 'planId' | 'expiresAt'>; backup: DataStoreExport['apps'][string] } {
    const validated = this.validatedBackupPath(backupPath)
    const backupStat = statSync(validated)
    const backup = this.readBackupApp(validated, namespace, appId)
    const current = this.currentAppData(namespace)
    const preview = this.restorePreview(appId, validated, backupStat, current, backup)
    return { preview, backup }
  }

  /** Validate that a path is one of this database's whole-DB snapshots. */
  private validatedBackupPath(path: string): string {
    if (this.dataPath === ':memory:') throw new Error('an in-memory database has no backup to restore')
    if (typeof path !== 'string' || path === '') throw new Error('the restore backup path is required')
    if (lstatSync(path).isSymbolicLink()) throw new Error('a symlink is not a restore backup')
    const directory = realpathSync(dirname(this.dataPath))
    const candidate = realpathSync(path)
    if (dirname(candidate) !== directory) throw new Error('the restore backup must be beside the application database')
    if (existsSync(this.dataPath) && realpathSync(this.dataPath) === candidate) throw new Error('the live database is not a restore backup')
    if (!basename(candidate).startsWith(`${basename(this.dataPath)}.before-import-`)) {
      throw new Error('the restore source is not a pre-import backup of this database')
    }
    if (!statSync(candidate).isFile()) throw new Error('the restore backup is not a regular file')
    return candidate
  }

  /** Read one app's namespace out of a read-only attached backup. */
  private readBackupApp(path: string, namespace: string, appId: string = namespace): DataStoreExport['apps'][string] {
    const app = this.appStore.readNamespaceFromFile(path, namespace)
    if (app === undefined) throw new Error(`the backup has no data for ${appId}`)
    return app
  }

  /** One-shot fingerprint over the live namespace, backup namespace and path. */
  private restoreFingerprint(path: string, current: DataStoreExport['apps'][string] | undefined, backup: DataStoreExport['apps'][string]): string {
    return createHash('sha256').update(JSON.stringify({ path, current: current ?? null, backup })).digest('hex')
  }

  /** The exact-replace diff used by the preview and by the restore's fingerprint guard. */
  private restorePreview(
    appId: string,
    backupPath: string,
    backupStat: { size: number; mtimeMs: number },
    current: DataStoreExport['apps'][string] | undefined,
    backup: DataStoreExport['apps'][string],
  ): Omit<AppDataRestorePreview, 'planId' | 'expiresAt'> {
    const documents = { backupOnly: 0, currentOnly: 0, modified: 0, unchanged: 0 }
    const collections = { backupOnly: 0, currentOnly: 0, modified: 0, unchanged: 0 }
    const conflicts: AppDataRestoreConflict[] = []
    const currentDocuments = current?.documents ?? {}
    const backupDocuments = backup.documents
    for (const name of new Set([...Object.keys(currentDocuments), ...Object.keys(backupDocuments)])) {
      const before = currentDocuments[name]
      const after = backupDocuments[name]
      if (before === undefined) documents.backupOnly += 1
      else if (after === undefined) {
        documents.currentOnly += 1
        conflicts.push({ kind: 'document', name, currentUpdatedAt: before.updatedAt })
      } else if (JSON.stringify(before.value) !== JSON.stringify(after.value)) {
        documents.modified += 1
        conflicts.push({ kind: 'document', name, currentUpdatedAt: before.updatedAt, backupUpdatedAt: after.updatedAt })
      } else documents.unchanged += 1
    }
    const currentCollections = current?.collections ?? {}
    for (const collection of new Set([...Object.keys(currentCollections), ...Object.keys(backup.collections)])) {
      const before = new Map((currentCollections[collection] ?? []).map(row => [row.key, row]))
      const after = new Map((backup.collections[collection] ?? []).map(row => [row.key, row]))
      for (const key of new Set([...before.keys(), ...after.keys()])) {
        const currentRow = before.get(key)
        const backupRow = after.get(key)
        if (currentRow === undefined) collections.backupOnly += 1
        else if (backupRow === undefined) {
          collections.currentOnly += 1
          conflicts.push({ kind: 'collection', name: collection, key, currentUpdatedAt: currentRow.updatedAt })
        } else if (JSON.stringify(currentRow.value) !== JSON.stringify(backupRow.value)) {
          collections.modified += 1
          conflicts.push({ kind: 'collection', name: collection, key, currentUpdatedAt: currentRow.updatedAt, backupUpdatedAt: backupRow.updatedAt })
        } else collections.unchanged += 1
      }
    }
    const currentMeta = current?.meta ?? {}
    /* v8 ignore next -- SqliteDataStore.exportAll always carries a meta map */
    const backupMeta = backup.meta ?? {}
    const metaChanged = [...new Set([...Object.keys(currentMeta), ...Object.keys(backupMeta)])]
      .filter(key => currentMeta[key] !== backupMeta[key])
      .sort()
    const conflictCount = documents.currentOnly + documents.modified + collections.currentOnly + collections.modified
    return {
      appId,
      backupPath,
      backupModifiedAt: backupStat.mtimeMs,
      backupByteSize: backupStat.size,
      documents,
      collections,
      conflicts: conflicts.slice(0, 50),
      conflictCount,
      truncated: conflicts.length > 50,
      metaChanged,
      previewFingerprint: this.restoreFingerprint(backupPath, current, backup),
    }
  }

  /** The current namespace values for one app, without creating a database. */
  private currentAppData(namespace: string): DataStoreExport['apps'][string] | undefined {
    return this.appStore.exportAll().apps[namespace]
  }

  /**
   * What a merge would create/overwrite. The host imports with `mode: 'merge'`,
   * which never deletes a row the file does not name; the removed counts are
   * therefore always zero and the UI says so explicitly.
   */
  private importDelta(
    current: DataStoreExport['apps'][string] | undefined,
    incoming: DataStoreExport['apps'][string],
  ): Pick<AppDataImportPreview, 'newDocuments' | 'overwrittenDocuments' | 'removedDocuments' | 'newCollectionItems' | 'overwrittenCollectionItems' | 'removedCollectionItems'> {
    const currentDocuments = current?.documents ?? {}
    let newDocuments = 0
    let overwrittenDocuments = 0
    for (const scope of Object.keys(incoming.documents)) {
      if (scope in currentDocuments) overwrittenDocuments += 1
      else newDocuments += 1
    }
    let newCollectionItems = 0
    let overwrittenCollectionItems = 0
    for (const [name, rows] of Object.entries(incoming.collections)) {
      const existing = new Set((current?.collections[name] ?? []).map(row => row.key))
      for (const row of rows) {
        if (existing.has(row.key)) overwrittenCollectionItems += 1
        else newCollectionItems += 1
      }
    }
    return {
      newDocuments,
      overwrittenDocuments,
      removedDocuments: 0,
      newCollectionItems,
      overwrittenCollectionItems,
      removedCollectionItems: 0,
    }
  }

  /**
   * Import one application's JSON after taking a consistent pre-import backup.
   * The merge keeps rows the dump does not name; it never deletes another
   * application's namespace. A running application is held out of service for
   * the import (new calls are refused, work already running is drained), then
   * asked to reload; a reload that fails keeps the hold until
   * {@link dataReload} retries it. A stopped/failed application imports
   * offline and reads the document on its next start.
   * @param appId - the application to restore.
   * @param json - the exported JSON text.
   * @param planId - the one-shot preview plan; its base is compared after the
   *   drain, so a write that lands while the held work settles refuses the
   *   import instead of being overwritten (DATA-001).
   * @param requestId - the caller's idempotency key for a plan commit.
   * @returns the counts, the backup path and the reload outcome.
   */
  @Remote
  async dataImport(appId: string, planId: string, requestId: string): Promise<AppDataImportResult> {
    return await this.serializedImport(async () => {
      const taken = this.dataPlans.take(planId, 'import', appId, requestId)
      if (taken.replay !== undefined) return taken.replay as AppDataImportResult
      const json = taken.plan.payload.json!
      const registration = this.runtime.list().find(entry => entry.declaration.id === appId)
      /* v8 ignore next 2 -- a plan can only be previewed for a registered app; unregistering between preview and commit is a defensive race */
      if (registration === undefined) throw new Error(`application ${appId} is not registered; an orphan namespace is not an import target`)
      const status = registration.status()
      if (status === 'starting' || status === 'stopping' || status === 'stop-incomplete') {
        throw new Error(`application ${appId} is ${status}; wait until it is available or stopped before importing`)
      }
      const namespace = this.unifiedNamespace(appId)
      const filtered = this.filterImport(appId, namespace, json)
      // Only a running application has a cache to hold still. A stopped or
      // failed one imports offline and reads the document on its next start.
      const lease = status === 'available' ? await this.runtime.beginMaintenance(appId) : undefined
      const base = await (async (): Promise<Omit<AppDataImportResult, 'reload' | 'reloadError'>> => {
        try {
          // The plan's baseline is compared AFTER the drain: a call that was
          // already in flight when the preview was taken can commit while
          // beginMaintenance waits for it, and the merge must not silently
          // overwrite a write the preview never showed.
          this.assertImportPlan(taken.plan)
          const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')
          const backupPath = this.appStore.backupTo(`${this.dataPath}.before-import-${stamp}`)
          const delta = this.importDelta(this.appStore.exportAll().apps[namespace], filtered.apps[namespace]!)
          const summary = this.appStore.importAll(filtered, { mode: 'merge' })
          return { appId, apps: summary.apps, documents: summary.documents, collections: summary.collections, ...delta, backupPath }
        } catch (error) {
          /* v8 ignore next -- an offline import has no maintenance lease */
          if (lease !== undefined) await lease.release()
          throw error
        }
      })()
      let reload: AppDataImportResult['reload'] = lease === undefined ? 'skipped' : 'ok'
      let reloadError: string | undefined
      if (lease !== undefined) {
        try {
          await this.runtime.reload(appId)
          await lease.release()
        } catch (error) {
          reload = 'failed'
          reloadError = String((error as Error)?.message ?? error)
          this.ctx.logger.warn(`application-data import could not reload ${appId}: ${reloadError}`)
          // The hold stays: the application must not serve its stale cache.
        }
      }
      this.broadcast({ kind: 'changed', appId })
      const committed = { ...base, reload, ...(reloadError === undefined ? {} : { reloadError }) }
      this.dataPlans.complete(taken.plan, requestId, committed)
      await this.pruneBackupsAfterCommit()
      return committed
    })
  }

  /**
   * Retry the reload an import could not complete. The import is already
   * committed and the application is held out of service; this runs the reload
   * hook again and releases the hold only after it succeeds.
   * @param appId - the application whose import is waiting for a reload.
   * @returns when the reload settled and the application is callable again.
   */
  @Remote
  async dataReload(appId: string): Promise<void> {
    const registration = this.runtime.list().find(entry => entry.declaration.id === appId)
    if (registration === undefined) throw new Error(`application ${appId} is not registered`)
    if (!this.runtime.maintenance(appId)) throw new Error(`application ${appId} is not waiting for a reload`)
    await this.runtime.reload(appId)
    await this.runtime.endMaintenance(appId)
    this.broadcast({ kind: 'changed', appId })
  }

  /** Run one import behind the previous one; a failed predecessor never blocks the next. */
  private async serializedImport<T>(work: () => Promise<T>): Promise<T> {
    // The tail never rejects (both handlers are attached below), so the next
    // import always starts from a settled predecessor.
    const run = this.importChain.then(work)
    this.importChain = run.then(() => undefined, () => undefined)
    return await run
  }

  /** Parse an export and keep only the requested application's namespace. */
  private filterImport(appId: string, namespace: string, json: string): DataStoreExport {
    if (Buffer.byteLength(json, 'utf8') > MAX_IMPORT_BYTES) throw new Error(`the import exceeds ${String(MAX_IMPORT_BYTES)} bytes`)
    let parsed: unknown
    try {
      parsed = JSON.parse(json)
    } catch {
      throw new Error('the import is not valid JSON')
    }
    const record = parsed as { version?: unknown; apps?: Record<string, unknown>; exportedAt?: unknown }
    if (record === null || typeof record !== 'object' || record.version !== 1 || typeof record.apps !== 'object' || record.apps === null) {
      throw new Error('the import is not a version-1 application export')
    }
    assertBoundedJson(parsed)
    const app = record.apps[namespace]
    if (app === undefined) throw new Error(`the import has no data for ${appId} (namespace ${namespace})`)
    return {
      version: 1,
      exportedAt: typeof record.exportedAt === 'number' ? record.exportedAt : Date.now(),
      apps: { [namespace]: app as DataStoreExport['apps'][string] },
    }
  }

  // ---- the call path --------------------------------------------------------

  /**
   * Call one operation as the human. `args` is validated by the runtime against
   * the operation's own declaration; the outcome says whether the operation
   * never ran (rejected), ran and failed (its effects may stand), completed, or
   * was cancelled. The human is not subject to per-operation openness — but the
   * operation, its parameters and the application's availability still are.
   * @param appId - the application to call.
   * @param op - the operation name.
   * @param args - the JSON arguments.
   * @param requestId - the caller's correlation/cancellation id. It is NOT
   *   folded into the arguments: an operation that declares `requestId` reads
   *   it from `args` (the caller writes it there explicitly, so a retry reuses
   *   the same value), while this parameter only names the call for progress
   *   and `cancel` while it runs.
   * @param signal - aborts this call (the carrier's own cancellation).
   * @returns the outcome.
   */
  @Remote
  async call(appId: string, op: string, args: JsonValue, requestId?: string, pageId?: string, signal?: AbortSignal): Promise<CallOutcome> {
    const controller = new AbortController()
    if (requestId !== undefined) {
      const controllers = this.inFlight.get(requestId) ?? new Set<AbortController>()
      controllers.add(controller)
      this.inFlight.set(requestId, controllers)
    }
    try {
      // The runtime carries the caller's id on every record (progress notices
      // included), so a page can recognise — and take over — the progress rows
      // of ITS OWN call while the raw progress stays in the shell. The
      // arguments are passed through untouched: request-id semantics belong to
      // the operation's own declaration, not to a transport rewrite.
      return await this.runtime.call({ kind: 'human' }, appId, op, args, combinedSignal(signal, controller.signal), requestId, [], this.pageInteraction(pageId))
    } finally {
      if (requestId !== undefined) {
        const controllers = this.inFlight.get(requestId)
        controllers?.delete(controller)
        if (controllers?.size === 0) this.inFlight.delete(requestId)
      }
    }
  }

  /**
   * Cancel one in-flight call started through {@link call} under the given id.
   * Cancellation is a REQUEST: an operation that ignores its signal runs to its
   * own end, and effects already produced are never undone.
   * @param callId - the `requestId` the call was started with.
   * @returns whether a call was in flight under that id (a call started without
   *   an id, or one that already settled, cannot be cancelled here — the
   *   carrier's own signal still cancels it).
   */
  @Remote
  cancel(callId: string): boolean {
    const controllers = this.inFlight.get(callId)
    if (controllers === undefined) return false
    for (const controller of controllers) {
      controller.abort(new DOMException(`application call ${callId} was cancelled from the browser`, 'AbortError'))
    }
    return true
  }

  /**
   * The most recent calls this host recorded, newest first — who called what,
   * when, and how it ended (never arguments or results). Basic history is
   * best-effort and independent of execution: an empty answer means "nothing
   * recorded is readable", not "nothing happened".
   * @param limit - how many records at most (absent = the runtime's default).
   * @param target - an application whose calls to answer; the runtime applies
   *   the filter to its window BEFORE the limit, so "this application's recent
   *   calls" is answered from the whole window rather than from a global slice
   *   other applications may have crowded out.
   * @returns the recorded calls, newest first.
   */
  @Remote
  async history(limit?: number, target?: string): Promise<readonly HistoryRecord[]> {
    return await this.historyFile.history(limit, target)
  }

  /**
   * The task projections this host knows: live runtime tasks merged with the
   * durable store (including tasks marked `interrupted` at startup), newest
   * first. The application's own record remains the business truth.
   * @param target - optional application filter.
   * @returns task snapshots.
   */
  @Remote
  async tasks(target?: string): Promise<readonly TaskSnapshot[]> {
    const stored = await this.taskFile.list()
    const live = this.runtime.tasks(target)
    const byId = new Map<string, TaskSnapshot>()
    for (const task of stored) byId.set(task.taskId, task)
    for (const task of live) byId.set(task.taskId, task as TaskSnapshot)
    return [...byId.values()]
      .filter(task => target === undefined || task.appId === target)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }

  /**
   * Ask one task to cancel. A task that only exists in the durable store is
   * already settled/interrupted and cannot be cancelled across a restart.
   * @param appId - the task's owner.
   * @param taskId - the task to cancel.
   * @returns accepted, already settled, or unknown.
   */
  @Remote
  async cancelTask(appId: string, taskId: string): Promise<TaskCancelResult> {
    const live = this.runtime.cancelTask(appId, taskId)
    if (live !== 'not-found') return live
    const stored = await this.taskFile.task(appId, taskId)
    return stored === undefined ? 'not-found' : 'settled'
  }

  /**
   * Stop one application: it stops accepting calls, its in-flight and
   * background work is cancelled, its own stop hook runs, and the answer is the
   * final status — `stop-incomplete` when work outlived the stop budget (that
   * work is still tracked, and the application is not restarted).
   * @param appId - the application to stop.
   * @returns the final status.
   * @throws when no application is registered under that id (the runtime's own refusal).
   */
  @Remote
  async stopApp(appId: string): Promise<AppStatus> {
    return await this.runtime.stop(appId)
  }

  // ---- delegations ----------------------------------------------------------

  /**
   * Every delegation the host holds, newest first — the management surface's
   * list (optionally for one application). The record carries the bound
   * Session so the platform's own open action can show the execution; it never
   * carries the Session's transcript.
   * @param appId - optional owning-application filter.
   * @returns the delegation records.
   */
  @Remote
  async delegations(appId?: string): Promise<readonly DelegationInfo[]> {
    return await this.delegationStore.all(appId)
  }

  /**
   * Read one delegation by id (the management card and the send dialog).
   * @param id - the delegation.
   * @param appId - optional owning application; a mismatch is answered as missing.
   * @returns the record.
   * @throws when no delegation has that id (or belongs to another application).
   */
  @Remote
  async delegation(id: string, appId?: string): Promise<DelegationInfo> {
    return await this.ownedDelegation(id, appId)
  }

  /**
   * Read one delegation only when it belongs to `appId`, when one is named.
   * A mismatch uses the same "no delegation" answer so an id cannot probe
   * another application's records.
   * @param id - the delegation.
   * @param appId - the expected owning application, when the caller has one.
   * @returns the record.
   * @throws when the delegation is missing or belongs to another application.
   */
  private async ownedDelegation(id: string, appId?: string): Promise<DelegationInfo> {
    const record = await this.delegationStore.get(id)
    if (record === undefined || (appId !== undefined && record.appId !== appId)) throw new Error(`no delegation ${id}`)
    return record
  }

  /**
   * Send one PENDING delegation to an application-area Session — the human's
   * send action, and the only way a delegation ever starts. The target must be
   * an application-area conversation (never an ordinary or development
   * Session), must be running, and must not already execute another live
   * delegation. The application instructions and the user's supplement go to
   * the Session as one ordinary user message; the platform adds its own
   * trusted execution context at the Session's next step. The supplement is
   * delivered to the Session only — it is never written into the application
   * record or reported back to the application.
   * @param id - the pending delegation.
   * @param sessionId - the target application-area Session.
   * @param supplement - optional user context; read-only instructions cannot be edited.
   * @param appId - optional owning application; a mismatch is answered as missing.
   * @returns the bound delegation.
   * @throws when the delegation is not pending, the target is not a running
   *   application-area Session, the Session already runs a delegation, or the
   *   application is not available.
   */
  @Remote
  async sendDelegation(id: string, sessionId: string, supplement?: string, appId?: string): Promise<DelegationInfo> {
    if (typeof id !== 'string' || id === '') throw new Error('sendDelegation needs a delegation id')
    if (typeof sessionId !== 'string' || sessionId === '') throw new Error('sendDelegation needs the target application-area session')
    const text = typeof supplement === 'string' ? supplement.trim() : ''
    if (supplement !== undefined && typeof supplement !== 'string') throw new Error('the delegation supplement must be text')
    if (text.length > MAX_DELEGATION_SUPPLEMENT) throw new Error(`the delegation supplement must be at most ${String(MAX_DELEGATION_SUPPLEMENT)} characters`)
    const record = await this.ownedDelegation(id, appId)
    if (record.status !== 'pending') throw new Error(`delegation ${id} is ${record.status}; only a pending delegation can be sent`)
    const registration = this.runtime.list().find(entry => entry.declaration.id === record.appId)
    if (registration === undefined) throw new Error(`application ${record.appId} is not registered; the delegation cannot be sent`)
    if (registration.status() !== 'available') {
      throw new Error(`application ${record.appId} is ${registration.status()}; enable it before sending the delegation`)
    }
    await this.conversationReady
    if (!this.conversationSessionIds.has(sessionId)) {
      throw new Error('the target session is not an application-area conversation; choose one from the application area')
    }
    const agent = (this.ctx.get('agents') as { get?: (session: unknown) => Agent | undefined } | undefined)?.get?.(SessionId(sessionId))
    if (agent === undefined) throw new Error('the target session is not running; open it in the application area and try again')
    if (await this.delegationStore.sessionBusy(sessionId)) {
      throw new Error('the target session is already executing another delegation; choose another session or wait for it to end')
    }
    const bound = await this.delegationStore.bind(id, sessionId)
    this.delegationContextSent.delete(sessionId)
    const content: ContentBlock[] = [
      { type: 'text', text: `## 应用委托：${bound.title}\n\n${bound.instructions}` },
    ]
    if (text !== '') content.push({ type: 'text', text: `## 用户补充\n\n${text}` })
    try {
      agent.followup(createUserMessage({ content, source: { kind: 'user' } }))
    } catch (error) {
      // The human's send was accepted but the Session refused delivery: record
      // the truthful terminal state instead of showing an active delegation
      // nobody is executing.
      await this.delegationStore.unavailable(id)
      throw new Error(`the delegation could not be delivered to the session: ${String((error as Error)?.message ?? error)}`)
    }
    return bound
  }

  /**
   * Cancel one delegation by id on the human's request. Pending and live
   * delegations end as `cancelled`; an already-ended record is returned
   * unchanged (the final state is what the caller observes). This ends the
   * platform record honestly — it does not rewrite the Session's transcript or
   * pretend to roll back effects the Session already produced.
   * @param id - the delegation to end.
   * @returns the ended (or already ended) record.
   */
  /**
   * Read the applications the Session's current turn may use. The browser
   * shows this list so the human can see and revoke the temporary scope.
   * @param sessionId - the ordinary conversation Session.
   * @returns the application ids in first-reference order.
   */
  @Remote
  async appScope(sessionId: string): Promise<{ readonly apps: readonly string[] }> {
    const service = this.ctx.get('appReadScope') as { list?: (id: string) => readonly string[] } | undefined
    /* v8 ignore next -- a composition without the context plugin has no scope service */
    return { apps: service?.list?.(sessionId) ?? [] }
  }

  /**
   * Revoke the Session's current turn scope on the human's request. Later
   * reads and calls are refused; confirmations already presented to the human
   * stay for the human to decide (the scope decision does not retract them).
   * @param sessionId - the ordinary conversation Session.
   * @returns whether a scope service was mounted.
   */
  @Remote
  async cancelAppScope(sessionId: string): Promise<boolean> {
    /* v8 ignore start -- a composition without the context plugin has no scope service */
    const service = this.ctx.get('appReadScope') as { revoke?: (id: string) => void } | undefined
    if (service?.revoke === undefined) return false
    /* v8 ignore stop */
    service.revoke(sessionId)
    return true
  }

  @Remote
  async cancelDelegation(id: string, appId?: string): Promise<DelegationInfo> {
    await this.ownedDelegation(id, appId)
    return await this.delegationStore.cancelByHuman(id)
  }

  /**
   * Run one application's platform-run health check now (the management page's
   * explicit "check" action) and answer with the rows AFTER it applied. The
   * check is the application's declared, read-only hook: it is not an
   * operation, needs no grant, and updates the public health/reason/detail.
   * Only an available instance can be checked — a stopped (or health-failed)
   * one must be enabled again first; the runtime's refusal is the answer.
   * @param appId - the application to check.
   * @returns the refreshed rows (the same shape `list()` answers).
   * @throws when the application is unknown, not available, or held for an import.
   */
  @Remote
  async checkHealth(appId: string): Promise<readonly AppInfo[]> {
    await this.runtime.checkHealth(appId)
    return this.rows()
  }

  /**
   * Set the application page the human is looking at for one application-area
   * Session. The page is a pointer, not content: the context reader resolves it
   * through the application's own read operation at send time, and the browser
   * shows the same chip. Passing null clears it when the human leaves the area.
   * @param sessionId - the application-area Session.
   * @param context - the current page pointer, or null to clear it.
   * @returns whether the context reader is mounted and accepted the value.
   */
  /**
   * The effective application-area settings: the conversation directory (the
   * configured one, or the derived default) and the screenshot switch.
   * @returns the settings the browser renders.
   */
  @Remote
  async applicationSettings(): Promise<{ readonly conversationWorkspace: string; readonly screenshot: 'allow' | 'forbid'; readonly problem?: string }> {
    await this.settingsReady
    return {
      conversationWorkspace: this.conversationDirectory(),
      screenshot: this.settings.screenshot,
      ...(this.settingsProblem === undefined ? {} : { problem: this.settingsProblem }),
    }
  }

  /**
   * Set the conversation Workspace directory. A missing directory is created
   * (mode 0700) and a file or a path inside the source checkout is refused.
   * Passing null restores the derived default.
   * @param path - the absolute directory, or null for the default.
   * @returns the settings after the change.
   */
  @Remote
  async setConversationWorkspace(path: string | null): Promise<{ readonly conversationWorkspace: string; readonly screenshot: 'allow' | 'forbid' }> {
    await this.settingsReady
    let next: AppSettings
    if (path === null) {
      next = { screenshot: this.settings.screenshot }
    } else {
      if (typeof path !== 'string' || path.trim() === '') throw new Error('the application conversation workspace path is empty')
      const value = path.trim()
      if (!isAbsolute(value)) throw new Error('the application conversation workspace path must be absolute')
      const target = resolve(value)
      const root = sourceCheckoutRoot(import.meta.url)
      /* v8 ignore next -- a tarball install has no source checkout; the tests run from one */
      if (root !== undefined && withinDirectory(target, root)) {
        throw new Error('the application conversation workspace cannot be inside the source checkout')
      }
      if (!existsSync(target)) mkdirSync(target, { recursive: true, mode: 0o700 })
      if (lstatSync(target).isSymbolicLink() || !statSync(target).isDirectory()) {
        throw new Error('the application conversation workspace must be a directory')
      }
      chmodSync(target, 0o700)
      next = { ...this.settings, conversationWorkspace: realpathSync(target) }
    }
    await this.settingsStore.save(next)
    this.settings = next
    this.settingsProblem = undefined
    return { conversationWorkspace: this.conversationDirectory(), screenshot: this.settings.screenshot }
  }

  /**
   * Turn the page-screenshot capability on or off. Off makes the capability
   * refuse; ordinary conversations never receive it.
   * @param allowed - whether the capability is allowed.
   * @returns the settings after the change.
   */
  @Remote
  async setScreenshotAllowed(allowed: boolean): Promise<{ readonly conversationWorkspace: string; readonly screenshot: 'allow' | 'forbid' }> {
    await this.settingsReady
    const next: AppSettings = { ...this.settings, screenshot: allowed ? 'allow' : 'forbid' }
    await this.settingsStore.save(next)
    this.settings = next
    this.settingsProblem = undefined
    return { conversationWorkspace: this.conversationDirectory(), screenshot: this.settings.screenshot }
  }

  /** The active profile, from the launcher's profile context when present. */
  private activeProfileName(): string {
    const context = this.ctx.get('profileContext') as { name?: unknown } | undefined
    if (typeof context?.name === 'string' && context.name.trim() !== '') return context.name.trim()
    return (process.env.DSH_PROFILE ?? '').trim() || 'application-harness'
  }

  /** The one directory the host itself may create for an application conversation. */
  private appConversationRoot(): string {
    return join(homedir(), 'dsh-workspaces', 'app-conversation', this.activeProfileName().replace(/[\\/]/gu, '-'))
  }

  /** The configured conversation directory, or the derived default. */
  private conversationDirectory(): string {
    return this.settings.conversationWorkspace ?? this.appConversationRoot()
  }

  /** Read the durable settings; a failure keeps screenshot disabled and the default directory. */
  private async loadSettings(): Promise<void> {
    try {
      this.settings = await this.settingsStore.load()
    } catch (error) {
      this.settingsProblem = `the application settings could not be read: ${String(error)}`
      this.ctx.logger.warn(this.settingsProblem)
      this.settings = { screenshot: 'forbid' }
    }
  }

  /** Ensure the configured conversation directory exists and answer its real path. */
  @Remote
  async ensureConversationWorkspace(): Promise<string> {
    await this.settingsReady
    const target = resolve(this.conversationDirectory())
    if (!existsSync(target)) mkdirSync(target, { recursive: true, mode: 0o700 })
    if (lstatSync(target).isSymbolicLink() || !statSync(target).isDirectory()) throw new Error('the application conversation workspace must be a directory')
    chmodSync(target, 0o700)
    return realpathSync(target)
  }

  @Remote
  async setAppConversationContext(sessionId: string, context: JsonValue | null): Promise<string | null> {
    const service = this.ctx.get('appConversationContext') as {
      set(sessionId: string, page: import('@matrix1001/dsh-application-harness-context').AppConversationPage | null): void
      get(sessionId: string): import('@matrix1001/dsh-application-harness-context').AppConversationPage | undefined
    } | undefined
    if (service === undefined) return null
    // The ambient page pointer is a page-service seat for the application
    // conversation and development sessions only; a normal session must not
    // acquire page context by writing a pointer.
    if (!this.isPageSession(sessionId)) return null
    if (context === null) {
      this.pagePeers.delete(sessionId)
      const previousPageId = this.pageIds.get(sessionId)
      this.pageIds.delete(sessionId)
      if (previousPageId !== undefined) {
        this.invalidatePageCommands(previousPageId)
        this.dropPageShares(previousPageId)
        this.broadcast({ kind: 'page-closed', sessionId, pageId: previousPageId })
        this.pageOwners.delete(previousPageId)
        this.cancelPageConfirmations(previousPageId)
      }
      service.set(sessionId, null)
      return null
    }
    if (typeof context !== 'object' || Array.isArray(context)) return null
    const value = context as Record<string, JsonValue>
    const appId = value['appId']
    const label = value['label']
    if (typeof appId !== 'string' || appId === '' || typeof label !== 'string') return null
    const developmentApp = this.developmentAppOf(sessionId)
    /* v8 ignore next -- the client filters this; the host check is a second fence */
    if (developmentApp !== undefined && appId !== developmentApp) return null
    const rawRecord = value['record']
    let record: { appId: string; kind: string; id: string } | undefined
    if (rawRecord !== undefined) {
      if (typeof rawRecord !== 'object' || rawRecord === null || Array.isArray(rawRecord)) return null
      const kind = (rawRecord as Record<string, JsonValue>)['kind']
      const id = (rawRecord as Record<string, JsonValue>)['id']
      const recordAppId = (rawRecord as Record<string, JsonValue>)['appId']
      if (recordAppId !== appId || typeof kind !== 'string' || typeof id !== 'string' || kind === '' || id === '') return null
      record = { appId, kind, id }
    }
    const rawSelection = value['selection']
    let selection: Array<{ appId: string; kind: string; id: string }> | undefined
    if (rawSelection !== undefined) {
      if (!Array.isArray(rawSelection)) return null
      selection = rawSelection.flatMap((item) => {
        if (typeof item !== 'object' || item === null || Array.isArray(item)) return []
        const kind = (item as Record<string, JsonValue>)['kind']
        const id = (item as Record<string, JsonValue>)['id']
        const itemAppId = (item as Record<string, JsonValue>)['appId']
        return itemAppId === appId && typeof kind === 'string' && kind !== '' && typeof id === 'string' && id !== '' ? [{ appId, kind, id }] : []
      })
      if (selection.length !== rawSelection.length) return null
    }
    const view = value['view']
    if (view !== undefined && (typeof view !== 'string' || view === '')) return null
    const draftId = value['draftId']
    if (draftId !== undefined && (typeof draftId !== 'string' || draftId === '')) return null
    const rawFilters = value['filters']
    let filters: Record<string, string | number | boolean | null> | undefined
    if (rawFilters !== undefined) {
      if (typeof rawFilters !== 'object' || rawFilters === null || Array.isArray(rawFilters)) return null
      filters = {}
      for (const [key, entry] of Object.entries(rawFilters)) {
        if (typeof entry !== 'string' && typeof entry !== 'number' && typeof entry !== 'boolean' && entry !== null) return null
        filters[key] = entry
      }
    }
    const rawVisibleRange = value['visibleRange']
    let visibleRange: { from?: string; to?: string } | undefined
    if (rawVisibleRange !== undefined) {
      if (typeof rawVisibleRange !== 'object' || rawVisibleRange === null || Array.isArray(rawVisibleRange)) return null
      const from = (rawVisibleRange as Record<string, JsonValue>)['from']
      const to = (rawVisibleRange as Record<string, JsonValue>)['to']
      if (from !== undefined && typeof from !== 'string') return null
      if (to !== undefined && typeof to !== 'string') return null
      visibleRange = { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) }
    }
    const dirty = value['hasUnsavedChanges']
    if (dirty !== undefined && typeof dirty !== 'boolean') return null
    const previous = service.get(sessionId)
    const pageId = previous?.appId === appId && previous.view === view && this.pageIds.has(sessionId)
      ? this.pageIds.get(sessionId)!
      : `page-${String(++this.pageSerial)}`
    const previousPageId = this.pageIds.get(sessionId)
    if (previousPageId !== undefined && previousPageId !== pageId) {
      this.invalidatePageCommands(previousPageId)
      this.dropPageShares(previousPageId)
      this.broadcast({ kind: 'page-closed', sessionId, pageId: previousPageId })
      this.pageOwners.delete(previousPageId)
      this.cancelPageConfirmations(previousPageId)
    }
    this.pageIds.set(sessionId, pageId)
    this.pageOwners.set(pageId, sessionId)
    this.pagePeers.set(sessionId, this.peerOfCall())
    service.set(sessionId, {
      pageId,
      snapshotId: `snapshot-${String(++this.snapshotSerial)}`,
      appId,
      label,
      ...(record === undefined ? {} : { record }),
      ...(view === undefined ? {} : { view }),
      ...(draftId === undefined ? {} : { draftId }),
      ...(selection === undefined ? {} : { selection }),
      ...(filters === undefined ? {} : { filters }),
      ...(visibleRange === undefined ? {} : { visibleRange }),
      ...(dirty === undefined ? {} : { hasUnsavedChanges: dirty }),
    })
    return pageId
  }

  /** The connection Peer behind the current Remote call; in-process callers share `local`. */
  private peerOfCall(): string {
    const invocation = (this.ctx as { readonly invocation?: { readonly peer?: { readonly id?: string } } }).invocation
    /* v8 ignore next -- a direct in-process call (tests, startup work) has no Peer */
    return invocation?.peer?.id ?? 'local'
  }

  /**
   * The interaction context a browser call carries: a page the calling Peer
   * actually owns, or `none`. A stale/foreign page id is dropped rather than
   * rejected because the context only chooses the confirmation channel; the
   * call's authorization never depends on it.
   * @param pageId - the page instance the caller claims to be on.
   * @returns the page context, or `none`.
   */
  private pageInteraction(pageId: string | undefined): InteractionContext {
    if (pageId === undefined) return { kind: 'none' }
    const sessionId = this.pageOwners.get(pageId)
    if (sessionId === undefined) return { kind: 'none' }
    const peer = this.peerOfCall()
    if (this.pagePeers.get(sessionId) !== peer) return { kind: 'none' }
    return { kind: 'page', clientId: peer, pageId }
  }

  /** Cancel the page questions of one closed page. */
  private cancelPageConfirmations(pageId: string): void {
    for (const [id, entry] of [...this.confirmations]) {
      const interaction = entry.request.interaction
      if (interaction.kind === 'page' && interaction.pageId === pageId) this.settle(id, 'cancelled')
    }
  }

  /** Cancel the page questions of one disconnected Peer. */
  private cancelPeerConfirmations(peer: string): void {
    for (const [id, entry] of [...this.confirmations]) {
      const interaction = entry.request.interaction
      if (interaction.kind === 'page' && interaction.clientId === peer) this.settle(id, 'cancelled')
    }
  }

  /** Push one frame to the watchers of one Peer only. */
  private sendToPeer(peer: string, event: WatchEvent): void {
    for (const [watcher, owner] of this.watchers) {
      /* v8 ignore next -- a forwarded command addresses one Peer; the others are skipped */
      if (owner === peer) watcher.push(event)
    }
  }

  /** The Peer that owns one Session's page; a page command proves the owner first, so this is a fence. */
  private commandPeer(sessionId: string): string {
    /* v8 ignore next -- a command is only created after the page pointer recorded its Peer */
    return this.pagePeers.get(sessionId) ?? 'local'
  }

  /** Route one page command to the client that owns the Session's page. */
  private dispatchPageCommand(sessionId: string, command: PageCommand): void {
    const peer = this.pagePeers.get(sessionId)
    if (peer === undefined) {
      this.broadcast({ kind: 'page-command', command })
      return
    }
    this.sendToPeer(peer, { kind: 'page-command', command })
  }

  /** Application tools subject to the directory fence. */
  private readonly areaTools = new Set(['applications', 'pages', 'drafts', 'delegation_report'])

  /** The listed development application of one Session, without classifying it again. */
  private listedDevelopmentApp(sessionId: string): string | undefined {
    for (const [appId, sessions] of this.developmentSessions) if (sessions.has(sessionId)) return appId
    return undefined
  }

  /**
   * Deny one application tool call when the live working directory is no
   * longer the directory the Session is listed under.
   * @param execution - the tool invocation the shared pipeline built.
   * @returns a denial reason, or undefined to let the call proceed.
   */
  private denyOutOfDirectory(execution: { readonly name: string; readonly agent?: { readonly session: { readonly id: string } } }): string | { readonly reason: string; readonly info: { readonly name: string; readonly code: string } } | undefined {
    if (!this.areaTools.has(execution.name)) return undefined
    const sessionId = execution.agent?.session.id
    if (sessionId === undefined) return undefined
    const conversation = this.conversationSessionIds.has(sessionId)
    const development = this.listedDevelopmentApp(sessionId)
    if (!conversation && development === undefined) return undefined
    const identity = this.classifyIfKnown(sessionId)
    // No live Session/cwd to judge (tests and synthetic callers): the listing
    // mark stands. A real call always has one.
    if (identity === undefined) return undefined
    if (conversation && identity.kind === 'conversation') return undefined
    if (development !== undefined && identity.kind === 'development' && identity.appId === development) return undefined
    return {
      reason: 'The Session is no longer working inside its application directory, so application capabilities are suspended until it returns.',
      info: { name: 'ApplicationHarnessError', code: 'applications/out-of-scope' },
    }
  }

  /** The facts directory-derived identity classification needs. */
  private identityInputs(): IdentityInputs {
    return {
      sourceRoot: () => sourceCheckoutRoot(import.meta.url),
      conversationRoot: () => this.conversationDirectory(),
      registered: (appId: string) => this.runtime.list().some(entry => entry.declaration.id === appId),
    }
  }

  /**
   * Classify one live Session by its current working directory.
   * @param sessionId - the Session to classify.
   * @returns the identity, or undefined when no live Session (or no cwd) is
   * resolvable; callers may then fall back to the in-memory listing marks.
   */
  private classifyIfKnown(sessionId: string): SessionIdentity | undefined {
    const sessions = this.ctx.get('sessions') as { get?: (id: string) => object | undefined } | undefined
    const session = sessions?.get?.(sessionId)
    if (session === undefined) return undefined
    const working = this.ctx.get('workingDirectory') as { get?: (session: object) => string } | undefined
    const header = (session as { header?: { cwd?: string } }).header
    /* v8 ignore next -- the harness always provides workingDirectory; the header is the no-service fallback */
    const cwd = working?.get !== undefined ? working.get(session) : header?.cwd
    if (typeof cwd !== 'string' || cwd === '') return undefined
    return classifyDirectory(cwd, this.identityInputs(), this.identityCache)
  }

  /** Whether a Session belongs to the application area or a development Session. */
  private isPageSession(sessionId: string): boolean {
    const identity = this.classifyIfKnown(sessionId)
    if (identity !== undefined) return identity.kind !== 'ordinary'
    if (this.conversationSessionIds.has(sessionId)) return true
    for (const sessions of this.developmentSessions.values()) if (sessions.has(sessionId)) return true
    return false
  }

  /**
   * Rebuild the in-memory listing marks from the Workspace registry. The
   * marks only decide what the area lists and which tools are visible; the
   * live working directory still decides whether a call is allowed.
   * @returns when the marks reflect the registry snapshot.
   */
  private async rebuildFromWorkspaces(): Promise<void> {
    await this.settingsReady
    const registry = this.ctx.get('workspaceRegistry') as { list?: () => readonly { readonly path: string; readonly sessionIds: readonly string[] }[] } | undefined
    for (const workspace of registry?.list?.() ?? []) {
      const identity = classifyDirectory(workspace.path, this.identityInputs(), this.identityCache)
      for (const sessionId of workspace.sessionIds) {
        if (identity.kind === 'conversation') {
          this.conversationSessionIds.add(sessionId)
          this.appTools?.mark(sessionId)
        } else if (identity.kind === 'development') {
          const sessions = this.developmentSessions.get(identity.appId) ?? new Set<string>()
          sessions.add(sessionId)
          this.developmentSessions.set(identity.appId, sessions)
          this.appTools?.markDevelopment?.(sessionId, identity.appId)
        }
      }
    }
  }

  /**
   * Load the disabled set once and release the start gate. A missing file is
   * the first run (all enabled). A file that exists but cannot be read is a
   * HOST failure: every registered application stays disabled, no start hook
   * runs, and the file is left untouched for the human to repair. The same
   * set is consulted for late registrations through the activation resolver.
   */
  private async loadActivation(): Promise<void> {
    try {
      for (const appId of await this.activationFile.list()) this.disabledApps.add(appId)
      for (const entry of this.runtime.list()) await this.applyActivation(entry.declaration.id)
    } catch (error) {
      this.activationFailure = String(error)
      this.ctx.logger.warn(`the activation table could not be read; every application is disabled until it is repaired: ${this.activationFailure}`)
      for (const entry of this.runtime.list()) {
        this.disabledApps.add(entry.declaration.id)
        // Go through the same guarded path as a normal stored disable: the
        // runtime's stop notifies synchronously, and an unguarded setActivation
        // from that notification would recurse into this catch block.
        await this.applyActivation(entry.declaration.id)
      }
    } finally {
      this.runtime.releaseStarts()
    }
  }

  /** Apply the stored activation to one registered application, once. */
  private async applyActivation(appId: string): Promise<void> {
    if (this.changingActivation.has(appId) || !this.disabledApps.has(appId)) return
    const registration = this.runtime.list().find(entry => entry.declaration.id === appId)
    /* v8 ignore next -- an app that disappeared or is already disabled needs no action */
    if (registration === undefined || registration.activation() === 'disabled') return
    this.changingActivation.add(appId)
    try {
      await this.runtime.setActivation(appId, 'disabled')
    } catch (error) {
      /* v8 ignore next -- applyActivation cannot fail for an enabled application in the tested model */
      this.ctx.logger.warn(`application ${appId} could not be disabled: ${String(error)}`)
    } finally {
      this.changingActivation.delete(appId)
    }
  }

  // ---- grants ---------------------------------------------------------------

  /** The grants currently in effect (a copy; the caller's own capability set as approved). */
  @Remote
  async grants(): Promise<readonly CapabilityGrant[]> {
    return await this.runtime.grantsOf()
  }

  /**
   * Record that a caller may use a set of capabilities. The set is frozen at
   * approval time: a later declaration that adds operations does not extend it.
   * @param caller - the caller the grant belongs to.
   * @param capabilities - the exact capability set being approved
   *   (`<appId>#<op>` for an operation, `capability:<name>` for a platform capability).
   * @returns the recorded grant, with the host's approval timestamp.
   */
  @Remote
  async grant(caller: Caller, capabilities: readonly string[]): Promise<CapabilityGrant> {
    const grant: CapabilityGrant = { caller, capabilities: [...capabilities], grantedAt: new Date().toISOString() }
    this.runtime.validateGrant(grant)
    await this.runtime.grant(grant)
    await this.recheckCallerHealth(caller)
    return grant
  }

  /**
   * Revoke capabilities from one caller. Revoked capabilities are removed, not
   * remembered: the next call asks again rather than reusing a stale approval.
   * @param caller - the caller whose grants are revoked.
   * @param selector - an exact capability, an application id (all of that
   *   application's operations), or absent (everything this caller was granted).
   */
  @Remote
  async revoke(caller: Caller, selector?: string): Promise<void> {
    await this.runtime.revoke(caller, selector)
    await this.recheckCallerHealth(caller)
  }

  /** A grant/revoke changes the caller's startup conditions; refresh its health detail. */
  private async recheckCallerHealth(caller: Caller): Promise<void> {
    /* v8 ignore next -- AI/human grants never survive validateGrant; only app/background reach here */
    if (caller.kind !== 'app' && caller.kind !== 'background') return
    if (!this.runtime.list().some(entry => entry.declaration.id === caller.appId)) return
    try {
      await this.runtime.checkHealth(caller.appId)
    } catch (error) {
      /* v8 ignore next -- the guard above only admits a registered application; an unavailable row is a race */
      this.ctx.logger.warn(`application ${caller.appId} health could not be rechecked after a grant change: ${String(error)}`)
    }
  }

  /**
   * Enable or disable one deployed application. Disabling stops it; enabling
   * restarts it. The write must persist before this returns.
   * @param appId - the application.
   * @param activation - enabled or disabled.
   * @returns the rows after the change.
   */
  @Remote
  async setActivation(appId: string, activation: 'enabled' | 'disabled'): Promise<readonly AppInfo[]> {
    await this.activationReady
    this.changingActivation.add(appId)
    try {
      await this.runtime.setActivation(appId, activation)
      const previous = new Set(this.disabledApps)
      if (activation === 'disabled') this.disabledApps.add(appId)
      else this.disabledApps.delete(appId)
      try {
        await this.activationFile.save([...this.disabledApps])
      } catch (error) {
        this.disabledApps.clear()
        for (const id of previous) this.disabledApps.add(id)
        /* v8 ignore next -- a revert failure is reported by the original save error */
        try { await this.runtime.setActivation(appId, previous.has(appId) ? 'disabled' : 'enabled') } catch { /* reported below */ }
        throw error
      }
      // A successful write has replaced the unreadable table with a valid one;
      // late registrations may now follow the normal resolver again.
      this.activationFailure = undefined
    } finally {
      this.changingActivation.delete(appId)
    }
    return this.rows()
  }

  /**
   * The Sessions the host lists for the application area: the application-area
   * conversations and the development Sessions grouped by application. Both
   * are derived from the Workspace registry; nothing is persisted.
   * @returns the two lists (copies).
   */
  @Remote
  async appAreaSessions(): Promise<{
    readonly conversations: readonly string[]
    readonly development: readonly { readonly sessionId: string; readonly appId: string }[]
  }> {
    await this.conversationReady
    await this.developmentReady
    return {
      conversations: [...this.conversationSessionIds],
      development: [...this.developmentSessions].flatMap(([appId, sessions]) => [...sessions].map(sessionId => ({ sessionId, appId }))),
    }
  }

  /**
   * The source root of one application in this source checkout. A development
   * Session works in exactly that directory: it is the boundary the file
   * sandbox follows, not a value the user or the model picks. A tarball
   * install, an unknown application or an application without a host package
   * answers undefined, and the development entry then explains why instead of
   * asking for another directory.
   * @param appId - the application whose source root is requested.
   * @returns the absolute application source root, or undefined outside a source checkout.
   */
  @Remote
  async developmentSourceRoot(appId: string): Promise<string | undefined> {
    return developmentSourceRootOf(import.meta.url, appId)
  }

  /**
   * Record the user's explicit draft share. Only identifiers, field scope and
   * the owning page/session are stored; values stay in the page editor.
   * @param sessionId - the owner Session.
   * @param draftId - the page-defined draft id.
   * @param fields - optional JSON Pointer fields; omitted means the whole draft.
   * @returns whether the share was recorded.
   */
  @Remote
  async shareDraft(sessionId: string, draftId: string, fields?: readonly string[]): Promise<boolean> {
    if (!this.isPageSession(sessionId)) return false
    if (draftId === '') return false
    if (fields !== undefined && (fields.length === 0 || new Set(fields).size !== fields.length || fields.some(field => field !== '' && !field.startsWith('/')))) return false
    const service = this.ctx.get('appConversationContext') as { get?: (id: string) => { readonly pageId?: string } | undefined } | undefined
    const pageId = service?.get?.(sessionId)?.pageId
    if (pageId === undefined) return false
    this.draftShares.set(`${pageId}\0${draftId}`, { sessionId, pageId, draftId, ...(fields === undefined ? {} : { fields: [...fields] }) })
    return true
  }

  /** Withdraw one draft share. */
  @Remote
  revokeDraftShare(sessionId: string, draftId: string): boolean {
    const pageId = this.pageIds.get(sessionId)
    if (pageId === undefined) return false
    return this.draftShares.delete(`${pageId}\0${draftId}`)
  }

  /** Fail every command still waiting on a page instance that just went away. */
  private invalidatePageCommands(pageId: string): void {
    for (const [commandId, pending] of this.pageCommands) {
      if (pending.pageId !== pageId) continue
      clearTimeout(pending.timer)
      this.pageCommands.delete(commandId)
      pending.resolve(false, 'the page changed before the command was answered')
    }
  }

  /** Drop every share belonging to one page instance. */
  private dropPageShares(pageId: string): void {
    this.pageOwners.delete(pageId)
    /* v8 ignore next -- shares are keyed by page; the loop only sees this page's entries at drop time */
    for (const [key, share] of this.draftShares) if (share.pageId === pageId) this.draftShares.delete(key)
  }

  /**
   * Read one explicitly shared draft through the owner client's page
   * controller. The values never live on the host.
   * @param sessionId - the owner Session.
   * @param input - page, draft and optional field scope.
   * @returns the draft result as an outcome.
   */
  private async readDraft(sessionId: string, input: { readonly pageId: string; readonly draftId: string; readonly fields?: readonly string[] }): Promise<CallOutcome> {
    const callId = `draft-${String(++this.serial)}`
    const reject = (code: string, message: string): CallOutcome => ({ callId, status: 'rejected', error: { code, message } })
    if (!this.isPageSession(sessionId)) return reject('platform.draft-not-shared', 'no owner client is bound to this Session')
    if (this.pageIds.get(sessionId) !== input.pageId) return reject('platform.page-unavailable', 'the page is no longer visible')
    const share = this.draftShares.get(`${input.pageId}\0${input.draftId}`)
    if (share === undefined || share.sessionId !== sessionId) return reject('platform.draft-not-shared', 'the draft has not been shared with this Session')
    if (share.fields !== undefined && input.fields === undefined) {
      return reject('platform.draft-scope', 'a partial draft share must name the fields to read')
    }
    if (share.fields !== undefined && input.fields!.some(field => !share.fields!.includes(field))) {
      return reject('platform.draft-scope', 'one or more requested fields are outside the shared scope')
    }
    const commandId = `page-command-${String(++this.serial)}`
    const page = (this.ctx.get('appConversationContext') as { get?: (id: string) => { appId: string } | undefined } | undefined)?.get?.(sessionId)
    const fields = input.fields ?? share.fields
    const command = { commandId, sessionId, action: 'draft-read' as const, appId: page?.appId as string, input: { draftId: input.draftId, ...(fields === undefined ? {} : { fields: [...fields] }) } }
    const answer = await new Promise<{ accepted: boolean; error?: string; result?: JsonValue }>((resolve) => {
      const timer = setTimeout(() => { this.pageCommands.delete(commandId); resolve({ accepted: false, error: 'the owner client did not answer in time' }) }, PAGE_COMMAND_TIMEOUT_MS)
      this.pageCommands.set(commandId, { pageId: input.pageId, peer: this.commandPeer(sessionId), resolve: (accepted, error, result) => { resolve({ accepted, ...(error === undefined ? {} : { error }), ...(result === undefined ? {} : { result }) }) }, timer })
      this.dispatchPageCommand(sessionId, command)
    })
    if (!answer.accepted || answer.result === undefined) return reject('platform.page-unavailable', answer.error ?? 'the page refused the draft read')
    const value = answer.result
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return reject('platform.draft-invalid', 'the draft result must be an object')
    const draft = value as Record<string, unknown>
    if (typeof draft['revision'] !== 'string' || draft['revision'] === '') return reject('platform.draft-invalid', 'the draft result needs a revision')
    if (typeof draft['values'] !== 'object' || draft['values'] === null || Array.isArray(draft['values'])) return reject('platform.draft-invalid', 'the draft result needs a values object')
    return { callId, status: 'success', result: { pageId: input.pageId, draftId: input.draftId, revision: draft['revision'], values: sharedDraftValues(draft['values'] as JsonValue, share.fields) } }
  }

  /**
   * Update one explicitly shared draft through the owner page controller.
   * Values are restricted to the shared field scope; the page enforces its own
   * revision and returns a conflict marker when it has moved on.
   * @param sessionId - the owner Session.
   * @param input - page, draft, revision and field values.
   * @returns the updated draft as an outcome.
   */
  private async updateDraft(sessionId: string, input: { readonly pageId: string; readonly draftId: string; readonly revision: string; readonly values: JsonValue }): Promise<CallOutcome> {
    const callId = `draft-${String(++this.serial)}`
    const reject = (code: string, message: string): CallOutcome => ({ callId, status: 'rejected', error: { code, message } })
    if (!this.isPageSession(sessionId)) return reject('platform.draft-not-shared', 'no owner client is bound to this Session')
    if (this.pageIds.get(sessionId) !== input.pageId) return reject('platform.page-unavailable', 'the page is no longer visible')
    const share = this.draftShares.get(`${input.pageId}\0${input.draftId}`)
    if (share === undefined || share.sessionId !== sessionId) return reject('platform.draft-not-shared', 'the draft has not been shared with this Session')
    if (typeof input.revision !== 'string' || input.revision === '') return reject('platform.draft-invalid', 'the draft revision must be a non-empty string')
    if (typeof input.values !== 'object' || input.values === null || Array.isArray(input.values)) return reject('platform.draft-invalid', 'the draft values must be an object')
    if (share.fields !== undefined && Object.keys(input.values).some(field => !share.fields!.includes(field))) {
      return reject('platform.draft-scope', 'one or more updated fields are outside the shared scope')
    }
    const page = (this.ctx.get('appConversationContext') as { get?: (id: string) => { appId: string } | undefined } | undefined)?.get?.(sessionId)
    const commandId = `page-command-${String(++this.serial)}`
    const command = { commandId, sessionId, action: 'draft-update' as const, appId: page?.appId as string, input: { draftId: input.draftId, revision: input.revision, values: input.values } }
    const answer = await new Promise<{ accepted: boolean; error?: string; result?: JsonValue }>((resolve) => {
      const timer = setTimeout(() => { this.pageCommands.delete(commandId); resolve({ accepted: false, error: 'the owner client did not answer in time' }) }, PAGE_COMMAND_TIMEOUT_MS)
      this.pageCommands.set(commandId, { pageId: input.pageId, peer: this.commandPeer(sessionId), resolve: (accepted, error, result) => { resolve({ accepted, ...(error === undefined ? {} : { error }), ...(result === undefined ? {} : { result }) }) }, timer })
      this.dispatchPageCommand(sessionId, command)
    })
    if (!answer.accepted || answer.result === undefined) return reject('platform.page-unavailable', answer.error ?? 'the page refused the draft update')
    const value = answer.result
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return reject('platform.draft-invalid', 'the draft result must be an object')
    const draft = value as Record<string, unknown>
    if (draft['conflict'] === true) return reject('platform.draft-conflict', 'the draft changed since the supplied revision')
    if (typeof draft['revision'] !== 'string' || draft['revision'] === '') return reject('platform.draft-invalid', 'the draft result needs a revision')
    if (typeof draft['values'] !== 'object' || draft['values'] === null || Array.isArray(draft['values'])) return reject('platform.draft-invalid', 'the draft result needs a values object')
    return { callId, status: 'success', result: { pageId: input.pageId, draftId: input.draftId, revision: draft['revision'], values: sharedDraftValues(draft['values'] as JsonValue, share.fields) } }
  }

  /** The live provider/model catalog for the management UI. */
  @Remote
  async modelCatalog(): Promise<ModelCatalog> {
    const llm = this.ctx.get('llm') as {
      listProviders?(): readonly { id: string; name: string }[]
      listModels?(id: string): Promise<readonly { id: string; name: string }[]>
    } | undefined
    if (llm?.listProviders === undefined || llm.listModels === undefined) return { providers: [] }
    const providers = await Promise.all(llm.listProviders().map(async provider => ({
      id: provider.id,
      name: provider.name,
      models: (await llm.listModels!(provider.id)).map(model => ({ id: model.id, name: model.name })),
    })))
    return { providers }
  }

  /**
   * Set or clear one application's fixed model route. The selection is only a
   * routing preference; model access still requires the declared capability and
   * the user's standing grant.
   * @param appId - the application.
   * @param selection - provider/model, or null to follow the default.
   * @returns whether the choice was saved.
   */
  @Remote
  async setAppModel(appId: string, selection: { readonly provider: string; readonly model: string } | null): Promise<boolean> {
    if (!this.runtime.list().some(entry => entry.declaration.id === appId)) return false
    try {
      await this.modelSelectionsReady
      await this.modelSelections.set(appId, selection)
      return true
    } catch (error) {
      this.ctx.logger.warn(`model selection for ${appId} could not be saved: ${String(error)}`)
      return false
    }
  }

  /**
   * Read one application's aggregated model usage.
   * @param appId - the application; unknown ids return the empty aggregate.
   * @returns counters, duration, last model/status and known token usage.
   */
  @Remote
  async modelUsage(appId: string): Promise<ModelUsageSummary> {
    await this.modelUsageReady
    return this.modelUsageStore.get(appId)
  }

  /**
   * Read one application's model limits.
   * @param appId - the application.
   * @returns the stored limits (defaults when unset).
   */
  @Remote
  async modelLimits(appId: string): Promise<ModelLimits> {
    await this.modelLimitsReady
    return this.modelLimitsStore.get(appId)
  }

  /**
   * Set one application's model limits.
   * @param appId - the application.
   * @param limits - background permission and optional caps.
   * @returns whether the choice was saved.
   */
  @Remote
  async setModelLimits(appId: string, limits: ModelLimits): Promise<boolean> {
    if (!this.runtime.list().some(entry => entry.declaration.id === appId)) return false
    try {
      await this.modelLimitsReady
      await this.modelLimitsStore.set(appId, limits)
      return true
    } catch (error) {
      this.ctx.logger.warn(`model limits for ${appId} could not be saved: ${String(error)}`)
      return false
    }
  }

  /**
   * Answer one host-to-client page command. Only the owner client should call
   * this; a late or duplicate answer is a no-op.
   * @param commandId - the command id.
   * @param accepted - whether the client executed the navigation.
   * @param error - an optional refusal reason.
   * @returns whether a pending command was answered.
   */
  @Remote
  completePageCommand(commandId: string, accepted: boolean, error?: string, result?: JsonValue): boolean {
    const pending = this.pageCommands.get(commandId)
    if (pending === undefined || pending.peer !== this.peerOfCall()) return false
    this.pageCommands.delete(commandId)
    clearTimeout(pending.timer)
    pending.resolve(accepted, error, result)
    return true
  }

  /**
   * Ask the owner client to open a page within its current application. The
   * command is delivered on the watch stream; a client that does not own the
   * Session ignores it, and an unanswered command fails closed.
   * @param sessionId - the owner Session.
   * @param input - optional view and record.
   * @returns the command's outcome.
   */
  /** The application a development Session is bound to, when it is one. */
  /**
   * The system-prompt block a development Session starts from: the bound
   * application and the boundary it works under, so the model does not have to
   * infer either from a tool error. Empty for every other Session.
   * @param sessionId - the Session whose assembly is being built.
   * @returns the prompt text, or an empty string outside a development binding.
   */
  private developmentPrompt(sessionId: string | undefined): string {
    if (sessionId === undefined) return ''
    const appId = this.developmentAppOf(sessionId)
    if (appId === undefined) return ''
    const declaration = this.runtime.list().find(entry => entry.declaration.id === appId)?.declaration
    /* v8 ignore next 2 -- an application removed from the registry is pruned before assembly */
    const name = declaration?.name ?? appId
    const version = declaration?.version ?? 'unknown'
    const appRoot = developmentSourceRootOf(import.meta.url, appId)
    return [
      '# Development session',
      '',
      `This Session develops Application Harness application \`${appId}\` (${name}, version ${version})${appRoot === undefined ? '' : ` in \`${appRoot}\``}. The working directory is this application's source root and is also the write boundary: the rest of the repository is outside the workspace and read-only.`,
      '',
      '- Write inside the application root only: the host package is `host/`, the optional view package `view/`. Shared packages, the deployment row and the framework are not this Session\'s job; if the work needs them, ask the user to open an ordinary Session in the repository root.',
      `- Build and verify from the application root: \`pnpm -w run build:app -- ${appId}\` rebuilds this application and the daily instance reloads its row; \`pnpm -w exec vitest run apps/${appId}\` runs its tests.`,
      `- The \`applications\` tool exposes only this application. Reads follow the ordinary policy; every write asks the human for one confirmation and targets the daily instance at \`${dshHomePath('application-harness')}\`.`,
      '- Another application is reachable only through this application\'s declared peer calls. `@` cannot widen this Session\'s scope, so do not ask the user to reference one.',
      '- A source change is not live until it is rebuilt and loaded. Verify with the application operation, the relevant tests, and an isolated validation instance; do not claim a running version changed from the edit alone.',
    ].join('\n')
  }

  private developmentAppOf(sessionId: string): string | undefined {
    const identity = this.classifyIfKnown(sessionId)
    if (identity !== undefined) return identity.kind === 'development' ? identity.appId : undefined
    for (const [appId, sessions] of this.developmentSessions) if (sessions.has(sessionId)) return appId
    return undefined
  }

  private async openPage(sessionId: string, input: { readonly view?: string; readonly record?: { readonly kind: string; readonly id: string } }): Promise<CallOutcome> {
    const callId = `page-${String(++this.serial)}`
    const reject = (message: string, code = 'platform.page-unavailable'): CallOutcome => ({
      callId,
      status: 'rejected',
      error: { code, message },
    })
    if (!this.isPageSession(sessionId)) return reject('no owner client is bound to this Session')
    const service = this.ctx.get('appConversationContext') as { get?: (id: string) => { readonly appId: string; readonly pageId?: string } | undefined } | undefined
    const page = service?.get?.(sessionId)
    if (page === undefined) return reject('no application page is currently open')
    const developmentApp = this.developmentAppOf(sessionId)
    /* v8 ignore next 3 -- the client filters this; the host check is a second fence */
    if (developmentApp !== undefined && page.appId !== developmentApp) {
      return reject('this development conversation is bound to another application', 'platform.page-unavailable')
    }
    const raw = input as Record<string, unknown>
    const view = raw['view']
    if (view !== undefined && (typeof view !== 'string' || view === '')) return reject('the page view must be a non-empty string')
    const rawRecord = raw['record']
    let record: { kind: string; id: string } | undefined
    if (rawRecord !== undefined) {
      if (typeof rawRecord !== 'object' || rawRecord === null || Array.isArray(rawRecord)) return reject('the page record must be { kind, id }')
      const kind = (rawRecord as Record<string, unknown>)['kind']
      const id = (rawRecord as Record<string, unknown>)['id']
      if (typeof kind !== 'string' || kind === '' || typeof id !== 'string' || id === '') return reject('the page record must be { kind, id }')
      record = { kind, id }
    }
    const commandId = `page-command-${String(++this.serial)}`
    const command = {
      commandId,
      sessionId,
      action: 'open' as const,
      appId: page.appId,
      ...(view === undefined ? {} : { view }),
      ...(record === undefined ? {} : { record }),
    }
    const answer = await new Promise<{ accepted: boolean; error?: string }>((resolve) => {
      const timer = setTimeout(() => {
        /* v8 ignore next 2 -- the timeout race is covered by the page-command tests */
        this.pageCommands.delete(commandId)
        resolve({ accepted: false, error: 'the owner client did not answer in time' })
      }, PAGE_COMMAND_TIMEOUT_MS)
      this.pageCommands.set(commandId, { pageId: page.pageId!, peer: this.commandPeer(sessionId), resolve: (accepted, error) => { resolve({ accepted, ...(error === undefined ? {} : { error }) }) }, timer })
      this.dispatchPageCommand(sessionId, command)
    })
    if (!answer.accepted) return reject(answer.error ?? 'the owner client refused the page command')
    return { callId, status: 'success', result: { accepted: true } }
  }

  /**
   * Capture the visible application page in the owner client. The settings
   * switch must allow it; the client renders a bounded data URL, which this
   * host stores as an image attachment.
   * @param sessionId - the owning application or development Session.
   * @returns the outcome carrying the image reference and page facts.
   */
  private async screenshotPage(sessionId: string): Promise<CallOutcome> {
    const callId = `page-${String(++this.serial)}`
    const reject = (code: string, message: string): CallOutcome => ({ callId, status: 'rejected', error: { code, message } })
    if (!this.isPageSession(sessionId)) return reject('platform.page-unavailable', 'no owner client is bound to this Session')
    if (this.settings.screenshot !== 'allow') return reject('platform.denied', 'screenshots are disabled in the application settings')
    const service = this.ctx.get('appConversationContext') as { get?: (id: string) => { readonly appId: string; readonly pageId?: string; readonly view?: string } | undefined } | undefined
    const page = service?.get?.(sessionId)
    if (page === undefined || page.pageId === undefined) return reject('platform.page-unavailable', 'no application page is currently open')
    const developmentApp = this.developmentAppOf(sessionId)
    /* v8 ignore next 3 -- the client filters this; the host check is a second fence */
    if (developmentApp !== undefined && page.appId !== developmentApp) {
      return reject('platform.page-unavailable', 'this development conversation is bound to another application')
    }
    const commandId = `page-command-${String(++this.serial)}`
    const answer = await new Promise<{ accepted: boolean; error?: string; result?: JsonValue }>((resolve) => {
      /* v8 ignore next 4 -- the timeout race is covered by the page-command suite */
      const timer = setTimeout(() => {
        this.pageCommands.delete(commandId)
        resolve({ accepted: false, error: 'the owner client did not answer in time' })
      }, PAGE_COMMAND_TIMEOUT_MS)
      this.pageCommands.set(commandId, {
        pageId: page.pageId!,
        peer: this.commandPeer(sessionId),
        resolve: (accepted, error, result) => { resolve({ accepted, ...(error === undefined ? {} : { error }), ...(result === undefined ? {} : { result }) }) },
        timer,
      })
      this.dispatchPageCommand(sessionId, { commandId, sessionId, action: 'screenshot', appId: page.appId })
    })
    if (!answer.accepted) return reject('platform.screenshot-unavailable', answer.error ?? 'the owner client could not capture the page')
    const payload = answer.result
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return reject('platform.screenshot-unavailable', 'the owner client returned no image')
    const dataUrl = (payload as Record<string, unknown>)['dataUrl']
    const mediaType = (payload as Record<string, unknown>)['mediaType']
    const width = (payload as Record<string, unknown>)['width']
    const height = (payload as Record<string, unknown>)['height']
    if (typeof dataUrl !== 'string' || typeof mediaType !== 'string' || typeof width !== 'number' || typeof height !== 'number') {
      return reject('platform.screenshot-unavailable', 'the owner client returned an invalid image')
    }
    const match = /^data:(image\/(?:png|webp|jpeg));base64,([A-Za-z0-9+/=]+)$/u.exec(dataUrl)
    if (match === null || match[1] !== mediaType) return reject('platform.screenshot-unavailable', 'the captured image has an unsupported encoding')
    const attachments = this.ctx.get('attachments') as { saveImage?: (input: { readonly data: Uint8Array; readonly mediaType: string; readonly name?: string }) => Promise<unknown> } | undefined
    if (attachments?.saveImage === undefined) return reject('platform.screenshot-unavailable', 'this deployment cannot store images')
    try {
      const image = await attachments.saveImage({ data: new Uint8Array(Buffer.from(match[2]!, 'base64')), mediaType, name: `page-${page.pageId}.${mediaType.split('/')[1]}` })
      return {
        callId,
        status: 'success',
        result: {
          image: image as unknown as JsonValue,
          pageId: page.pageId,
          view: page.view ?? 'default',
          width,
          height,
          capturedAt: new Date().toISOString(),
        },
      }
    } catch (error) {
      return reject('platform.screenshot-unavailable', error instanceof Error ? error.message : String(error))
    }
  }

  /**
   * Apply one fixed page action to the owner-session visible page. Only
   * `navigate` is executable today; other fixed actions return a stable
   * action-not-allowed rejection.
   * @param sessionId - the owner Session.
   * @param input - page/snapshot ids, action and action input.
   * @returns the action's outcome.
   */
  private async actPage(sessionId: string, input: { readonly pageId: string; readonly snapshotId: string; readonly action: 'navigate' | 'set-filters' | 'select'; readonly input?: unknown }): Promise<CallOutcome> {
    const callId = `page-${String(++this.serial)}`
    const reject = (code: string, message: string): CallOutcome => ({
      callId,
      status: 'rejected',
      error: { code, message },
    })
    if (!this.isPageSession(sessionId)) return reject('platform.page-unavailable', 'no owner client is bound to this Session')
    const service = this.ctx.get('appConversationContext') as { get?: (id: string) => { readonly appId: string; readonly pageId?: string; readonly snapshotId?: string; readonly view?: string } | undefined } | undefined
    const page = service?.get?.(sessionId)
    if (page === undefined || page.pageId === undefined || page.snapshotId === undefined) return reject('platform.page-unavailable', 'no application page is currently open')
    const developmentApp = this.developmentAppOf(sessionId)
    /* v8 ignore next 3 -- the client filters this; the host check is a second fence */
    if (developmentApp !== undefined && page.appId !== developmentApp) {
      return reject('platform.page-unavailable', 'this development conversation is bound to another application')
    }
    if (page.pageId !== input.pageId) return reject('platform.stale-snapshot', 'the page instance is no longer visible; read it again')
    if (page.snapshotId !== input.snapshotId) return reject('platform.stale-snapshot', 'the page snapshot is stale; read it again')
    const raw = input.input
    if (raw === undefined || typeof raw !== 'object' || raw === null || Array.isArray(raw)) return reject('platform.action-not-allowed', `${input.action} needs an input object`)
    let command: { commandId: string; sessionId: string; action: 'navigate' | 'set-filters' | 'select'; appId: string; view?: string; record?: { kind: string; id: string }; input?: JsonValue }
    if (input.action === 'navigate') {
      const view = (raw as Record<string, unknown>)['view']
      if (view !== undefined && (typeof view !== 'string' || view === '')) return reject('platform.action-not-allowed', 'navigate.view must be a non-empty string')
      const rawRecord = (raw as Record<string, unknown>)['record']
      let record: { kind: string; id: string } | undefined
      if (rawRecord !== undefined) {
        if (typeof rawRecord !== 'object' || rawRecord === null || Array.isArray(rawRecord)) return reject('platform.action-not-allowed', 'navigate.record must be { kind, id }')
        const kind = (rawRecord as Record<string, unknown>)['kind']
        const id = (rawRecord as Record<string, unknown>)['id']
        if (typeof kind !== 'string' || kind === '' || typeof id !== 'string' || id === '') return reject('platform.action-not-allowed', 'navigate.record must be { kind, id }')
        record = { kind, id }
      }
      command = { commandId: '', sessionId, action: 'navigate', appId: page.appId, ...(view === undefined ? {} : { view }), ...(record === undefined ? {} : { record }) }
    } else if (input.action === 'set-filters') {
      const filters = (raw as Record<string, unknown>)['filters']
      if (typeof filters !== 'object' || filters === null || Array.isArray(filters)) return reject('platform.action-not-allowed', 'set-filters needs a filters object')
      command = { commandId: '', sessionId, action: 'set-filters', appId: page.appId, input: { filters: filters as JsonValue } }
    } else {
      const selection = (raw as Record<string, unknown>)['selection']
      if (!Array.isArray(selection)) return reject('platform.action-not-allowed', 'select needs a selection array')
      const refs: Array<{ kind: string; id: string }> = []
      for (const item of selection) {
        if (typeof item !== 'object' || item === null || Array.isArray(item)) return reject('platform.action-not-allowed', 'select items must be { kind, id }')
        const kind = (item as Record<string, unknown>)['kind']
        const id = (item as Record<string, unknown>)['id']
        if (typeof kind !== 'string' || kind === '' || typeof id !== 'string' || id === '') return reject('platform.action-not-allowed', 'select items must be { kind, id }')
        refs.push({ kind, id })
      }
      command = { commandId: '', sessionId, action: 'select', appId: page.appId, input: { selection: refs } }
    }
    const commandId = `page-command-${String(++this.serial)}`
    const sent = { ...command, commandId }
    const answer = await new Promise<{ accepted: boolean; error?: string }>((resolve) => {
      const timer = setTimeout(() => {
        this.pageCommands.delete(commandId)
        resolve({ accepted: false, error: 'the owner client did not answer in time' })
      }, PAGE_COMMAND_TIMEOUT_MS)
      this.pageCommands.set(commandId, { pageId: page.pageId!, peer: this.commandPeer(sessionId), resolve: (accepted, error) => { resolve({ accepted, ...(error === undefined ? {} : { error }) }) }, timer })
      this.dispatchPageCommand(sessionId, sent)
    })
    if (!answer.accepted) return reject(input.action === 'navigate' ? 'platform.page-unavailable' : 'platform.action-not-allowed', answer.error ?? 'the owner client refused the page action')
    return { callId, status: 'success', result: { accepted: true } }
  }

  /**
   * Resolve one cross-application object reference as the human. The owning
   * application's declared read operation runs with its normal permissions;
   * this method does not read business data itself. An unresolvable reference
   * is an ANSWER, not a thrown error: the transport folds exceptions into one
   * infrastructure code, which would erase why the reference is unavailable.
   * @param ref - the reference to resolve.
   * @returns the display facts, or the stable reason they could not be read.
   */
  @Remote
  async resolveObject(ref: ObjectRef): Promise<ObjectResolutionResult> {
    return await this.runtime.resolveObject({ kind: 'human' }, ref)
  }

  // ---- operation policies ---------------------------------------------------

  /** The user's operation-policy overrides currently in effect. */
  @Remote
  async policies(): Promise<readonly OperationPolicyEntry[]> {
    return await this.runtime.policiesOf()
  }

  /**
   * Set or clear (with `default`) one operation's user policy. The save must
   * succeed before this returns; a fully closed operation cannot be opened.
   * @param appId - the target application.
   * @param op - the operation.
   * @param policy - the override.
   * @returns the table after the change.
   */
  @Remote
  async setPolicy(appId: string, op: string, policy: OperationPolicy): Promise<readonly OperationPolicyEntry[]> {
    await this.runtime.setPolicy(appId, op, policy)
    return await this.runtime.policiesOf()
  }

  // ---- first-run onboarding ------------------------------------------------

  /** The host-side "already answered" record for the first-run permission cards. */
  @Remote
  async onboarding(): Promise<OnboardingState> {
    return await this.onboardingStore.load()
  }

  /**
   * Record that the human answered or postponed the first-run card for one
   * application at its current capability-set fingerprint. The stored answer is
   * a notification, never a grant.
   * @param appId - the application the card was about; it must be registered.
   * @param fingerprint - the fingerprint the card showed; a stale one is refused.
   * @returns the record after the write.
   */
  @Remote
  async markOnboardingSeen(appId: string, fingerprint: string): Promise<OnboardingState> {
    const registration = this.runtime.list().find((entry) => entry.declaration.id === appId)
    if (registration === undefined) throw new Error(`unknown application: ${appId}`)
    const current = fingerprintOf(registration.declaration)
    if (fingerprint !== current) throw new Error(`the onboarding fingerprint for ${appId} is stale`)
    return await this.onboardingStore.mark(appId, current)
  }

  // ---- out-of-session confirmation ------------------------------------------

  /**
   * The confirmations waiting for a human answer right now, in ask order. A
   * caller that needs confirmation and has no session dialog leaves its
   * question here; the call stays parked until a browser answers it (or the
   * call is cancelled, which ends the question).
   * @returns the pending confirmations (a copy).
   */
  @Remote
  pendingConfirmations(): readonly PendingConfirmation[] {
    return [...this.confirmations.values()].map((entry) => entry.request)
  }

  /**
   * Answer one pending confirmation. The waiting call re-checks its target
   * afterwards, so a revoke or a stop that happened during the wait still takes
   * effect.
   * @param id - the confirmation's id.
   * @param decision - allow this one call, allow it and remember the approval
   *   as a durable grant, or refuse it.
   * @returns whether a pending confirmation was answered (an unknown or already
   *   settled id answers `false` — a late answer never revives a decision).
   */
  @Remote
  answerConfirmation(id: string, decision: ConfirmationDecision): boolean {
    return this.settle(id, decision)
  }

  /**
   * Withdraw one pending confirmation. The waiting call does not run; this is
   * distinct from a denial because it records that the question itself was
   * abandoned (the user moved on, the call is no longer wanted).
   * @param id - the confirmation's id.
   * @returns whether a pending confirmation was withdrawn.
   */
  @Remote
  cancelConfirmation(id: string): boolean {
    return this.settle(id, 'cancelled')
  }

  /**
   * The runtime's confirmation channel. An AI call whose own session has a
   * live agent with an open turn asks through the platform's User Approval
   * service, so the question appears in that session's dialog and the answer is
   * audited on the session it belongs to. Every other call — an application, a
   * background job, an anonymous AI call, an idle session, a deployment
   * without the approval service — parks in the out-of-session table. The
   * ambient initiator is never the router: it is causal attribution, not the
   * caller's identity.
   *
   * Neither route may answer "allow" by default: a question nobody can hold,
   * and an approval service that cannot deliver the question, are both
   * `unavailable`, which the runtime reads as "the call does not run".
   * @param request - the runtime's request (caller, target, op, reason, signal).
   * @returns the answer the runtime acts on.
   */
  ask(request: ConfirmationRequest): Promise<ConfirmationAnswer> {
    // Background work has no interactive channel: a confirmation it cannot
    // receive must fail closed, never park for a browser answer it will not own.
    if (request.caller.kind === 'background' || request.interaction.kind === 'none') return Promise.resolve('unavailable')
    if (request.interaction.kind === 'session') {
      // A session context is carried by the session's own approval dialog. A
      // session without a live open turn has no channel: it fails closed rather
      // than parking a question outside the interaction that raised it.
      const inSession = this.askInSession(request, request.interaction.sessionId)
      return inSession ?? Promise.resolve('unavailable')
    }
    return this.parkOutOfSession(request)
  }

  /**
   * The session-dialog route, when the CALLER is an AI whose own live session
   * has an open turn. The approval service demands an Agent whose session has an
   * open turn (its audit pair must be enclosed by the durable log's commit
   * boundary), so the question is offered here only under exactly that
   * precondition. The ambient initiator is deliberately not consulted: it
   * answers "who caused this", not "who is allowed to answer".
   * @param request - the runtime's request.
   * @returns the mapped answer, or `undefined` when this route does not apply
   *   and the caller must fall back to the browser table.
   */
  private askInSession(request: ConfirmationRequest, sessionId: string): Promise<ConfirmationAnswer> | undefined {
    const approval = this.ctx.get('approval')
    const agents = this.ctx.get('agents')
    const agent = agents?.get?.(SessionId(sessionId))
    // The approval service requires an open turn (its ask/answer audit pair must
    // sit inside the log's commit/replay boundary); ask the platform projection
    // rather than scanning the deprecated synchronous event tail ourselves.
    if (approval === undefined || agent === undefined || agents?.turnBoundaryOf(agent.session).openTurnStartSeq === null) return undefined
    return this.requestApproval(approval, agent, request)
  }

  /**
   * Ask the platform's approval service and map its four outcomes to the
   * runtime's vocabulary: only `allowed-once` is a grant.
   * @param approval - the mounted approval service.
   * @param agent - the live agent resolved from the caller's own session.
   * @param request - the runtime's request.
   * @returns the answer the runtime acts on; an undeliverable question is `unavailable`.
   */
  private async requestApproval(approval: ApprovalService, agent: Agent, request: ConfirmationRequest): Promise<ConfirmationAnswer> {
    try {
      // The capability name the question carries (`<appId>#<op>`, or
      // `capability:<name>` for a platform capability) is what the approval
      // names: the audit and the dialog speak the runtime's own vocabulary,
      // and the reason sentence says the same thing in words.
      // The audit name stays the capability; the dialog's reason carries the
      // application and operation in words a user can act on.
      /* v8 ignore start -- operation confirmations always carry <appId>#<op>; the fallbacks are defensive */
      const separator = request.capability.indexOf('#')
      const appId = separator < 0 ? undefined : request.capability.slice(0, separator)
      const op = separator < 0 ? undefined : request.capability.slice(separator + 1)
      const registration = appId === undefined ? undefined : this.runtime.list().find(entry => entry.declaration.id === appId)
      const appName = registration?.declaration.name ?? appId
      const opName = op === undefined ? undefined : registration?.declaration.ops[op]?.description ?? op
      const readable = appName === undefined
        ? request.reason
        : `Application "${appName}" requests "${opName ?? request.capability}"`
      /* v8 ignore stop */
      /* v8 ignore next 3 -- operation confirmations always carry <appId>#<op>; the fallback is for a platform capability name */
      const zh = appName === undefined
        ? request.reason
        : `应用「${appName}」请求执行「${opName ?? request.capability}」`
      // A development Session writes the daily instance. Say both facts in the
      // question itself: the same application and operation can also be asked
      // from an ordinary conversation, where nothing here would be a write to
      // the developer's own daily data.
      const development = request.caller.kind === 'ai' && request.caller.developmentApp !== undefined
      const dataRoot = dshHomePath('application-harness')
      const readableScope = development ? `Development session on the daily instance — ${readable}` : readable
      const zhScope = development
        ? `开发会话 · 日常实例 — ${zh}`
        : zh
      /* v8 ignore next -- the runtime always supplies a preview */
      const preview = request.preview === undefined ? '' : `\n${request.preview.args}`
      const dataTargetEn = development ? `\nData target: ${dataRoot}` : ''
      const dataTargetZh = development ? `\n数据目标：${dataRoot}` : ''
      const outcome = await approval.request({
        agent,
        toolName: request.capability,
        reason: `${readableScope}\n${request.reason}${preview}${dataTargetEn}`,
        displayReason: { en: `${readableScope}${preview}${dataTargetEn}`, zh: `${zhScope}${preview}${dataTargetZh}` },
        signal: request.signal,
      })
      if (outcome === 'allowed-once') return 'allowed-once'
      if (outcome === 'rejected') return 'denied'
      if (outcome === 'cancelled') return 'cancelled'
      return 'unavailable'
    } catch (error) {
      // A question the platform refused to put (no open turn any more, a
      // failed audit append) was never answered: the call does not run.
      this.ctx.logger.warn(`application confirmation through the session could not be asked: ${String(error)}`)
      return 'unavailable'
    }
  }

  /**
   * The out-of-session route: park one request until a browser answers it, and
   * report `unavailable` when the table is full — the call then does not run
   * (never "runs unconfirmed").
   * @param request - the runtime's request (caller, target, op, reason, signal).
   * @returns the answer the runtime acts on.
   */
  private parkOutOfSession(request: ConfirmationRequest): Promise<ConfirmationAnswer> {
    if (this.confirmations.size >= CONFIRMATION_CAPACITY) {
      this.ctx.logger.warn(`application confirmation refused: ${String(CONFIRMATION_CAPACITY)} confirmations are already waiting for an answer`)
      return Promise.resolve('unavailable')
    }
    const id = `confirmation-${String(++this.serial)}`
    const settled = Promise.withResolvers<ConfirmationAnswer>()
    const abort = (): void => { this.settle(id, 'cancelled') }
    const pending: PendingConfirmation = {
      id,
      caller: request.caller,
      capability: request.capability,
      reason: request.reason,
      /* v8 ignore next -- the runtime always supplies the preview; old callers may omit it */
      ...(request.preview === undefined ? {} : { preview: request.preview }),
      interaction: request.interaction,
      at: new Date().toISOString(),
    }
    this.confirmations.set(id, { request: pending, signal: request.signal, abort, settle: settled.resolve })
    request.signal.addEventListener('abort', abort, { once: true })
    // A request that arrives already cancelled must not wait for an answer that
    // can no longer come (adding the listener fired nothing): end it here —
    // quietly, because no question was ever announced for anyone to answer.
    if (request.signal.aborted) {
      this.confirmations.delete(id)
      request.signal.removeEventListener('abort', abort)
      settled.resolve('cancelled')
      return settled.promise
    }
    this.broadcast({ kind: 'confirmation', action: 'asked', request: pending })
    return settled.promise
  }

  /**
   * End one pending confirmation: drop it from the table, hand the answer to
   * the waiting call, and broadcast that it ended.
   * @param id - the confirmation's id.
   * @param outcome - the user's answer, or `cancelled` when the wait was ended
   *   (the caller cancelled, or the application stopped — the runtime reports
   *   that as `confirmation-unavailable`, since no channel answered).
   * @returns whether an entry was there to settle.
   */
  private settle(id: string, outcome: ConfirmationOutcome): boolean {
    const entry = this.confirmations.get(id)
    if (entry === undefined) return false
    this.confirmations.delete(id)
    entry.signal.removeEventListener('abort', entry.abort)
    entry.settle(outcome)
    this.broadcast({ kind: 'confirmation', action: 'settled', id, outcome })
    return true
  }

  // ---- the watch stream ------------------------------------------------------

  /**
   * Open the watch stream: a ready frame with the application list right at
   * open, then one frame per change (`{ kind: 'changed' }`), progress report and
   * confirmation event. The stream ends when the caller cancels it (the
   * carrier's signal) or the bridge unloads.
   * @param signal - the carrier's own cancellation for this stream.
   * @returns the frames, in the order the host produced them.
   */
  @Remote({ mode: 'stream' })
  watch(signal?: AbortSignal): AsyncIterable<WatchEvent> {
    const queue = new WatchQueue()
    const peer = this.peerOfCall()
    this.watchers.set(queue, peer)
    this.watchPeers.set(peer, (this.watchPeers.get(peer) ?? 0) + 1)
    queue.push({ kind: 'ready', apps: this.rows() })
    return queue.iterate(signal, () => {
      this.watchers.delete(queue)
      const remaining = this.watchPeers.get(peer)! - 1
      if (remaining > 0) {
        this.watchPeers.set(peer, remaining)
        return
      }
      this.watchPeers.delete(peer)
      this.cancelPeerConfirmations(peer)
    })
  }

  /** Push one event to every open watch stream. */
  private broadcast(event: WatchEvent): void {
    for (const watcher of this.watchers.keys()) watcher.push(event)
  }

  /**
   * Everything one application's declaration says it needs, named the way a
   * grant records it (see {@link AppInfo.needs}). Only operations whose target
   * is actually open to peers count: proposing a call the runtime would refuse
   * regardless would offer the user an approval that can never take effect.
   */
  private needsOf(declaration: AppDeclaration): readonly string[] {
    const needs = (declaration.capabilities ?? []).map((name) => platformCapability(name))
    for (const subscription of declaration.subscriptions ?? []) {
      const source = this.runtime.list().find((entry) => entry.declaration.id === subscription.appId)
      const event = source?.declaration.events?.[subscription.type]
      if (event?.subscription !== 'open') continue
      needs.push(eventCapability(subscription.appId, subscription.type))
    }
    return needs
  }

  /** Every application as a browser row, in registration order. */
  private rows(): readonly AppInfo[] {
    return this.runtime.list().map((registration: AppRegistration) => {
      const { declaration } = registration
      const detail = registration.detail()
      const reason = registration.reason()
      const runtime = runtimeStateOf(registration.status())
      return {
        id: declaration.id,
        name: declaration.name,
        description: declaration.description,
        version: declaration.version,
        ...(this.modelSelections.get(declaration.id) === undefined ? {} : { model: this.modelSelections.get(declaration.id)! }),
        runtime,
        activation: registration.activation(),
        ...(this.activationFailure === undefined ? {} : { activationUnavailable: true }),
        ...(runtime === 'ready' ? { health: registration.health() } : {}),
        ...(reason === undefined ? {} : { reason }),
        ...(detail === undefined ? {} : { detail }),
        needs: this.needsOf(declaration),
        ...(declaration.process === undefined ? {} : { process: declaration.process }),
        ...(declaration.calls === undefined && declaration.subscriptions === undefined ? {} : {
          connections: [
            ...(declaration.calls ?? []).map((call) => {
              const target = typeof call === 'string' ? call : call.app
              const ops = declaredCallOps(declaration, target)!
              return { kind: 'call' as const, target, ops, available: this.runtime.list().some(entry => entry.declaration.id === target) }
            }),
            ...(declaration.subscriptions ?? []).map((subscription) => {
              const source = this.runtime.list().find(entry => entry.declaration.id === subscription.appId)
              const event = source?.declaration.events?.[subscription.type]
              return {
                kind: 'subscription' as const,
                publisher: subscription.appId,
                event: subscription.type,
                open: event?.subscription === 'open',
                available: event !== undefined,
              }
            }),
          ],
        }),
        ...(declaration.data === undefined ? {} : { data: declaration.data }),
        ops: Object.entries(declaration.ops).map(([name, op]) => ({
          name,
          description: op.description,
          params: op.params,
          exposure: op.exposure ?? {},
        })),
        ...(declaration.events === undefined ? {} : {
          events: Object.entries(declaration.events).map(([type, event]) => ({
            type,
            description: event.description,
            subscription: event.subscription ?? 'closed',
          })),
        }),
        ...(declaration.objectTypes === undefined ? {} : {
          objectTypes: Object.entries(declaration.objectTypes).map(([type, entry]) => ({
            type,
            ...(entry.description === undefined ? {} : { description: entry.description }),
            resolveOperation: entry.resolveOperation,
          })),
        }),
      }
    })
  }

  /**
   * The row unloaded: close every watch stream, then stop every application the
   * runtime still runs (this is a real disposal, not a bookkeeping sweep — a
   * `stop-incomplete` is reported by the runtime, never hidden here).
   */
  private async shutdown(): Promise<void> {
    for (const watcher of [...this.watchers.keys()]) watcher.close()
    this.watchers.clear()
    for (const [commandId, pending] of this.pageCommands) {
      clearTimeout(pending.timer)
      this.pageCommands.delete(commandId)
      pending.resolve(false, 'the host is shutting down')
    }
    for (const registration of this.runtime.list()) await this.runtime.stop(registration.declaration.id)
    // Stop emits the final task/history rows; flush after the stops so a
    // graceful unload does not lose the last records in the append queues.
    /* v8 ignore next 4 -- a flush failure is best-effort logging and has no deterministic trigger */
    await Promise.all([
      this.historyFile.flush().catch((error: unknown) => { this.ctx.logger.warn(`call history flush failed: ${String(error)}`) }),
      this.taskFile.flush().catch((error: unknown) => { this.ctx.logger.warn(`task projection flush failed: ${String(error)}`) }),
    ])
  }
}

/** The plugin body: the loader mounts this class (its Config validates the row). */
/**
 * The source checkout this package is loaded from, when the tree around it
 * actually holds the harness deployment. A tarball install has the same
 * `lib/` depth but no deployment marker, so it answers undefined instead of
 * suggesting a node_modules path as a development workspace.
 * @param moduleUrl - the module's own `import.meta.url`.
 * @returns the repository root, or undefined outside a source checkout.
 */
export function sourceCheckoutRoot(moduleUrl: string): string | undefined {
  const root = resolve(dirname(fileURLToPath(moduleUrl)), '../../../..')
  const marker = join(root, 'packages/bundle/app-harness/deployment.yml')
  return existsSync(marker) && existsSync(join(root, 'apps')) ? root : undefined
}

/**
 * The source root of one application inside a source checkout. The directory
 * must hold a host package; anything else is not something a development
 * Session can work in.
 * @param moduleUrl - the module's own `import.meta.url`.
 * @param appId - the application id.
 * @returns the application source root, or undefined when it is not there.
 */
export function developmentSourceRootOf(moduleUrl: string, appId: string): string | undefined {
  if (!/^[a-z][a-z0-9-]*$/u.test(appId)) return undefined
  const root = sourceCheckoutRoot(moduleUrl)
  if (root === undefined) return undefined
  const appRoot = join(root, 'apps', appId)
  return existsSync(join(appRoot, 'host/package.json')) ? appRoot : undefined
}

export default ApplicationBridge

/**
 * The data-page facts for one non-unified declaration. Its declared path is
 * reported even when the file does not exist yet; reading it never creates it.
 * @param appId - the registered application.
 * @param path - the declared data path, already joined under the data root.
 * @param schemaVersion - the declared schema version; registration requires
 * one for every non-none declaration, so the absent fallback is defensive.
 * @returns the data-page facts, with no documents, collections or backups.
 */
function fileDataInfo(appId: string, path: string, schemaVersion: number | undefined): AppDataInfo {
  let byteSize: number | undefined
  try { byteSize = statSync(path).size } catch { byteSize = undefined }
  return {
    appId,
    path,
    ...(byteSize === undefined ? {} : { byteSize }),
    /* v8 ignore next -- registration rejects a non-none declaration without schemaVersion */
    schemaVersion: schemaVersion ?? 0,
    documentCount: 0,
    collections: {},
    backups: [],
    backupCount: 0,
  }
}

/** One signal that aborts when either input does. */
function combinedSignal(signal: AbortSignal | undefined, own: AbortSignal): AbortSignal {
  return signal === undefined ? own : AbortSignal.any([signal, own])
}

/**
 * One open watch stream: a single-consumer push queue. Frames pushed before the
 * consumer's first read wait in order; `close` ends the stream after everything
 * already queued has been delivered; the abort signal ends it too (the
 * platform's stream carrier aborts for the client, so an abandoned consumer
 * still releases its slot).
 */
class WatchQueue {
  private readonly queue: WatchEvent[] = []
  private wake: (() => void) | undefined
  private ended = false

  /**
   * Queue one frame for the consumer. A consumer that falls more than
   * {@link WATCH_QUEUE_CAPACITY} frames behind loses the backlog: the queue is
   * replaced by one reset frame, and the client re-reads the derived state
   * (rows, grants, confirmations, view data) instead of growing without bound.
   * @param event - the frame to deliver.
   */
  push(event: WatchEvent): void {
    if (this.queue.length >= WATCH_QUEUE_CAPACITY) {
      this.queue.length = 0
      this.queue.push({ kind: 'reset', reason: 'slow-consumer' })
    } else {
      this.queue.push(event)
    }
    this.wakeUp()
  }

  /** End this stream after its queued frames are delivered. */
  close(): void {
    this.ended = true
    this.wakeUp()
  }

  /**
   * The consumer's view of this queue.
   * @param signal - the caller's cancellation; an aborted signal ends the stream.
   * @param onEnd - called once when the stream ends, however it ends.
   * @returns the frames in arrival order.
   */
  async *iterate(signal: AbortSignal | undefined, onEnd: () => void): AsyncGenerator<WatchEvent> {
    const wake = (): void => { this.wakeUp() }
    signal?.addEventListener('abort', wake)
    try {
      while (true) {
        const next = this.queue.shift()
        if (next !== undefined) {
          yield next
          continue
        }
        if (this.ended || signal?.aborted === true) return
        await new Promise<void>((resolve) => { this.wake = resolve })
      }
    } finally {
      signal?.removeEventListener('abort', wake)
      onEnd()
    }
  }

  /** Release a pending read, if any. */
  private wakeUp(): void {
    const wake = this.wake
    this.wake = undefined
    wake?.()
  }
}

/** Map the detailed lifecycle status onto the four public runtime states. */
function runtimeStateOf(status: AppStatus): RuntimeState {
  if (status === 'available') return 'ready'
  if (status === 'starting') return 'starting'
  if (status === 'stopping' || status === 'stop-incomplete') return 'stopping'
  return 'stopped'
}

/** The capability-set fingerprint the first-run card is keyed by (the same one the client computes). */
function fingerprintOf(declaration: AppDeclaration): string {
  const parts = [...(declaration.capabilities ?? [])].map((name) => platformCapability(name)).sort()
  const process = declaration.process
  if (process !== undefined) {
    parts.push(`process:${process.map(entry => `${entry.executable}:${[...entry.commands].sort().join(',')}:${entry.purpose}`).join(';')}`)
  }
  return parts.join('|')
}

export { createPlatformModelPort, ModelCallError, ModelUnavailableError } from './model.ts'
export type { ModelAskRequest, ModelAskResult, ModelCallCode, ModelPort } from './model.ts'
