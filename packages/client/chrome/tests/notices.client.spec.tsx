// @vitest-environment jsdom
/**
 * The floating notice stack and busy bar: an empty stack renders nothing, a
 * notice keeps its tone/live-region role, actions and the close control run,
 * and the stack caps itself at two with an exact remainder count. These are
 * the branches the coverage gate requires from the shared component.
 *
 * Both surfaces portal to the body (the page column is a query container that
 * would otherwise anchor their fixed positioning), so the queries below read
 * the document rather than the render container.
 */
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BusyBar, NoticeLayer, useNotice } from '../src/notices.tsx'

afterEach(cleanup)

/** The portalled element for one selector. */
function find(selector: string): Element | null {
  return document.querySelector(selector)
}

describe('NoticeLayer', () => {
  it('renders nothing for an empty stack', () => {
    render(<NoticeLayer items={[]} label="notices" />)
    expect(find('[data-notice-layer]')).toBeNull()
  })

  it('renders an info notice with an action, a close control and anchors', () => {
    const act = vi.fn()
    const close = vi.fn()
    render(
      <NoticeLayer
        label="notices"
        items={[{
          id: 'one', tone: 'info', text: 'a note',
          anchor: { 'data-test-notice': 'one' },
          actions: [{ label: 'Retry', anchor: { 'data-test-action': 'retry' }, onClick: act }],
          onDismiss: close, dismissLabel: 'Dismiss',
        }]}
      />,
    )
    const notice = find('[data-test-notice="one"]')!
    expect(notice.getAttribute('role')).toBe('status')
    expect(notice.textContent).toContain('a note')
    fireEvent.click(find('[data-test-action="retry"]')!)
    expect(act).toHaveBeenCalledTimes(1)
    fireEvent.click(find('[aria-label="Dismiss"]')!)
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('marks an error notice as an alert', () => {
    render(<NoticeLayer label="notices" items={[{ id: 'bad', tone: 'error', text: 'broke' }]} />)
    expect(find('[data-notice="bad"]')!.getAttribute('role')).toBe('alert')
  })

  it('shows the two newest and the exact remainder', () => {
    render(
      <NoticeLayer
        label="notices"
        items={[
          { id: 'a', text: 'a' },
          { id: 'b', text: 'b' },
          { id: 'c', text: 'c' },
        ]}
      />,
    )
    expect(find('[data-notice="a"]')).not.toBeNull()
    expect(find('[data-notice="b"]')).not.toBeNull()
    expect(find('[data-notice="c"]')).toBeNull()
    expect(find('[data-notice-layer]')!.textContent).toContain('+1')
  })
})

describe('BusyBar', () => {
  it('exposes an indeterminate progress bar with its accessible name', () => {
    render(<BusyBar label="Reading" />)
    const bar = find('[data-busy-bar]')!
    expect(bar.getAttribute('role')).toBe('progressbar')
    expect(bar.getAttribute('aria-label')).toBe('Reading')
  })
})

describe('useNotice', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('shows one notice and expires it after its lifetime', () => {
    const { result } = renderHook(() => useNotice(1000))
    act(() => { result.current.notify({ text: 'saved', anchor: { 'data-test-notice': 'saved' } }) })
    expect(result.current.notice?.text).toBe('saved')
    expect(result.current.notice?.anchor).toEqual({ 'data-test-notice': 'saved' })
    act(() => { vi.advanceTimersByTime(999) })
    expect(result.current.notice?.text).toBe('saved')
    act(() => { vi.advanceTimersByTime(1) })
    expect(result.current.notice).toBeUndefined()
  })

  it('replaces the current notice and ends its offer', () => {
    const expire = vi.fn()
    const { result } = renderHook(() => useNotice(5000))
    act(() => { result.current.notify({ text: 'undo', onExpire: expire }) })
    act(() => { result.current.notify({ text: 'saved' }) })
    expect(expire).toHaveBeenCalledTimes(1)
    expect(result.current.notice?.text).toBe('saved')
  })

  it('dismisses on demand and ends its offer', () => {
    const expire = vi.fn()
    const { result } = renderHook(() => useNotice())
    act(() => { result.current.notify({ text: 'undo', onExpire: expire }) })
    act(() => { result.current.dismiss() })
    expect(expire).toHaveBeenCalledTimes(1)
    expect(result.current.notice).toBeUndefined()
  })

  it('honours a per-notice duration over the default', () => {
    const { result } = renderHook(() => useNotice(1000))
    act(() => { result.current.notify({ text: 'undo', durationMs: 8000 }) })
    act(() => { vi.advanceTimersByTime(7999) })
    expect(result.current.notice?.text).toBe('undo')
    act(() => { vi.advanceTimersByTime(1) })
    expect(result.current.notice).toBeUndefined()
  })
})
