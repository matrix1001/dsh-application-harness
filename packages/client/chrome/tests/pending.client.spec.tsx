// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CallOutcome } from '@matrix1001/dsh-application-harness-host-bridge/client'
import { usePendingCalls } from '../src/pending.ts'

afterEach(cleanup)

function ok(value: unknown): CallOutcome {
  return { callId: 'call', status: 'success', result: value as never }
}

describe('usePendingCalls', () => {
  it('mints the request id, tracks the key and cancels the current call', async () => {
    let settle: (outcome: CallOutcome) => void = () => undefined
    const call = vi.fn((_op: string, _args: unknown, _id?: string) => new Promise<CallOutcome>((resolve) => { settle = resolve }))
    const cancel = vi.fn()
    const { result } = renderHook(() => usePendingCalls(call, cancel))
    let pendingCall!: Promise<CallOutcome>
    act(() => { pendingCall = result.current.run('briefing', 'briefing', { language: 'zh' }) })
    expect(result.current.pending('briefing')).toBe(true)
    const id = call.mock.calls[0]?.[2]
    expect(typeof id).toBe('string')
    result.current.cancel('briefing')
    expect(cancel).toHaveBeenCalledWith(id)
    await act(async () => { settle(ok({ done: true })); await pendingCall })
    expect(result.current.pending('briefing')).toBe(false)
  })

  it('keeps keys independent and ignores unknown keys', async () => {
    const resolveFirst: Array<(outcome: CallOutcome) => void> = []
    const call = vi.fn((_op: string, _args: unknown, _id?: string) => new Promise<CallOutcome>((resolve) => { resolveFirst.push(resolve) }))
    const cancel = vi.fn()
    const { result } = renderHook(() => usePendingCalls(call, cancel))
    let first!: Promise<CallOutcome>
    let second!: Promise<CallOutcome>
    act(() => {
      first = result.current.run('a', 'op-a', {})
      second = result.current.run('b', 'op-b', {})
    })
    expect(result.current.pending('a')).toBe(true)
    expect(result.current.pending('b')).toBe(true)
    result.current.cancel('missing')
    expect(cancel).not.toHaveBeenCalled()
    await act(async () => { resolveFirst[0]?.(ok(1)); await first })
    expect(result.current.pending('a')).toBe(false)
    expect(result.current.pending('b')).toBe(true)
    await act(async () => { resolveFirst[1]?.(ok(2)); await second })
    expect(result.current.pending('b')).toBe(false)
  })
})
