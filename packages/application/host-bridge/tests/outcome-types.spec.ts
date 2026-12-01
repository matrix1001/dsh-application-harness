import { describe, it } from 'vitest'
import type { CallOutcome as RuntimeCallOutcome } from '@matrix1001/dsh-application-harness-runtime'
import type { CallOutcome as WireCallOutcome } from '../src/types.ts'

describe('the wire call outcome', () => {
  it('matches the runtime outcome exactly (required result/error per status)', () => {
    // Type-level pin: a drift would make the wire looser or stricter than the
    // runtime, and the client would start defending against a shape the host
    // can never send (or miss one it can). Mutual assignability is exact here:
    // both unions carry the same five statuses and the same payloads.
    const wireAsRuntime: RuntimeCallOutcome = {} as WireCallOutcome
    const runtimeAsWire: WireCallOutcome = {} as RuntimeCallOutcome
    void wireAsRuntime
    void runtimeAsWire
  })
})
