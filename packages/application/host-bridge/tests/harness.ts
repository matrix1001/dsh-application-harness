/**
 * The shared test host: the REAL application runtime, mounted through its own
 * plugin, with the real host bridge on top of it. Nothing is faked except the
 * Typert transport itself — every assertion drives the service methods the
 * Remote face calls, and the runtime underneath is the one production runs.
 *
 * The bridge is mounted as a plugin fiber so a test can unload the row
 * (`dispose`), which is what the deployment does when the composition stops.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { AppError, apply as applyRuntime } from '@matrix1001/dsh-application-harness-runtime'
import type { ApplicationRuntime } from '@matrix1001/dsh-application-harness-runtime'
import type { AppDeclaration } from '@matrix1001/dsh-application-harness-runtime/types'
import AppStore from '@matrix1001/dsh-application-harness-store'
import ApplicationBridge from '../src/index.ts'
import type { Config } from '../src/index.ts'

/** One host: the runtime, the bridge and the fiber that owns them. */
export interface Host {
  readonly ctx: Context
  readonly runtime: ApplicationRuntime
  readonly bridge: ApplicationBridge
  /**
   * The durable grant table this host was mounted with — a fresh file in a
   * per-host temp directory, so a test never reads or writes the developer's
   * own harness home and a case can re-mount over the SAME table to prove
   * persistence.
   */
  readonly grantsPath: string
  /** The durable operation-policy table this host was mounted with. */
  readonly policiesPath: string
  /** The durable disabled-application set this host was mounted with. */
  readonly activationPath: string
  /** The first-run record this host was mounted with (a fresh file beside the grants). */
  readonly onboardingPath: string
  /** The durable call-history file this host was mounted with. */
  readonly historyPath: string
  /** The durable task-projection file this host was mounted with. */
  readonly tasksPath: string
  /** The unified store path this host's data page reads. */
  readonly dataPath: string
  /** The durable settings file this host was mounted with. */
  readonly settingsPath: string
  /** The durable delegation record this host was mounted with. */
  readonly delegationsPath: string
  /** Unload the row: the bridge stops every application and closes its streams. */
  readonly dispose: () => Promise<void>
  /** The single application-data owner this host mounted. */
  readonly appStore: AppStore
}

/** The optional platform services the in-session confirmation route resolves through. */
export interface SessionServices {
  /** The `ctx.systemPrompt` registry a development Session's context enters, when mounted. */
  readonly systemPrompt?: {
    section(input: { readonly name: string; readonly order: number; readonly text: (context: { readonly session?: { readonly id: string } }) => string }): () => void
  }
  /** The `ctx.approval` service the route asks, when it is mounted. */
  readonly approval?: {
    request(request: ApprovalAsk): Promise<string>
  }
  /**
   * The `ctx.agents` service the route resolves the caller's own live agent
   * from, when it is mounted. `currentInitiator` stays on the fake only so a
   * case can prove the route ignores it.
   */
  readonly agents?: {
    get?(id: unknown): unknown
    currentInitiator?(): unknown
    /** The platform projection the confirmation route reads for the open-turn precondition. */
    turnBoundaryOf?(session: unknown): { readonly openTurnStartSeq: unknown }
  }
}

/** One recorded `approval.request` argument object. */
export interface ApprovalAsk {
  agent?: unknown
  toolName?: string
  reason?: string
  displayReason?: { readonly en: string; readonly zh: string }
  signal?: AbortSignal
}

