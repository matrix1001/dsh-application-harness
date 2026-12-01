// @vitest-environment jsdom
// The client capture: bounded pixel ratio, WebP with a PNG fallback, and a
// clear failure for an invisible page.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup } from '@testing-library/react'

const toCanvas = vi.fn()
vi.mock('html-to-image', () => ({ toCanvas: (...args: unknown[]) => toCanvas(...args) }))

import { capturePage } from '../src/client/screenshot.ts'

afterEach(() => { cleanup(); toCanvas.mockReset() })

function visible(width = 800, height = 600): HTMLElement {
  const element = document.createElement('div')
  element.getBoundingClientRect = () => ({ width, height, top: 0, left: 0, bottom: height, right: width, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
  return element
}

function canvas(webp: boolean): HTMLCanvasElement {
  return {
    width: 1600,
    height: 1200,
    toDataURL: (type: string) => {
      if (type === 'image/webp' && webp) return 'data:image/webp;base64,AAAA'
      if (type === 'image/webp') return 'data:image/png;base64,BBBB'
      return 'data:image/png;base64,BBBB'
    },
  } as unknown as HTMLCanvasElement
}

describe('capturePage', () => {
  it('returns WebP when the browser supports it and bounds the pixel ratio', async () => {
    toCanvas.mockResolvedValue(canvas(true))
    const captured = await capturePage(visible())
    expect(captured).toMatchObject({ mediaType: 'image/webp', width: 1600, height: 1200 })
    expect(toCanvas).toHaveBeenCalledWith(expect.any(HTMLElement), expect.objectContaining({ pixelRatio: 2 }))
  })

  it('falls back to PNG when WebP is unavailable', async () => {
    toCanvas.mockResolvedValue(canvas(false))
    const captured = await capturePage(visible())
    expect(captured).toMatchObject({ mediaType: 'image/png' })
    expect(captured.dataUrl).toContain('image/png')
  })

  it('uses white when the page background is transparent', async () => {
    toCanvas.mockResolvedValue(canvas(true))
    const spy = vi.spyOn(window, 'getComputedStyle').mockReturnValue({ backgroundColor: '' } as CSSStyleDeclaration)
    await capturePage(visible())
    expect(toCanvas).toHaveBeenCalledWith(expect.any(HTMLElement), expect.objectContaining({ backgroundColor: '#ffffff' }))
    spy.mockRestore()
  })

  it('refuses an element with no visible area', async () => {
    await expect(capturePage(visible(0, 0))).rejects.toThrow(/no visible area/u)
    expect(toCanvas).not.toHaveBeenCalled()
  })
})
