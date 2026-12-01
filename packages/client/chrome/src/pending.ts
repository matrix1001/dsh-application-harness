/**
 * Page-owned in-flight calls: the page names the KEY it needs (a file, a save,
 * a briefing), this hook mints the requestId that key is running with, and
 * `cancel(key)` asks the shell to stop exactly that call.
 *
 * The shell already lets a page cancel by requestId, but a page that omits the
 * id cannot know the one the shell minted. This keeps the id and the page's
 * control key together without adding anything to the application contract.
 * @module
 */

import { useCallback, useMemo, useRef, useState } from 'react'
import type { CallOutcome, JsonValue } from '@matrix1001/dsh-application-harness-host-bridge/client'

/** One application's call face, as pages receive it. */
export interface PendingCallFace {
  (op: string, args: JsonValue, requestId?: string): Promise<CallOutcome>
}

/** One page's keyed calls. */
export interface PendingCalls {
  /** Whether the call under this page key is running. */
  pending(key: string): boolean
  /** Run one call under a page key; the requestId is minted here. */
  run(key: string, op: string, args: JsonValue): Promise<CallOutcome>
  /** Ask the shell to cancel the call currently under this page key. */
  cancel(key: string): void
}

let callSeq = 0

/**
 * Track page-keyed calls and their request ids.
 * @param call - the shell's call face for this page.
 * @param cancel - the shell's cancel face for this page.
 * @returns the keyed runner, pending reader and cancel action.
 */
export function usePendingCalls(call: PendingCallFace, cancel: (requestId: string) => void): PendingCalls {
  const [running, setRunning] = useState<ReadonlySet<string>>(() => new Set())
  const ids = useRef(new Map<string, string>())
  const callRef = useRef(call)
  callRef.current = call
  const cancelRef = useRef(cancel)
  cancelRef.current = cancel

  const run = useCallback(async (key: string, op: string, args: JsonValue): Promise<CallOutcome> => {
    const id = `page-call-${String(++callSeq)}`
    ids.current.set(key, id)
    setRunning(current => {
      if (current.has(key)) return current
      const next = new Set(current)
      next.add(key)
      return next
    })
    try {
      return await callRef.current(op, args, id)
    } finally {
      if (ids.current.get(key) === id) {
        ids.current.delete(key)
        setRunning(current => {
          if (!current.has(key)) return current
          const next = new Set(current)
          next.delete(key)
          return next
        })
      }
    }
  }, [])

  const cancelKey = useCallback((key: string): void => {
    const id = ids.current.get(key)
    if (id !== undefined) cancelRef.current(id)
  }, [])

  const pending = useCallback((key: string): boolean => running.has(key), [running])

  return useMemo(() => ({ pending, run, cancel: cancelKey }), [pending, run, cancelKey])
}