/** How one test wants its host built. */
export interface HarnessOptions {
  /**
   * Mount the bridge over this grant table instead of a fresh temp file — the
   * seam a case uses to stage a corrupt, unwritable or shared table. `null`
   * mounts with NO path configured, i.e. the row's own default under the
   * harness home (only for the case that asserts that default, with `DSH_HOME`
   * pointed at a temp home first).
   */
  readonly grantsPath?: string | null
  /** Mount the bridge over this policy table instead of a fresh temp file. */
  readonly policiesPath?: string
  /** Mount the bridge over this disabled-application set. */
  readonly activationPath?: string
  /** Register rows before the bridge's activation read settles (boot-race coverage). */
  readonly preActivation?: boolean
  /** Mount the bridge over this settings file. */
  readonly settingsPath?: string
  /** Fake identity services for directory-derived capability tests. */
  readonly identity?: {
    /** Session id → live cwd (mutable so a test can move it). */
    readonly sessions?: Map<string, string>
    /** Workspace registry snapshot for rebuilding listing marks. */
    readonly workspaces?: readonly { readonly path: string; readonly sessionIds: readonly string[] }[]
    /** Capture the host's tool guard. */
    readonly guard?: (guard: (execution: { readonly name: string; readonly agent?: { readonly session: { readonly id: string } } }) => unknown) => () => void
  }
  /** Mount the bridge over this model-selection table. */
  readonly modelSelectionsPath?: string
  /** Mount the bridge over this model-usage table. */
  readonly modelUsagePath?: string
  /** Mount the bridge over this model-limits table. */
  readonly modelLimitsPath?: string
  /**
   * Mount the bridge over this first-run record instead of a fresh temp file.
   * Absent = a temp file beside the grants, so a test never touches the
   * developer's harness home.
   */
  readonly onboardingPath?: string
  /** Mount the bridge over this call-history file instead of a fresh temp file. */
  readonly historyPath?: string
  /** Mount the bridge over this task-projection file instead of a fresh temp file. */
  readonly tasksPath?: string
  /** Mount the bridge over this unified-store database (null = omit the config and use the row default). */
  readonly dataPath?: string | null
  /** Mount the bridge over this application-conversation record. */
  /**
   * Mount the bridge over this delegation record, or `null` to omit the config
   * and use the row's own default under the harness home (only for the case
   * that asserts that default, with `DSH_HOME` pointed at a temp home first).
   */
  readonly delegationsPath?: string | null
  /**
   * Receive the bridge's warning lines from the moment its own stores load, so
   * a case can prove a startup recovery failure is reported rather than
   * silently dropped.
   */
  readonly warn?: (line: string) => void
}

/**
 * Mount a host with the given applications registered.
 * @param apps - the application declarations to register, in order.
 * @param services - the optional `ctx.approval` / `ctx.agents` fakes the
 *   in-session confirmation route resolves; absent means the deployment has
 *   neither, and the route must fall back to the browser table.
 * @param options - the grant-table override (absent = a fresh temp file).
 * @returns the host.
 */
