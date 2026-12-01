/**
 * The in-session confirmation route: a call the AI makes inside a running
 * session turn asks through the platform's User Approval service, so the
 * question lands in the session dialog the user is already in. A session
 * context without a live open turn has no channel and fails closed; a call with
 * no interaction context (host-side, anonymous, background) never parks. No
 * route may turn "nobody could answer" into an allow.
 */

import { describe, expect, it } from 'vitest'
import type { Session } from '@deepseek-ai/dsh-session'
import { demoApp, host, secretApp } from './harness.ts'
import type { ApprovalAsk } from './harness.ts'

/** The caller's session id; the fake registry resolves exactly this one. */
const SESSION_ID = 'session-1'
const SESSION_CONTEXT = { kind: 'session', sessionId: SESSION_ID } as const

/** A session whose platform turn projection reads as the given event types, oldest first. */
function sessionOf(...events: string[]): Session {
  let openTurnStartSeq: number | null = null
  events.forEach((type, seq) => {
    if (type === 'turn/start') openTurnStartSeq = seq
    else if (type === 'turn/end') openTurnStartSeq = null
  })
  return { id: SESSION_ID, seq: events.length, openTurnStartSeq } as unknown as Session
}

/** The fake approval service: every ask is recorded, and the scripted outcome answers it. */
function approvalAnswering(outcome: string | (() => Promise<string>), asks: ApprovalAsk[] = []) {
  return {
    asks,
    service: {
      request: async (request: ApprovalAsk): Promise<string> => {
        asks.push(request)
        return typeof outcome === 'function' ? await outcome() : outcome
      },
    },
  }
}

/**
 * The fake agent registry: the caller's session resolves to one live agent (or
 * none). `currentInitiator` is present only to prove the route does not use it.
 */
function agentsWith(session: Session | undefined) {
  return {
    currentInitiator: () => (session === undefined ? undefined : { session }),
    get: (id: unknown) => (session === undefined || String(id) !== SESSION_ID ? undefined : { session }),
    turnBoundaryOf: () => ({ openTurnStartSeq: (session as unknown as { openTurnStartSeq?: number | null } | undefined)?.openTurnStartSeq ?? null }),
  }
}

