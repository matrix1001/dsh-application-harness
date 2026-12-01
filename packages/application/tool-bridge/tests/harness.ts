/**
 * The shared test host: the REAL application runtime, mounted through its own
 * plugin, with the REAL tool bridge on top of it and a stub tool registry that
 * reproduces the platform registry's contract — a duplicate name fails loud,
 * and the returned disposer is the exact unregistration.
 *
 * Applications mount the way the deployment mounts them: their own plugin row
 * registers the declaration and stops the application again when the row
 * unloads. Nothing here fakes a change notice the runtime does not emit.
 */

import { Context } from '@deepseek-ai/cordis'
import { AppError, apply as applyRuntime, mountApplication } from '@matrix1001/dsh-application-harness-runtime'
import type { ApplicationRuntime, AppDeclaration } from '@matrix1001/dsh-application-harness-runtime'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import type { ToolDefinition, ToolRegistry, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { Agent } from '@deepseek-ai/dsh-agent'
import * as ToolBridge from '../src/index.ts'
import { APPLICATIONS_TOOL } from '../src/index.ts'

/** The stub scope registry included in the host tools, as the bridge mounts it. */
type StubRegistry = Pick<ToolRegistry, 'get' | 'getAll'>

/** The stub tool registry: names in, definitions out, duplicates and includes refused. */
export class StubTools {
  /** Every definition registered directly in this scope, by name. */
  readonly definitions = new Map<string, ToolDefinition>()
  /** Registries included in this scope. */
  readonly included: StubRegistry[] = []
  /** Names another package already owns; a registration or include for one fails like the real registry. */
  readonly occupied = new Set<string>()

  /**
   * Register one definition in this scope.
   * @param definition - the tool definition.
   * @returns the exact disposer that unregisters it.
   */
  register(definition: ToolDefinition): () => void {
    if (this.definitions.has(definition.name) || this.occupied.has(definition.name)) {
      throw new Error(`tool "${definition.name}" is already registered`)
    }
    this.definitions.set(definition.name, definition)
    return () => { this.definitions.delete(definition.name) }
  }

  /**
   * Include another registry in this scope.
   * @param registry - the source registry.
   * @returns the disposer that removes exactly this inclusion.
   */
  include(registry: StubRegistry): () => void {
    for (const tool of registry.getAll(undefined)) {
      if (this.definitions.has(tool.name) || this.occupied.has(tool.name) || this.included.some(source => source.get(tool.name, undefined) !== undefined)) {
        throw new Error(`tool "${tool.name}" is already registered`)
      }
    }
    this.included.push(registry)
    return () => {
      const at = this.included.indexOf(registry)
      if (at !== -1) this.included.splice(at, 1)
    }
  }

  /** One definition visible to a scope, direct registrations first. */
  get(name: string, scope?: Parameters<ToolRegistry['get']>[1]): ToolDefinition | undefined {
    const own = this.definitions.get(name)
    if (own !== undefined) return own
    for (const registry of this.included) {
      const found = registry.get(name, scope)
      if (found !== undefined) return found
    }
    return undefined
  }

  /** Every definition visible to a scope, in registration then inclusion order. */
  getAll(scope?: Parameters<ToolRegistry['getAll']>[0]): readonly ToolDefinition[] {
    const all = [...this.definitions.values()]
    for (const registry of this.included) all.push(...registry.getAll(scope))
    return all
  }

  /** Every registered name in the unscoped view, in registration then inclusion order. */
  names(): string[] {
    return this.getAll(undefined).map(tool => tool.name)
  }
}

/**
 * The fake `ctx.agents` service. A Session's Agent is created on first lookup
 * so a mark can push visibility before the test ever names the Agent; real
 * deployments announce it through `agent/created` instead.
 */
export class StubAgents {
  private readonly byId = new Map<string, Agent>()

  /** One Session's Agent, created on demand. */
  get(id: string): Agent {
    let agent = this.byId.get(id)
    if (agent === undefined) {
      agent = { id, session: { id } } as unknown as Agent
      this.byId.set(id, agent)
    }
    return agent
  }

  /** Every Agent this host has named, in creation order. */
  list(): Agent[] {
    return [...this.byId.values()]
  }
}

/** One mounted test host. */
export interface ToolHost {
  readonly ctx: Context
  readonly runtime: ApplicationRuntime
  readonly tools: StubTools
  /** The fake platform agents service the bridge scopes tools through. */
  readonly agents: StubAgents | undefined
  /** Everything the bridge warned about, in order. */
  readonly warnings: string[]
  /** Put applications into one ordinary Session's current-turn scope. */
  readonly allow: (sessionId: string, appIds: readonly string[]) => void
  /** Mark one Session as an application/development conversation (all apps). */
  readonly mark: (sessionId: string) => void
  /** Set the current page context for one Session. */
  readonly setPage: (sessionId: string, page: unknown) => void
  /** Mark one Session as a development conversation bound to one application. */
  readonly markDevelopment: (sessionId: string, appId: string) => void
  /** Push the bridge's current visibility for one Session (the delegation-state input). */
  readonly refresh: (sessionId: string) => void
  /** The names one Session's Agent can call, after its pending refresh settles. */
  readonly visible: (sessionId: string) => Promise<string[]>
}

/** One application row, the way the deployment mounts applications. */
export interface AppRow {
  name: string
  inject: string[]
  apply(ctx: Context): Promise<void>
}

/**
 * The plugin row one application mounts as: it registers the declaration and
 * stops the application again when the row unloads.
 * @param declaration - the application declaration.
 * @returns the row plugin.
 */
export function appRow(declaration: AppDeclaration): AppRow {
  return {
    name: `row-${declaration.id}`,
    inject: ['applications'],
    async apply(ctx: Context): Promise<void> {
      await mountApplication(ctx, declaration)
    },
  }
}

/**
 * Mount the host (runtime + bridge + stub registry). Applications are NOT
 * registered here: a test mounts each one through {@link appRow} or
 * `runtime.register`, so which trigger picked it up stays visible.
 * @param occupied - names another package already owns before the bridge mounts.
 * @param options - `agents: null` mounts without an agents service (the keyless
 *   tooled composition); a provided instance seeds the initial agents list.
 * @returns the host.
 */
export async function host(occupied: readonly string[] = [], options: { readonly agents?: StubAgents | null } = {}): Promise<ToolHost> {
  const ctx = new Context()
  const tools = new StubTools()
  const agents = options.agents === undefined ? new StubAgents() : options.agents
  for (const name of occupied) tools.occupied.add(name)
  const warnings: string[] = []
  ctx.logger.warn = ((...args: unknown[]) => { warnings.push(args.map(String).join(' ')) }) as typeof ctx.logger.warn
  ctx.reflect.provide('tools', tools as never)
  if (agents !== null) ctx.reflect.provide('agents', agents as never)
  const scopes = new Map<string, Set<string>>()
  const pages = new Map<string, unknown>()
  ctx.reflect.provide('appReadScope', {
    allows: (sessionId: string, appId: string) => scopes.get(sessionId)?.has(appId) ?? false,
    list: (sessionId: string) => [...(scopes.get(sessionId) ?? [])],
  } as never)
  ctx.reflect.provide('appConversationContext', {
    get: (sessionId: string) => pages.get(sessionId),
  } as never)
  applyRuntime(ctx, {})
  const fiber = ctx.plugin(ToolBridge, {})
  await fiber
  const runtime = ctx.applications
  if (runtime === undefined) throw new Error('test host: the runtime did not mount')
  const appTools = () => ctx.get('appTools') as {
    mark(id: string): void
    markDevelopment(id: string, appId: string): void
    refresh?(id: string): void
  } | undefined
  return {
    ctx,
    runtime,
    tools,
    agents: agents ?? undefined,
    warnings,
    allow: (sessionId, appIds) => { scopes.set(sessionId, new Set(appIds)) },
    mark: (sessionId) => { appTools()?.mark(sessionId) },
    setPage: (sessionId, page) => { pages.set(sessionId, page) },
    markDevelopment: (sessionId, appId) => { appTools()?.markDevelopment(sessionId, appId) },
    refresh: (sessionId) => { appTools()?.refresh?.(sessionId) },
    visible: async (sessionId) => {
      if (agents === null) throw new Error('test host: no agents service is mounted')
      await new Promise((resolve) => setTimeout(resolve, 0))
      return tools.getAll(agents.get(sessionId) as never).map(tool => tool.name)
    },
  }
}

/** One tool execution as the platform hands it to a tool body. */
export function execution(over: Partial<ToolRunContext> = {}): ToolRunContext {
  return {
    callId: 'call-1',
    rootCallId: 'call-1',
    name: 'test',
    arguments: {},
    signal: new AbortController().signal,
    token: Symbol('test-token'),
    deferContext: () => {},
    concludeTurn: () => {},
    ...over,
  } as unknown as ToolRunContext
}

/** One tool execution as a specific Session. */
export function sessionExecution(sessionId: string, over: Partial<ToolRunContext> = {}): ToolRunContext {
  return execution({ agent: { session: { id: sessionId } }, ...over } as Partial<ToolRunContext>)
}

/** Run the unified application tool for one Session. */
export async function runApplicationTool(
  hostTools: StubTools,
  sessionId: string,
  input: Record<string, unknown>,
): Promise<JsonValue> {
  const tool = hostTools.get(APPLICATIONS_TOOL)
  if (tool === undefined) throw new Error(`test host: no "${APPLICATIONS_TOOL}" tool is registered`)
  return await tool.execute(input, sessionExecution(sessionId)) as JsonValue
}

/**
 * The demo application: one AI-open operation (`echo`), one AI-confirmed
 * (`secret`), one closed (`hidden`), one that fails with a business code
 * (`boom`) and one that waits for its cancellation (`slow`).
 * @param id - the application id.
 * @param over - declaration overrides.
 * @returns the declaration.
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
        params: { text: { type: 'string', required: true } },
        result: { type: 'json' },
        exposure: { ai: 'open' },
        effect: 'read',
        execute: (args) => args,
      },
      secret: {
        description: 'reads something the user must approve',
        params: {},
        result: { type: 'json' },
        exposure: { ai: 'confirm' },
        execute: () => ({ secret: 42 }),
      },
      hidden: {
        description: 'the AI may not call this',
        params: {},
        result: { type: 'json' },
        execute: () => ({ hidden: true }),
      },
      closedRead: {
        description: 'a read whose exposure is closed',
        params: {},
        result: { type: 'json' },
        effect: 'read',
        execute: () => ({ closed: true }),
      },
      boom: {
        description: 'fails with a business code',
        params: {},
        result: { type: 'json' },
        exposure: { ai: 'open' },
        execute: () => { throw new AppError('stale-version', 'the note changed') },
      },
      slow: {
        description: 'waits for its cancellation signal',
        params: {},
        result: { type: 'json' },
        exposure: { ai: 'open' },
        execute: (_args, opCtx) => new Promise((_resolve, reject) => {
          const cancelled = (): void => {
            const error = new Error('the call was cancelled')
            error.name = 'AbortError'
            reject(error)
          }
          if (opCtx.signal.aborted) { cancelled(); return }
          opCtx.signal.addEventListener('abort', cancelled, { once: true })
        }),
      },
    },
    ...over,
  }
}

/** An AbortError as the platform raises it (the runtime maps it to `cancelled`). */
export function abortError(): Error {
  const error = new Error('cancelled from the test')
  error.name = 'AbortError'
  return error
}
