/**
 * Page-level Escape ownership: a page's own layer (a reader, a detail) handles
 * Escape only when the shell has not covered the page, and only when no
 * portalled modal, menu or focused field owns the key first.
 *
 * The shell signals "covered" by putting the page surface in the `inert`
 * subtree, so the page does not need a new prop to know a dock or management
 * page is above it.
 * @module
 */

import { useEffect, useRef, type RefObject } from 'react'

/**
 * Close one page-level layer with Escape when it is the active, uncovered top
 * layer.
 * @param active - whether the page layer is open.
 * @param root - the page root; an `[inert]` ancestor means the shell covers it.
 * @param onEscape - the layer's close action.
 */
export function usePageEscape(active: boolean, root: RefObject<HTMLElement | null>, onEscape: () => void): void {
  const onEscapeRef = useRef(onEscape)
  onEscapeRef.current = onEscape

  useEffect(() => {
    if (!active) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
      if (root.current === null || root.current.closest('[inert]') !== null) return
      const target = event.target
      if (target instanceof HTMLElement) {
        if (target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return
      }
      if (document.querySelector('[role="dialog"]') !== null || document.querySelector('[role="menu"]') !== null) return
      event.preventDefault()
      onEscapeRef.current()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [active, root])
}
