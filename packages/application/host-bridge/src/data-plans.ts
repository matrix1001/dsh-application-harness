/**
 * The short-lived import/restore preview plans: one token per preview, a TTL,
 * bounded retention, and a per-request replay slot so a retried commit returns
 * the first answer instead of writing twice.
 * @module
 */

import type { AppDataImportPreview, AppDataImportResult, AppDataRestorePreview, AppDataRestoreResult } from './types.ts'
import { randomUUID } from 'node:crypto'

/** How long an import/restore preview plan stays committable. */
const DATA_PLAN_TTL_MS = 5 * 60 * 1000
/** Bound the plan table; an old preview is cheap to recreate. */
const DATA_PLAN_LIMIT = 50

/** Which operation a plan commits. */
export type DataPlanKind = 'import' | 'restore'

/** One committed result, replayed for the same request id. */
export type DataPlanResult = AppDataImportResult | AppDataRestoreResult

/** One preview plan. */
export interface DataPlanEntry {
  readonly kind: DataPlanKind
  readonly appId: string
  readonly payload: { readonly json?: string; readonly backupPath?: string }
  /** Fingerprint the preview was computed from; the commit refuses a changed base. */
  readonly baseRevision: string
  readonly expiresAt: number
  used: boolean
  /** requestId → result, so a retry returns the first committed answer. */
  readonly results: Map<string, DataPlanResult>
}

/** The plan table; the bridge owns its lifetime, this class owns its invariants. */
export class DataPlanStore {
  private readonly plans = new Map<string, DataPlanEntry>()

  /**
   * Store a preview's plan.
   * @param kind - the committing operation.
   * @param appId - the application the plan is scoped to.
   * @param payload - the exact commit payload (JSON text or backup path).
   * @param baseRevision - the preview fingerprint.
   * @param preview - the preview body to attach the token to.
   * @returns the token fields the caller spreads into the preview.
   */
  attach<T extends AppDataImportPreview | AppDataRestorePreview>(
    kind: DataPlanKind,
    appId: string,
    payload: DataPlanEntry['payload'],
    baseRevision: string,
    preview: Omit<T, 'planId' | 'expiresAt'>,
  ): T {
    this.prune()
    const id = `plan_${randomUUID()}`
    const expiresAt = Date.now() + DATA_PLAN_TTL_MS
    this.plans.set(id, { kind, appId, payload, baseRevision, expiresAt, used: false, results: new Map() })
    while (this.plans.size > DATA_PLAN_LIMIT) {
      const oldest = this.plans.keys().next().value
      /* v8 ignore next -- a non-empty map always yields a key */
      if (oldest === undefined) break
      this.plans.delete(oldest)
    }
    return { ...preview, planId: id, expiresAt } as T
  }

  /**
   * Take a committable plan, or replay the result of the same requestId.
   * @param planId - the preview token.
   * @param kind - the operation being committed.
   * @param appId - the application the plan must belong to.
   * @param requestId - the caller's retry identity.
   * @returns the plan and an optional replay.
   */
  take(planId: string, kind: DataPlanKind, appId: string, requestId: string | undefined): { plan: DataPlanEntry; replay?: DataPlanResult } {
    this.prune()
    const plan = this.plans.get(planId)
    if (plan === undefined) throw new Error('the data plan is missing or expired; preview again')
    if (plan.kind !== kind || plan.appId !== appId) throw new Error('the data plan belongs to a different application or operation')
    if (requestId === undefined || requestId === '') throw new Error('committing a data plan requires a request id')
    if (plan.used) {
      const result = plan.results.get(requestId)
      if (result !== undefined) return { plan, replay: result }
      throw new Error('the data plan was already committed with a different request id; preview again')
    }
    return { plan }
  }

  /** Record a committed plan's result for idempotent retries. */
  complete(plan: DataPlanEntry, requestId: string, result: DataPlanResult): void {
    plan.used = true
    plan.results.set(requestId, result)
  }

  /** Drop a plan explicitly (the data page's cancel path). */
  discard(planId: string): boolean {
    return this.plans.delete(planId)
  }

  /** Drop expired plans; called before using/creating one. */
  prune(): void {
    const now = Date.now()
    for (const [id, plan] of this.plans) if (now > plan.expiresAt) this.plans.delete(id)
  }
}
