// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { useRef, type ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePageEscape } from '../src/page-escape.ts'

afterEach(cleanup)

function Harness({ active = true, inert = false, onEscape }: { active?: boolean; inert?: boolean; onEscape: () => void }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  usePageEscape(active, ref, onEscape)
  return (
    <div ref={ref} data-page-root {...(inert ? { inert: true } : {})}>
      <input data-field aria-label="field" />
    </div>
  )
}

describe('usePageEscape', () => {
  it('closes an active, uncovered page layer', () => {
    const onEscape = vi.fn()
    render(<Harness onEscape={onEscape} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onEscape).toHaveBeenCalledTimes(1)
  })

  it('ignores a page the shell covers with inert', () => {
    const onEscape = vi.fn()
    render(<Harness inert onEscape={onEscape} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onEscape).not.toHaveBeenCalled()
  })

  it('lets a focused field and a portalled dialog own Escape', () => {
    const onEscape = vi.fn()
    const view = render(<Harness onEscape={onEscape} />)
    fireEvent.keyDown(view.container.querySelector('[data-field]')!, { key: 'Escape' })
    expect(onEscape).not.toHaveBeenCalled()
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.append(dialog)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onEscape).not.toHaveBeenCalled()
    dialog.remove()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onEscape).toHaveBeenCalledTimes(1)
  })

  it('does nothing while the layer is inactive', () => {
    const onEscape = vi.fn()
    render(<Harness active={false} onEscape={onEscape} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onEscape).not.toHaveBeenCalled()
  })
})
