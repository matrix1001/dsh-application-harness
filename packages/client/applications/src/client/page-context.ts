/**
 * The page-context store: what the page currently on screen is showing, in the
 * page's own words, for the reference source (`page-source.ts`) to offer as a
 * chip.
 *
 * Deliberately a plain object, not a Cordis service: the shell's panel renders
 * views with the face this store mints, no other plugin reads it, and a
 * Context-free store is what lets the rules below be exercised as a plain
 * object in tests.
 *
 * The three rules the store enforces:
 *
 * - **owner-stamped** — a report names the application whose page made it, so a
 *   view can only ever speak for the page the shell rendered for it;
 * - **newest wins** — a page that reports again (a selection moved) replaces
 *   its previous context in one step rather than accumulating;
 * - **cleanup is exact** — the disposer a report returns clears only that
 *   report: a disposer that lost the race (the page reported again, another
 *   page took over) is a no-op, so React's cleanup-after-update ordering can
 *   never blank a newer context.
 * @module @matrix1001/dsh-application-harness-client-applications/client/page-context
 */

import type { PageContext, PageContextInput, PageContextService } from './contract.ts'

/** One record reference compares as its four wire fields. */
function sameRecord(left: PageContextInput['record'], right: PageContextInput['record']): boolean {
  if (left === undefined || right === undefined) return left === right
  return left.appId === right.appId && left.kind === right.kind && left.id === right.id && left.label === right.label
}

/** Two reports are the same context when every field the page can change agrees. */
function sameContext(left: PageContext, right: PageContext): boolean {
  if (left.appId !== right.appId
    || left.label !== right.label
    || left.selectionNote !== right.selectionNote
    || left.view !== right.view
    || left.draftId !== right.draftId
    || left.dirty !== right.dirty) return false
  if (!sameRecord(left.record, right.record)) return false
  const leftSelection = left.selection
  const rightSelection = right.selection
  if (leftSelection === undefined || rightSelection === undefined) {
    if (leftSelection !== rightSelection) return false
  } else {
    if (leftSelection.length !== rightSelection.length) return false
    for (let index = 0; index < leftSelection.length; index += 1) {
      if (!sameRecord(leftSelection[index], rightSelection[index])) return false
    }
  }
  const leftRange = left.visibleRange
  const rightRange = right.visibleRange
  if (leftRange === undefined || rightRange === undefined) {
    if (leftRange !== rightRange) return false
  } else if (leftRange.from !== rightRange.from || leftRange.to !== rightRange.to) return false
  const leftFilters = left.filters
  const rightFilters = right.filters
  if (leftFilters === undefined || rightFilters === undefined) return leftFilters === rightFilters
  const leftKeys = Object.keys(leftFilters)
  const rightKeys = Object.keys(rightFilters)
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every(key => Object.hasOwn(rightFilters, key) && leftFilters[key] === rightFilters[key])
}

/**
 * Create one store.
 * @returns the service face; the plugin owns the instance for its own fiber's lifetime.
 */
export function createPageContext(): PageContextService {
  let current: PageContext | undefined
  let reportSeq = 0
  const listeners = new Set<() => void>()
  const changed = (): void => { for (const listener of listeners) listener() }
  return {
    current: () => current,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    report(appId, input: PageContextInput) {
      reportSeq += 1
      const generation = reportSeq
      const next = { appId, ...input }
      // A page that reports the same context again (a keystroke that changes
      // the body, a re-render) keeps the same store value: notifying would
      // re-render every consumer of the context for no change. The newest
      // report still owns the cleanup, so React's dispose-after-update order
      // cannot clear a context an older report already replaced.
      if (current === undefined || !sameContext(current, next)) {
        current = next
        changed()
      }
      return () => {
        if (generation === reportSeq) {
          current = undefined
          changed()
        }
      }
    },
  }
}