export async function host(apps: readonly AppDeclaration[] = [], services: SessionServices = {}, options: HarnessOptions = {}): Promise<Host> {
  const ctx = new Context()
  if (options.warn !== undefined) {
    const warn = options.warn
    ctx.logger.warn = ((...args: unknown[]) => { warn(args.map(String).join(' ')) }) as typeof ctx.logger.warn
  }
  if (services.systemPrompt !== undefined) ctx.reflect.provide('systemPrompt', services.systemPrompt as never)
  if (services.approval !== undefined) ctx.reflect.provide('approval', services.approval as never)
  if (services.agents !== undefined) ctx.reflect.provide('agents', services.agents as never)
  applyRuntime(ctx, {})
  // The bridge mounts with its DEFAULT grant-table location in production; a
  // test must never write the developer's harness home, so every host gets its
  // own temp directory and names it explicitly (the config is the seam). A case
  // that stages a corrupt or unwritable table overrides the path itself.
  const home = options.grantsPath === undefined ? mkdtempSync(join(tmpdir(), 'application-harness-bridge-')) : undefined
  // Conversation identity and the data page are NEVER mounted over the
  // developer's real harness home: unlike the file-backed grants, a test that
  // clears a conversation or inspects data would delete/read live state.
  const stateHome = mkdtempSync(join(tmpdir(), 'application-harness-state-'))
  const grantsPath = options.grantsPath === null
    ? dshHomePath('application-harness/grants.json')
    : (options.grantsPath ?? join(home!, 'grants.json'))
  const policiesPath = options.policiesPath ?? (home === undefined ? dshHomePath('application-harness/policies.json') : join(home, 'policies.json'))
  const activationPath = options.activationPath ?? (home === undefined ? dshHomePath('application-harness/activation.json') : join(home, 'activation.json'))
  const settingsPath = options.settingsPath ?? (home === undefined ? dshHomePath('application-harness/settings.json') : join(home, 'settings.json'))
  const modelSelectionsPath = options.modelSelectionsPath ?? (home === undefined ? dshHomePath('application-harness/model-selections.json') : join(home, 'model-selections.json'))
  const modelUsagePath = options.modelUsagePath ?? (home === undefined ? dshHomePath('application-harness/model-usage.json') : join(home, 'model-usage.json'))
  const modelLimitsPath = options.modelLimitsPath ?? (home === undefined ? dshHomePath('application-harness/model-limits.json') : join(home, 'model-limits.json'))
  const onboardingPath = options.onboardingPath
    ?? (home === undefined ? dshHomePath('application-harness/onboarding.json') : join(home, 'onboarding.json'))
  const historyPath = options.historyPath
    ?? (home === undefined ? dshHomePath('application-harness/history.jsonl') : join(home, 'history.jsonl'))
  const tasksPath = options.tasksPath
    ?? (home === undefined ? dshHomePath('application-harness/tasks.jsonl') : join(home, 'tasks.jsonl'))
  const configuredDataPath = options.dataPath === null
    ? dshHomePath('application-harness/app-data.sqlite')
    : (options.dataPath ?? join(stateHome, 'app-data.sqlite'))
  const delegationsPath = options.delegationsPath === null
    ? dshHomePath('application-harness/delegations.json')
    : (options.delegationsPath ?? join(stateHome, 'delegations.json'))
  const appStore = new AppStore(ctx, { dbPath: configuredDataPath })
  const config: Config = {
    ...(options.grantsPath === null ? {} : { grantsPath, policiesPath, activationPath, modelSelectionsPath, modelUsagePath, modelLimitsPath, onboardingPath, historyPath, tasksPath, settingsPath }),
    settingsPath,
    ...(options.delegationsPath === null ? {} : { delegationsPath }),
  }
  if (options.identity?.sessions !== undefined) {
    const sessions = options.identity.sessions
    ctx.provide('sessions', { get: (id: string) => sessions.has(id) ? { header: { cwd: sessions.get(id) } } : undefined } as never)
    ctx.provide('workingDirectory', { get: (session: { header: { cwd: string } }) => session.header.cwd } as never)
  }
  if (options.identity?.workspaces !== undefined) {
    ctx.provide('workspaceRegistry', { list: () => options.identity!.workspaces } as never)
  }
  if (options.identity?.guard !== undefined) {
    ctx.provide('tools', { guard: options.identity.guard } as never)
  }
  const fiber = ctx.plugin(ApplicationBridge, config)
  await fiber
  const runtime = ctx.applications
  const bridge = ctx.applicationBridge
  if (runtime === undefined || bridge === undefined) throw new Error('host bridge test: the host did not mount')
  // Read activation before registering rows, so every registration settles
  // (including its health check) exactly as a normal boot's start does. The
  // production ordering (rows mounted while the gate is closed) is covered by
  // the corrupt-table test and the runtime's own start-gate tests.
  const activationReady = (bridge as unknown as { activationReady: Promise<void> }).activationReady
  if (options.preActivation !== true) await activationReady
  for (const declaration of apps) await runtime.register(declaration)
  await activationReady
  await waitFor(() => bridge.list().every(row => row.runtime !== 'stopped' || row.activation === 'disabled'))
  return {
    ctx,
    runtime,
    bridge,
    grantsPath,
    policiesPath,
    activationPath,
    onboardingPath,
    historyPath,
    tasksPath,
    dataPath: configuredDataPath,
    settingsPath,
    delegationsPath,
    appStore,
    dispose: async () => {
      await ctx.fiber.dispose()
      appStore.close()
      if (home !== undefined) rmSync(home, { recursive: true, force: true })
      rmSync(stateHome, { recursive: true, force: true })
    },
  }
}

/**
 * One application whose ops cover the shapes this surface carries:
 *
 * - `echo` returns its arguments (so a caller sees what the operation received);
 * - `touch` declares that the application's data changed;
 * - `tick` reports progress;
 * - `slow` waits, cooperatively, for its cancellation signal;
 * - `boom` fails with a business code.
 *
 * `secret` is the same shape with AI confirmation exposure: a call from an AI
 * needs the user's consent, which is what the bridge's confirmation channel is
 * for.
 */
