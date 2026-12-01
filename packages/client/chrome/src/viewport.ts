/**
 * Reporting the page's own view to the shell: the key names the view and
 * `ready` says whether the page has settled. The shell binds its surface
 * scroll memory to the key, so coming back to an application lands where the
 * human left it.
 *
 * A page that never reports is simply not remembered; the call is safe in an
 * embedded or standalone render where the shell did not supply the face.
 * @module
 */

import { useEffect } from 'react'

/** The viewport report face the shell hands one application page. */
export interface ViewportReportFace {
  /** Record one view; returns the disposer that clears this report. */
  report(input: { readonly key: string; readonly ready: boolean }): () => void
}

/**
 * Report one page view while it is on screen.
 * @param viewport - the shell's report face (absent outside the shell).
 * @param key - the view's stable identity (an application-specific key, not a
 *   transient filter or search value, unless the page itself is a new view).
 * @param ready - whether the view has settled enough to restore a scroll
 *   position into; a false report keeps the old position for this key.
 */
export function useViewportReport(viewport: ViewportReportFace | undefined, key: string, ready = true): void {
  useEffect(() => {
    if (viewport === undefined) return undefined
    return viewport.report({ key, ready })
  }, [viewport, key, ready])
}