describe('the session approval route', () => {
  it('asks the platform approval service when a turn is open, and runs the call on allowed-once', async () => {
    const { asks, service } = approvalAnswering('allowed-once')
    // A real in-turn log: the turn is open and the newest event is not itself a
    // turn boundary (the check reads back past the events inside the turn).
    const session = sessionOf('turn/start', 'step/start', 'tool/call')
    const { runtime, bridge } = await host([secretApp()], { approval: service, agents: agentsWith(session) })

    await expect(runtime.call({ kind: 'ai', sessionId: SESSION_ID }, 'secret-app', 'secret', {}, undefined, undefined, undefined, SESSION_CONTEXT)).resolves.toMatchObject({
      status: 'success',
      result: { secret: 42 },
    })
    expect(asks).toHaveLength(1)
    expect(asks[0]!.agent).toEqual({ session })
    expect(asks[0]!.toolName).toBe('secret-app#secret')
    expect(asks[0]!.reason).toContain('secret-app#secret')
    expect(asks[0]!.signal).toBeInstanceOf(AbortSignal)
    // The question never reached the browser table: this session had a dialog.
    expect(bridge.pendingConfirmations()).toEqual([])
  })

  it('names the development binding and the daily data target in the question', async () => {
    const { asks, service } = approvalAnswering('allowed-once')
    const { runtime } = await host([secretApp()], { approval: service, agents: agentsWith(sessionOf('turn/start')) })
    await expect(runtime.call(
      { kind: 'ai', sessionId: SESSION_ID, developmentApp: 'secret-app' },
      'secret-app', 'secret', {}, undefined, undefined, undefined, SESSION_CONTEXT,
    )).resolves.toMatchObject({ status: 'success' })
    expect(asks).toHaveLength(1)
    const ask = asks[0]!
    // The same operation from an ordinary conversation must not look like a
    // write to the developer's daily data, so the question itself carries both
    // facts when the caller is a development Session.
    expect(ask.reason).toContain('development session asks to write secret-app#secret')
    expect(ask.displayReason?.zh).toContain('开发会话')
    expect(ask.displayReason?.zh).toContain('日常实例')
    expect(ask.displayReason?.zh).toContain('数据目标')
    expect(ask.displayReason?.en).toContain('Development session on the daily instance')
    expect(ask.displayReason?.en).toContain('Data target')
  })

  it('maps a rejection to denied', async () => {
    const { service } = approvalAnswering('rejected')
    const { runtime, bridge } = await host([secretApp()], { approval: service, agents: agentsWith(sessionOf('turn/start')) })

    await expect(runtime.call({ kind: 'ai', sessionId: SESSION_ID }, 'secret-app', 'secret', {}, undefined, undefined, undefined, SESSION_CONTEXT)).resolves.toMatchObject({
      status: 'rejected', error: { code: 'platform.denied' },
    })
    expect(bridge.pendingConfirmations()).toEqual([])
  })

  it('maps a withdrawn question to a rejection, never to a grant', async () => {
    const { service } = approvalAnswering('cancelled')
    const { runtime, bridge } = await host([secretApp()], { approval: service, agents: agentsWith(sessionOf('turn/start')) })

    await expect(runtime.call({ kind: 'ai', sessionId: SESSION_ID }, 'secret-app', 'secret', {}, undefined, undefined, undefined, SESSION_CONTEXT)).resolves.toMatchObject({
      status: 'rejected', error: { code: 'platform.confirmation-unavailable' },
    })
    expect(bridge.pendingConfirmations()).toEqual([])
  })

  it('fails closed on an unavailable answerer: the call does not run and does not fall back', async () => {
    const { service } = approvalAnswering('unavailable')
    const { runtime, bridge } = await host([secretApp()], { approval: service, agents: agentsWith(sessionOf('turn/start')) })

    await expect(runtime.call({ kind: 'ai', sessionId: SESSION_ID }, 'secret-app', 'secret', {}, undefined, undefined, undefined, SESSION_CONTEXT)).resolves.toMatchObject({
      status: 'rejected', error: { code: 'platform.confirmation-unavailable' },
    })
    // A route that could not deliver the question does not hand it to a second
    // one behind the user's back.
    expect(bridge.pendingConfirmations()).toEqual([])
  })

  it('fails closed when the approval service throws, and reports it', async () => {
    const { ctx, runtime, bridge } = await host([secretApp()], {
      approval: { request: () => Promise.reject(new Error('no audit sink')) },
      agents: agentsWith(sessionOf('turn/start')),
    })
    const warned: string[] = []
    ctx.logger.warn = ((...args: unknown[]) => { warned.push(args.map(String).join(' ')) }) as typeof ctx.logger.warn

    await expect(runtime.call({ kind: 'ai', sessionId: SESSION_ID }, 'secret-app', 'secret', {}, undefined, undefined, undefined, SESSION_CONTEXT)).resolves.toMatchObject({
      status: 'rejected', error: { code: 'platform.confirmation-unavailable' },
    })
    expect(bridge.pendingConfirmations()).toEqual([])
    expect(warned.join(' ')).toContain('could not be asked: Error: no audit sink')
  })

  it('fails closed when the session has no open turn', async () => {
    const { asks, service } = approvalAnswering('allowed-once')
    const { runtime, bridge } = await host([secretApp()], {
      approval: service,
      agents: agentsWith(sessionOf('turn/start', 'turn/end')),
    })

    await expect(runtime.call({ kind: 'ai', sessionId: SESSION_ID }, 'secret-app', 'secret', {}, undefined, undefined, undefined, SESSION_CONTEXT))
      .resolves.toMatchObject({ status: 'rejected', error: { code: 'platform.confirmation-unavailable' } })
    expect(asks).toEqual([])
    expect(bridge.pendingConfirmations()).toEqual([])
  })

  it('fails closed for an agent whose session has no events yet', async () => {
    const { asks, service } = approvalAnswering('allowed-once')
    const { runtime, bridge } = await host([secretApp()], { approval: service, agents: agentsWith(sessionOf()) })

    await expect(runtime.call({ kind: 'ai', sessionId: SESSION_ID }, 'secret-app', 'secret', {}, undefined, undefined, undefined, SESSION_CONTEXT))
      .resolves.toMatchObject({ status: 'rejected', error: { code: 'platform.confirmation-unavailable' } })
    expect(asks).toEqual([])
    expect(bridge.pendingConfirmations()).toEqual([])
  })

  it('does not borrow an ambient initiator for an anonymous AI call', async () => {
    const { asks, service } = approvalAnswering('allowed-once')
    // The ambient chain has an agent with an open turn, but the call carries no
    // interaction: it has no channel and must not borrow that agent's dialog.
    const { runtime, bridge } = await host([secretApp()], { approval: service, agents: agentsWith(sessionOf('turn/start')) })

    await expect(runtime.call({ kind: 'ai' }, 'secret-app', 'secret', {}))
      .resolves.toMatchObject({ status: 'rejected', error: { code: 'platform.confirmation-unavailable' } })
    expect(asks).toEqual([])
    expect(bridge.pendingConfirmations()).toEqual([])
  })

  it('fails closed when no live agent has the caller\'s session', async () => {
    const { asks, service } = approvalAnswering('allowed-once')
    const { runtime, bridge } = await host([secretApp()], { approval: service, agents: agentsWith(undefined) })

    await expect(runtime.call({ kind: 'ai', sessionId: SESSION_ID }, 'secret-app', 'secret', {}, undefined, undefined, undefined, SESSION_CONTEXT))
      .resolves.toMatchObject({ status: 'rejected', error: { code: 'platform.confirmation-unavailable' } })
    expect(asks).toEqual([])
    expect(bridge.pendingConfirmations()).toEqual([])
  })

  it('fails closed for host-initiated and background peer calls', async () => {
    const { asks, service } = approvalAnswering('allowed-once')
    const target = {
      ...demoApp('target'),
      ops: {
        secret: {
          description: 'needs consent',
          params: {},
          result: { type: 'json' as const },
          exposure: { peers: 'confirm' as const },
          execute: () => ({ secret: 42 }),
        },
      },
    }
    const caller = demoApp('caller', { calls: ['target'] })
    const { runtime, bridge } = await host([caller, target], { approval: service, agents: agentsWith(sessionOf('turn/start')) })

    // No interaction context: neither the ambient turn nor a browser table can answer it.
    await expect(runtime.call({ kind: 'app', appId: 'caller' }, 'target', 'secret', {}))
      .resolves.toMatchObject({ status: 'rejected', error: { code: 'platform.confirmation-unavailable' } })
    await expect(runtime.call({ kind: 'background', appId: 'caller' }, 'target', 'secret', {}))
      .resolves.toMatchObject({ status: 'rejected', error: { code: 'platform.confirmation-unavailable' } })
    expect(asks).toEqual([])
    expect(bridge.pendingConfirmations()).toEqual([])
  })

  it('fails closed when no approval service is mounted', async () => {
    const { runtime, bridge } = await host([secretApp()], { agents: agentsWith(sessionOf('turn/start')) })

    await expect(runtime.call({ kind: 'ai', sessionId: SESSION_ID }, 'secret-app', 'secret', {}, undefined, undefined, undefined, SESSION_CONTEXT))
      .resolves.toMatchObject({ status: 'rejected', error: { code: 'platform.confirmation-unavailable' } })
    expect(bridge.pendingConfirmations()).toEqual([])
  })

  it('falls back to the browser table when neither platform service is mounted', async () => {
    const { runtime, bridge } = await host([secretApp()])

    await expect(runtime.call({ kind: 'ai', sessionId: SESSION_ID }, 'secret-app', 'secret', {}, undefined, undefined, undefined, SESSION_CONTEXT))
      .resolves.toMatchObject({ status: 'rejected', error: { code: 'platform.confirmation-unavailable' } })
    expect(bridge.pendingConfirmations()).toEqual([])
  })
})

