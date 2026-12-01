// @vitest-environment jsdom
// The area settings page: it loads the host value, saves a directory, restores
// the default and flips the screenshot switch, and shows a failure instead of
// pretending the write happened.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { AreaSettings, type AreaSettingsRemote, type AreaSettingsValue } from '../src/client/AreaSettings.tsx'

afterEach(() => { cleanup() })

const t = ((key: string) => key) as never
const value: AreaSettingsValue = { conversationWorkspace: '/tmp/conversation', screenshot: 'allow' }

function remote(over: Partial<AreaSettingsRemote> = {}): AreaSettingsRemote {
  return {
    load: vi.fn(async () => value),
    setConversationWorkspace: vi.fn(async (path: string | null) => ({ ...value, conversationWorkspace: path ?? '/tmp/default' })),
    setScreenshotAllowed: vi.fn(async (allowed: boolean) => ({ ...value, screenshot: allowed ? 'allow' as const : 'forbid' as const })),
    ...over,
  }
}

describe('the area settings page', () => {
  it('loads the host value into the directory field', async () => {
    render(<AreaSettings remote={remote()} t={t} />)
    await waitFor(() => {
      expect((document.querySelector('[data-area-conversation-path]') as HTMLInputElement).value).toBe('/tmp/conversation')
    })
    expect((document.querySelector('[data-area-screenshot-toggle]') as HTMLInputElement).checked).toBe(true)
  })

  it('saves a directory and restores the default', async () => {
    const host = remote()
    render(<AreaSettings remote={host} t={t} />)
    const input = document.querySelector('[data-area-conversation-path]') as HTMLInputElement
    await waitFor(() => { expect(input.value).toBe('/tmp/conversation') })
    fireEvent.change(input, { target: { value: '/tmp/other' } })
    fireEvent.click(document.querySelector('[data-area-conversation-save]')!)
    await waitFor(() => { expect(host.setConversationWorkspace).toHaveBeenCalledWith('/tmp/other') })
    fireEvent.click(document.querySelector('[data-area-conversation-reset]')!)
    await waitFor(() => { expect(host.setConversationWorkspace).toHaveBeenCalledWith(null) })
  })

  it('flips the screenshot switch', async () => {
    const host = remote()
    render(<AreaSettings remote={host} t={t} />)
    await waitFor(() => { expect((document.querySelector('[data-area-screenshot-toggle]') as HTMLInputElement).checked).toBe(true) })
    fireEvent.click(document.querySelector('[data-area-screenshot-toggle]')!)
    await waitFor(() => { expect(host.setScreenshotAllowed).toHaveBeenCalledWith(false) })
  })

  it('shows the host problem notice', async () => {
    render(<AreaSettings remote={remote({ load: async () => ({ ...value, problem: 'settings could not be read' }) })} t={t} />)
    await waitFor(() => { expect(document.querySelector('[role="alert"]')?.textContent).toContain('could not be read') })
  })

  it('shows a non-Error read rejection as text', async () => {
    render(<AreaSettings remote={remote({ load: async () => { throw 'offline' } })} t={t} />)
    await waitFor(() => { expect(document.querySelector('[role="alert"]')?.textContent).toBe('offline') })
  })

  it('ignores a load that settles after unmount', async () => {
    let resolve: (value: AreaSettingsValue) => void = () => {}
    const load = vi.fn(async () => await new Promise<AreaSettingsValue>((done) => { resolve = done }))
    const view = render(<AreaSettings remote={remote({ load })} t={t} />)
    view.unmount()
    resolve({ ...value, conversationWorkspace: '/tmp/late' })
    await Promise.resolve()
    expect(document.body.textContent).not.toContain('/tmp/late')
  })

  it('shows an Error write rejection as its message', async () => {
    render(<AreaSettings remote={remote({ setScreenshotAllowed: async () => { throw new Error('refused by host') } })} t={t} />)
    await waitFor(() => { expect((document.querySelector('[data-area-screenshot-toggle]') as HTMLInputElement).checked).toBe(true) })
    fireEvent.click(document.querySelector('[data-area-screenshot-toggle]')!)
    await waitFor(() => { expect(document.querySelector('[role="alert"]')?.textContent).toBe('refused by host') })
  })

  it('shows a read failure and a write failure', async () => {
    render(<AreaSettings remote={remote({ load: async () => { throw new Error('host offline') } })} t={t} />)
    await waitFor(() => { expect(document.querySelector('[role="alert"]')?.textContent).toContain('host offline') })
    cleanup()
    render(<AreaSettings remote={remote({ setScreenshotAllowed: async () => { throw 'refused' } })} t={t} />)
    await waitFor(() => { expect((document.querySelector('[data-area-screenshot-toggle]') as HTMLInputElement).checked).toBe(true) })
    fireEvent.click(document.querySelector('[data-area-screenshot-toggle]')!)
    await waitFor(() => { expect(document.querySelector('[role="alert"]')?.textContent).toBe('refused') })
  })
})