export function demoApp(id = 'demo', over: Partial<AppDeclaration> = {}): AppDeclaration {
  return {
    id,
    name: id,
    description: `${id} application`,
    version: '1.2.3',
    ops: {
      echo: {
        description: 'returns its arguments',
        effect: 'read',
        params: { text: { type: 'string', required: true } },
        result: { type: 'json' },
        execute: (args) => args,
      },
      touch: {
        description: 'declares that the data changed',
        effect: 'write',
        params: {},
        result: { type: 'json' },
        execute: (_args, ctx) => { ctx.notifyChanged(); return { touched: true } },
      },
      tick: {
        description: 'reports progress and returns',
        effect: 'read',
        params: {},
        result: { type: 'json' },
        execute: (_args, ctx) => { ctx.reportProgress('halfway', { done: 1 }); return { ran: true } },
      },
      slow: {
        description: 'waits for its cancellation signal',
        effect: 'read',
        params: {},
        result: { type: 'json' },
        execute: (_args, ctx) => new Promise((_resolve, reject) => {
          const cancelled = (): void => { reject(abortError()) }
          if (ctx.signal.aborted) { cancelled(); return }
          ctx.signal.addEventListener('abort', cancelled, { once: true })
        }),
      },
      boom: {
        description: 'fails with a business code',
        effect: 'read',
        params: {},
        result: { type: 'json' },
        execute: () => { throw new AppError('stale-version', 'the note changed') },
      },
    },
    ...over,
  }
}

/** An AbortError as the platform raises it: the runtime maps it to `cancelled`. */
export function abortError(): Error {
  const error = new Error('the call was cancelled')
  error.name = 'AbortError'
  return error
}

/** A demo whose echo/tick are open to AI and peers (the grant-table tests). */
export function openDemoApp(id = 'demo'): AppDeclaration {
  const base = demoApp(id)
  return {
    ...base,
    ops: {
      ...base.ops,
      echo: { ...base.ops.echo!, exposure: { ai: 'open', peers: 'open' } },
      tick: { ...base.ops.tick!, exposure: { ai: 'open', peers: 'open' } },
    },
  }
}

/** An application whose op needs the user's consent before an AI may run it. */
export function secretApp(id = 'secret-app'): AppDeclaration {
  return {
    id,
    name: id,
    description: `${id} application`,
    version: '1.0.0',
    ops: {
      secret: {
        description: 'reads something the user must approve',
        params: {},
        result: { type: 'json' },
        exposure: { ai: 'confirm' },
        execute: () => ({ secret: 42 }),
      },
    },
  }
}

/** An application whose start throws: it stays visible and uncallable. */
export function brokenApp(id = 'broken'): AppDeclaration {
  return {
    ...demoApp(id),
    start: () => { throw new Error('no storage') },
  }
}

/** Seed one in-memory application-conversation listing mark (registration is gone). */
export function seedConversation(bridge: object, sessionId: string): void {
  const any = bridge as unknown as { conversationSessionIds: Set<string>; appTools?: { mark?: (id: string) => void } }
  any.conversationSessionIds.add(sessionId)
  any.appTools?.mark?.(sessionId)
}

/** Seed one in-memory development listing mark (registration is gone). */
export function seedDevelopment(bridge: object, sessionId: string, appId: string): void {
  const any = bridge as unknown as { developmentSessions: Map<string, Set<string>>; appTools?: { markDevelopment?: (id: string, appId: string) => void } }
  const sessions = any.developmentSessions.get(appId) ?? new Set<string>()
  sessions.add(sessionId)
  any.developmentSessions.set(appId, sessions)
  any.appTools?.markDevelopment?.(sessionId, appId)
}

/** Wait a few macrotask turns, so a call that was started has really begun. */
export async function settle(): Promise<void> {
  for (let turn = 0; turn < 4; turn += 1) await new Promise((resolve) => { setTimeout(resolve, 0) })
}

/**
 * Wait until `probe` holds, up to a bound. `settle`'s fixed turn count is a
 * guess about how much work a started call needs (the grant table is a FILE
 * read before the question can park), and a slower run — coverage, a loaded
 * machine — outruns it: a spec that asserts on a parked question polls for the
 * fact instead of sleeping a guessed interval.
 * @param probe - what to wait for.
 * @param timeoutMs - how long to wait before giving up (the assertion then says so).
 */
export async function waitFor(probe: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!probe()) {
    if (Date.now() >= deadline) return
    await new Promise((resolve) => { setTimeout(resolve, 5) })
  }
}