describe('peer calls inherit the source interaction context', () => {
  it('asks a synchronous A to B confirmation in the source session dialog', async () => {
    const { asks, service } = approvalAnswering('allowed-once')
    const session = sessionOf('turn/start', 'step/start')
    const target = demoApp('target')
    const source = demoApp('source')
    const { runtime, bridge } = await host([
      { ...target, ops: { echo: { ...target.ops.echo!, exposure: { peers: 'confirm' } } } },
      {
        ...source,
        calls: ['target'],
        ops: {
          relay: {
            description: 'relay to target',
            params: {},
            result: { type: 'json' },
            exposure: { ai: 'open' },
            execute: async (_args, ctx) => {
              const outcome = await ctx.call('target', 'echo', { text: 'peer' })
              return { status: outcome.status }
            },
          },
        },
      },
    ], { approval: service, agents: agentsWith(session) })

    await expect(runtime.call({ kind: 'ai', sessionId: SESSION_ID }, 'source', 'relay', {}, undefined, undefined, undefined, SESSION_CONTEXT)).resolves.toMatchObject({
      status: 'success',
      result: { status: 'success' },
    })
    expect(asks).toHaveLength(1)
    expect(asks[0]!.toolName).toBe('target#echo')
    expect(bridge.pendingConfirmations()).toEqual([])
  })
})
