// @vitest-environment jsdom
/**
 * The page-bound confirmation dialog: one question rendered over the page it
 * belongs to, answered here or withdrawn without running the call.
 */
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { PendingConfirmation } from '@matrix1001/dsh-application-harness-host-bridge/client'
import { PageConfirmation } from '../src/client/PageConfirmation.tsx'

const t = ((key: string): string => key) as TranslateNS<'applications'>

const request: PendingConfirmation = {
  id: 'confirmation-1',
  caller: { kind: 'app', appId: 'inbox' },
  capability: 'todo#createTask',
  reason: 'inbox asks to create a task',
  preview: { effect: 'write', args: '{"title":"Buy milk"}' },
  interaction: { kind: 'page', clientId: 'peer-1', pageId: 'page-1' },
  at: '2026-01-01T00:00:00.000Z',
}

afterEach(cleanup)

describe('PageConfirmation', () => {
  it('renders the sentence and the bounded preview, then allows once', async () => {
    const answer = vi.fn(async () => true)
    const view = render(
      <PageConfirmation request={request} answer={answer} cancel={vi.fn(async () => true)} sentence={() => 'inbox asks to create a task'} t={t} />,
    )
    expect(view.container.ownerDocument.body.querySelector('[data-app-confirmation]')).not.toBeNull()
    expect(view.getByText('inbox asks to create a task')).toBeDefined()
    expect(view.getByText(/Buy milk/u)).toBeDefined()
    fireEvent.click(view.container.ownerDocument.body.querySelector('[data-app-confirm-allow]')!)
    await waitFor(() => { expect(answer).toHaveBeenCalledWith('confirmation-1', 'allowed-once') })
  })

  it('denies and withdraws through their own actions', async () => {
    const answer = vi.fn(async () => true)
    const cancel = vi.fn(async () => true)
    const view = render(
      <PageConfirmation request={request} answer={answer} cancel={cancel} sentence={() => 'sentence'} t={t} />,
    )
    fireEvent.click(view.container.ownerDocument.body.querySelector('[data-app-confirm-deny]')!)
    await waitFor(() => { expect(answer).toHaveBeenCalledWith('confirmation-1', 'denied') })
    fireEvent.click(view.container.ownerDocument.body.querySelector('[data-app-confirm-cancel]')!)
    await waitFor(() => { expect(cancel).toHaveBeenCalledWith('confirmation-1') })
  })

  it('reports a refused answer without closing the question', async () => {
    const view = render(
      <PageConfirmation request={request} answer={vi.fn(async () => false)} cancel={vi.fn(async () => true)} sentence={() => 'sentence'} t={t} />,
    )
    fireEvent.click(view.container.ownerDocument.body.querySelector('[data-app-confirm-allow]')!)
    await waitFor(() => { expect(view.container.ownerDocument.body.querySelector('[data-app-confirm-error]')).not.toBeNull() })
    expect(view.container.ownerDocument.body.querySelector('[data-app-confirmation]')).not.toBeNull()
  })
})
