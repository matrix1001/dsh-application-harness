// @vitest-environment jsdom
/**
 * The development-session dialog: the source root comes from the host and is
 * not editable, a missing root disables creation, and both the archive and
 * create failures stay visible instead of closing the dialog.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactElement } from 'react'
import { DevelopmentDialog } from '../src/client/DevelopmentDialog.tsx'

afterEach(() => { cleanup() })

const t = ((key: string) => key) as never
const sessions = [{ appId: 'notes', sessionId: 's-dev' }]

function dialog(overrides: Partial<Parameters<typeof DevelopmentDialog>[0]> = {}): ReactElement {
  return (
    <DevelopmentDialog
      appId="notes"
      appName="笔记"
      onClose={() => {}}
      create={vi.fn(async () => 's-new')}
      sessions={sessions}
      openSession={() => {}}
      sourceRoot={async () => '/src/notes'}
      archive={vi.fn(async () => {})}
      t={t}
      {...overrides}
    />
  )
}

function archiveButton(): HTMLElement {
  const button = document.querySelector('[data-develop-archive="s-dev"]')
  if (!(button instanceof HTMLElement)) throw new Error('no archive button')
  return button
}

describe('the development dialog source root', () => {
  it('shows the root the host derived and creates the Session there', async () => {
    const create = vi.fn(async () => 's-new')
    render(dialog({ create }))
    await waitFor(() => {
      expect(document.querySelector('[data-develop-source]')?.textContent).toContain('/src/notes')
    })
    fireEvent.click(document.querySelector('[data-develop-submit]')!)
    await waitFor(() => { expect(create).toHaveBeenCalledWith('notes') })
    await waitFor(() => { expect(document.querySelector('[data-develop-created]')).not.toBeNull() })
  })

  it('disables creation and explains a missing source root', async () => {
    const create = vi.fn(async () => 's-new')
    render(dialog({ create, sourceRoot: async () => undefined }))
    await waitFor(() => { expect(document.querySelector('[data-develop-no-source]')).not.toBeNull() })
    const submit = document.querySelector('[data-develop-submit]')
    expect((submit as HTMLButtonElement).disabled).toBe(true)
    expect(create).not.toHaveBeenCalled()
  })

  it('treats a failed lookup as a missing source root', async () => {
    render(dialog({ sourceRoot: async () => { throw new Error('host offline') } }))
    await waitFor(() => { expect(document.querySelector('[data-develop-no-source]')).not.toBeNull() })
  })

  it('shows a create failure as text and keeps the dialog', async () => {
    render(dialog({ create: vi.fn(async () => { throw new Error('the host refused the binding') }) }))
    await waitFor(() => { expect(document.querySelector('[data-develop-source]')).not.toBeNull() })
    fireEvent.click(document.querySelector('[data-develop-submit]')!)
    await waitFor(() => {
      expect(document.querySelector('[role="alert"]')?.textContent).toContain('refused the binding')
    })
    expect(document.querySelector('[data-develop-dialog]')).not.toBeNull()
  })
})

describe('the development dialog archive action', () => {
  it('archives the Session and removes the row from the list', async () => {
    const archive = vi.fn(async () => {})
    render(dialog({ archive }))
    fireEvent.click(archiveButton())
    await waitFor(() => { expect(archive).toHaveBeenCalledWith('s-dev') })
    await waitFor(() => { expect(document.querySelector('[data-develop-existing-session="s-dev"]')).toBeNull() })
  })

  it('keeps the row and shows the failure when archiving fails', async () => {
    const archive = vi.fn(async () => { throw new Error('the host could not archive the development Session') })
    render(dialog({ archive }))
    fireEvent.click(archiveButton())
    await waitFor(() => {
      expect(document.querySelector('[role="alert"]')?.textContent).toContain('could not archive')
    })
    expect(document.querySelector('[data-develop-existing-session="s-dev"]')).not.toBeNull()
  })

  it('shows a non-Error rejection as text', async () => {
    const archive = vi.fn(async () => { throw 'host offline' })
    render(dialog({ archive }))
    fireEvent.click(archiveButton())
    await waitFor(() => {
      expect(document.querySelector('[role="alert"]')?.textContent).toBe('host offline')
    })
  })
})
