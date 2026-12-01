// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useViewportReport } from '../src/viewport.ts'

afterEach(cleanup)

describe('useViewportReport', () => {
  it('reports the current key and readiness and clears the replaced report', () => {
    const clearFirst = vi.fn()
    const clearSecond = vi.fn()
    const report = vi.fn()
      .mockReturnValueOnce(clearFirst)
      .mockReturnValueOnce(clearSecond)
    const { rerender, unmount } = renderHook(
      ({ ready }: { ready: boolean }) => useViewportReport({ report }, 'notes', ready),
      { initialProps: { ready: false } },
    )
    expect(report).toHaveBeenNthCalledWith(1, { key: 'notes', ready: false })
    rerender({ ready: true })
    expect(clearFirst).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenNthCalledWith(2, { key: 'notes', ready: true })
    unmount()
    expect(clearSecond).toHaveBeenCalledTimes(1)
  })

  it('does nothing without a shell face', () => {
    const { unmount } = renderHook(() => useViewportReport(undefined, 'home', true))
    expect(unmount).toBeTypeOf('function')
  })
})
