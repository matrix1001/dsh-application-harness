// @vitest-environment jsdom
import { fireEvent, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ApplicationView } from '../src/client/contract.ts'
import { ok, markerPage, delegationRecord, mountPanel, settle, seedWorkspaces, renderPanel, register, navRow, inDocument } from './applications-panel.helpers.tsx'
import { installPanelHooks } from './applications-panel.helpers.tsx'
import type { Harness } from './applications-panel.helpers.tsx'
installPanelHooks()

it('switches application-area sessions and offers a pending delegation for the human to send', async () => {
  const harness = await mountPanel()
  const first = await harness.runtime.sessions.add({ id: 'area-1' })
  const second = await harness.runtime.sessions.add({ id: 'area-2' })
  let created = 0
  harness.runtime.sessions.stubCreate(async () => (created++ === 0 ? first : second))
  harness.runtime.workspaces.stub('create', async ({ path }) => ({ workspaceId: 'w-area', path }) as never)
  register(harness, 'workbook', {
    Component: (props) => (
      <div>
        <button type="button" data-delegate-request onClick={() => { void props.delegation?.requestSend('delegation-1') }}>delegate</button>
        <button type="button" data-area-page onClick={() => { props.pageContext.report({ label: 'Area page' }) }}>page</button>
      </div>
    ),
  })
  renderPanel(harness)
  await settle()
  fireEvent.click(inDocument('[data-sidebar-right-expand]'))
  await settle()
  fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
  await settle()
  expect(inDocument('[data-app-dock-tab]')).toBeTruthy()
  fireEvent.click(inDocument('[data-app-dock-new]'))
  await settle()
  const menu = inDocument('[role="menu"]')
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'New application-area conversation' }))
  await settle()
  expect(document.querySelectorAll('[data-app-dock-tab]').length).toBe(2)
  fireEvent.click(inDocument(`${'[data-app-dock-tab="'}${first}"]`))
  await settle()
  fireEvent.click(inDocument('[data-delegate-request]'))
  await settle()
  expect(harness.remote.delegation).toHaveBeenCalledWith('delegation-1', 'workbook')
  const dialog = inDocument('[data-delegate-dialog]')
  expect(dialog).toBeTruthy()
  // The application instructions are shown read-only; the supplement is the human's own.
  expect(dialog.querySelector('[data-delegate-instructions]')?.textContent).toContain('Review the prepared draft')
  fireEvent.change(inDocument('[data-delegate-target]'), { target: { value: first } })
  fireEvent.change(inDocument('[data-delegate-supplement]'), { target: { value: '补充上下文' } })
  fireEvent.click(inDocument('[data-delegate-send]'))
  await settle()
  expect(harness.remote.sendDelegation).toHaveBeenCalledWith('delegation-1', first, '补充上下文', 'workbook')
  expect(document.body.querySelector('[data-delegate-dialog]')).toBeNull()
  await harness.runtime.dispose()
})

it('tells the human to set up an application-area session when a delegation has no target', async () => {
  const harness = await mountPanel()
  register(harness, 'workbook', {
    Component: (props) => (
      <button type="button" data-delegate-request onClick={() => { void props.delegation?.requestSend('delegation-1') }}>delegate</button>
    ),
  })
  renderPanel(harness)
  await settle()
  fireEvent.click(inDocument('[data-delegate-request]'))
  await settle()
  expect(inDocument('[data-delegate-dialog]')).toBeTruthy()
  expect(inDocument('[data-delegate-no-target]').textContent).toContain('application-area session')
  expect((inDocument('[data-delegate-send]') as HTMLButtonElement).disabled).toBe(true)
  await harness.runtime.dispose()
})

it('refuses a delegation record owned by another application', async () => {
  const harness = await mountPanel()
  harness.remote.delegation.mockResolvedValueOnce(ok(delegationRecord({ id: 'foreign', appId: 'other' })))
  register(harness, 'workbook', {
    Component: (props) => (
      <button
        type="button"
        data-foreign-delegation
        onClick={() => { void props.delegation?.requestSend('foreign').catch(() => {}) }}
      >foreign</button>
    ),
  })
  renderPanel(harness)
  await settle()
  fireEvent.click(inDocument('[data-foreign-delegation]'))
  await settle()
  expect(harness.remote.delegation).toHaveBeenCalledWith('foreign', 'workbook')
  expect(document.body.querySelector('[data-delegate-dialog]')).toBeNull()
  await harness.runtime.dispose()
})

describe('the delegation send dialog', () => {
  /** A page whose one button asks the shell to offer a pending delegation. */
  function delegationPage(): ApplicationView {
    return {
      name: 'Delegating page',
      Component: (props) => (
        <button
          type="button"
          data-delegate-request
          onClick={() => { void props.delegation?.requestSend('delegation-1') }}
        >delegate</button>
      ),
    }
  }

  /** Open the send dialog for the page's request. */
  async function requestSend(): Promise<void> {
    fireEvent.click(inDocument('[data-delegate-request]'))
    await settle()
  }

  it('cancels through the buttons and the mask, and refuses to send without a set-up target', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', delegationPage())
    const panel = renderPanel(harness)
    await settle()
    fireEvent.click(navRow(panel, 'workbook'))
    await settle()

    // Without a remembered conversation the dialog targets a NEW Session.
    await requestSend()
    expect((inDocument('[data-delegate-target]') as HTMLSelectElement).value).toBe('new')
    fireEvent.click(inDocument('[data-delegate-cancel]'))
    await settle()
    expect(document.body.querySelector('[data-delegate-dialog]')).toBeNull()

    // The header's close button resolves the request as cancelled too.
    await requestSend()
    fireEvent.click(inDocument('[data-delegate-dialog] button[aria-label]'))
    await settle()
    expect(document.body.querySelector('[data-delegate-dialog]')).toBeNull()

    // The modal mask owns the same close; it must not leave the request parked.
    await requestSend()
    const mask = inDocument('[data-delegate-dialog]').closest('[role="presentation"]')!
      .querySelector('[aria-hidden="true"]') as HTMLElement
    fireEvent.click(mask)
    await settle()
    expect(document.body.querySelector('[data-delegate-dialog]')).toBeNull()

    // Sending to "new" when the area has no set-up conversation is blocked with
    // a first-use hint instead of a failed host round trip.
    await requestSend()
    expect(inDocument('[data-delegate-no-target]').textContent).toContain('application-area session')
    expect((inDocument('[data-delegate-send]') as HTMLButtonElement).disabled).toBe(true)
    await harness.runtime.dispose()
  })

  it('refuses a new target whose created conversation carries no Session id', async () => {
    const harness = await mountPanel()
    const first = await harness.runtime.sessions.add({ id: 'area-1' })
    harness.runtime.sessions.stubCreate(async () => first)
    harness.runtime.workspaces.stub('create', async ({ path }) => ({ workspaceId: 'w-area', path }) as never)
    register(harness, 'workbook', delegationPage())
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()
    // A conversation reference without a Session identity cannot be sent to.
    const sessions = harness.runtime.sessions as unknown as { retain: (...args: never[]) => unknown }
    const originalRetain = sessions.retain
    sessions.retain = (() => ({})) as never
    try {
      await requestSend()
      fireEvent.change(inDocument('[data-delegate-target]'), { target: { value: 'new' } })
      fireEvent.click(inDocument('[data-delegate-send]'))
      await settle()
      expect(inDocument('[data-delegate-error]').textContent).toContain('A new application-area session could not be created.')
      expect(harness.remote.sendDelegation).not.toHaveBeenCalled()
    } finally {
      sessions.retain = originalRetain as never
    }
    await harness.runtime.dispose()
  })

  it('offers first-use setup from the send dialog when no target exists', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', delegationPage())
    const panel = renderPanel(harness)
    await settle()
    fireEvent.click(navRow(panel, 'workbook'))
    await settle()
    await requestSend()
    expect(inDocument('[data-delegate-no-target]')).toBeTruthy()
    expect((inDocument('[data-delegate-send]') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(inDocument('[data-delegate-setup]'))
    await settle()
    expect(inDocument('[data-app-conversation-setup]')).toBeTruthy()
    await harness.runtime.dispose()
  })

  it('shows the supplement counter and the setup entry in the send dialog', async () => {
    const harness = await mountPanel()
    const first = await harness.runtime.sessions.add({ id: 'area-1' })
    harness.runtime.sessions.stubCreate(async () => first)
    harness.runtime.workspaces.stub('create', async ({ path }) => ({ workspaceId: 'w-area', path }) as never)
    register(harness, 'workbook', delegationPage())
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()
    await requestSend()
    expect(inDocument('[data-delegate-supplement-count]').textContent).toBe('0/4000')
    fireEvent.change(inDocument('[data-delegate-supplement]'), { target: { value: 'hello' } })
    expect(inDocument('[data-delegate-supplement-count]').textContent).toBe('5/4000')
    fireEvent.click(inDocument('[data-delegate-cancel]'))
    await settle()
    await harness.runtime.dispose()
  })

  it('maps an unavailable target to a localized send error and keeps the dialog open', async () => {
    const harness = await mountPanel()
    const first = await harness.runtime.sessions.add({ id: 'area-1' })
    harness.runtime.sessions.stubCreate(async () => first)
    harness.runtime.workspaces.stub('create', async ({ path }) => ({ workspaceId: 'w-area', path }) as never)
    harness.remote.sendDelegation.mockRejectedValueOnce(new Error('the target session is not running; open it in the application area and try again'))
    register(harness, 'workbook', delegationPage())
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()
    await requestSend()
    fireEvent.click(inDocument('[data-delegate-send]'))
    await settle()
    expect(inDocument('[data-delegate-error]').textContent).toContain('not available right now')
    expect(document.body.querySelector('[data-delegate-dialog]')).not.toBeNull()
    await harness.runtime.dispose()
  })

  it('creates a new application-area conversation for a new target before sending', async () => {
    const harness = await mountPanel()
    const first = await harness.runtime.sessions.add({ id: 'area-1' })
    const second = await harness.runtime.sessions.add({ id: 'area-2' })
    let created = 0
    harness.runtime.sessions.stubCreate(async () => (created++ === 0 ? first : second))
    harness.runtime.workspaces.stub('create', async ({ path }) => ({ workspaceId: 'w-area', path }) as never)
    register(harness, 'workbook', delegationPage())
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()
    expect(inDocument('[data-app-dock-tab]')).toBeTruthy()

    await requestSend()
    fireEvent.change(inDocument('[data-delegate-target]'), { target: { value: 'new' } })
    fireEvent.click(inDocument('[data-delegate-send]'))
    await settle()
    // The human's chosen target is the NEW conversation the shell created.
    expect(harness.remote.sendDelegation).toHaveBeenCalledWith('delegation-1', second, '', 'workbook')
    expect(document.body.querySelector('[data-delegate-dialog]')).toBeNull()
    await harness.runtime.dispose()
  })
})

describe('dock context and add-menu states', () => {
  async function openAreaConversation(): Promise<Harness> {
    const harness = await mountPanel()
    const sessionId = await harness.runtime.sessions.add({ id: 'area-context' })
    harness.runtime.sessions.stubCreate(async () => sessionId)
    harness.runtime.workspaces.stub('create', async ({ path }) => ({ workspaceId: 'w-area', path }) as never)
    register(harness, 'workbook', { name: 'workbook', Component: () => <p data-testid="view-body">workbook</p> })
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()
    return harness
  }

  it('shows a no-page context bar without a remove control', async () => {
    const harness = await openAreaConversation()
    expect(inDocument('[data-app-context-bar]').textContent).toContain('No current page')
    expect(document.body.querySelector('[data-app-context-remove]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('closes the dock add menu on Escape', async () => {
    const harness = await openAreaConversation()
    fireEvent.click(inDocument('[data-app-dock-new]'))
    await settle()
    expect(document.body.querySelector('[role="menu"]')).not.toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    await settle()
    expect(document.body.querySelector('[role="menu"]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('closes the dock on Escape', async () => {
    const harness = await openAreaConversation()
    fireEvent.keyDown(document, { key: 'Escape' })
    await new Promise(resolve => setTimeout(resolve, 320))
    await settle()
    expect(document.body.querySelector('[data-app-dock-strip]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('moves focus into the dock strip when it opens', async () => {
    const harness = await openAreaConversation()
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(document.activeElement?.getAttribute('data-app-dock-tab')).toBe('area-context')
    await harness.runtime.dispose()
  })

  it('moves focus to the remaining tab after closing the active one', async () => {
    const harness = await mountPanel()
    const first = await harness.runtime.sessions.add({ id: 'focus-1' })
    const second = await harness.runtime.sessions.add({ id: 'focus-2' })
    let created = 0
    harness.runtime.sessions.stubCreate(async () => (created++ === 0 ? first : second))
    harness.runtime.workspaces.stub('create', async ({ path }) => ({ workspaceId: 'w-focus', path }) as never)
    register(harness, 'workbook', { name: 'workbook', Component: () => <p data-testid="view-body">workbook</p> })
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()
    fireEvent.click(inDocument('[data-app-dock-new]'))
    await settle()
    fireEvent.click(within(inDocument('[role="menu"]')).getByRole('menuitem', { name: 'New application-area conversation' }))
    await settle()
    expect(document.querySelectorAll('[data-app-dock-tab]').length).toBe(2)
    const active = document.querySelector('[data-app-dock-tab][data-active="true"]')
    const id = active?.getAttribute('data-app-dock-tab')
    expect(id).toBeTruthy()
    fireEvent.click(document.querySelector(`[data-app-dock-close="${id ?? ''}"]`)!)
    await settle()
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(document.querySelectorAll('[data-app-dock-tab]').length).toBe(1)
    expect(document.activeElement?.getAttribute('data-app-dock-tab')).toBeTruthy()
    await harness.runtime.dispose()
  })

  it('treats the dock as an overlay when the area is under the wide threshold', async () => {
    class WidthObserver {
      private readonly callback: ResizeObserverCallback
      constructor(callback: ResizeObserverCallback) { this.callback = callback }
      observe(): void {
        this.callback([{ contentRect: { width: 900 } } as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
      unobserve(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('ResizeObserver', WidthObserver)
    const harness = await openAreaConversation()
    await settle()
    const surface = inDocument('[data-app-surface]')
    expect(surface.hasAttribute('inert')).toBe(true)
    expect(inDocument('[data-app-dock-status]')).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    await settle()
    expect(document.body.querySelector('[data-app-dock-strip]')).toBeNull()
    expect(inDocument('[data-app-surface]').hasAttribute('inert')).toBe(false)
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(document.activeElement?.hasAttribute('data-sidebar-right-expand')).toBe(true)
    await harness.runtime.dispose()
  })

  it('keeps the dock open for Escape typed in a field', async () => {
    const harness = await openAreaConversation()
    const input = document.createElement('input')
    document.body.append(input)
    fireEvent.keyDown(input, { key: 'Escape' })
    await settle()
    expect(document.querySelector('[data-app-dock-strip]')).not.toBeNull()
    input.remove()
    await harness.runtime.dispose()
  })
})

describe('development tab folding', () => {
  it('folds a development tab back to the area conversation when switching applications', async () => {
    const harness = await mountPanel()
    const area = await harness.runtime.sessions.add({ id: 'area-1' })
    const dev = await harness.runtime.sessions.add({ id: 'dev-fold' })
    let created = 0
    harness.runtime.sessions.stubCreate(async () => (created++ === 0 ? area : dev))
    harness.runtime.workspaces.stub('create', async ({ path }) => ({ workspaceId: 'w-area', path }) as never)
    const page = (appId: string): ApplicationView => ({ name: appId, Component: () => <p data-testid="view-body">{appId}</p> })
    register(harness, 'workbook', page('workbook'))
    register(harness, 'info-hub', page('info-hub'))
    renderPanel(harness)
    await settle()

    // First use: create the area conversation workspace.
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()
    // Create and open a development Session for workbook.
    fireEvent.click(inDocument('[data-app-menu]'))
    await settle()
    const develop = [...document.body.querySelectorAll('button')].find(button => button.textContent?.includes('Develop this application') || button.textContent?.includes('开发此应用'))!
    fireEvent.click(develop)
    await settle()
    fireEvent.click(inDocument('[data-develop-submit]'))
    await settle()
    // The dialog's result step closes; the development Session is in the dock.
    fireEvent.click(inDocument('[data-develop-done]'))
    await settle()
    fireEvent.click(inDocument('[data-app-dock-tab="dev-fold"]'))
    await settle()
    // Switching to another application folds the development tab into the group
    // and selects the area conversation again.
    fireEvent.click(inDocument('[data-app-tab="info-hub"]'))
    await settle()
    const active = document.body.querySelector('[data-app-dock-tab][data-active="true"]')
    expect(active?.getAttribute('data-app-dock-tab')).toBe('area-1')
    await harness.runtime.dispose()
  })
})

describe('host session list reconciliation', () => {
  it('leaves remembered development sessions alone when the host list fails', async () => {
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({
      developmentSessions: [{ appId: 'todo', sessionId: 's-remembered' }],
    }))
    const harness = await mountPanel((remote) => {
      ;(remote as unknown as Record<string, unknown>).appAreaSessions = vi.fn(async () => ({ ok: false as const }))
    })
    renderPanel(harness)
    await settle()
    const stored = JSON.parse(localStorage.getItem('dsh.applications.preferences.v1')!) as {
      readonly developmentSessions?: readonly { readonly sessionId: string; readonly appId: string }[]
    }
    expect(stored.developmentSessions).toContainEqual({ appId: 'todo', sessionId: 's-remembered' })
    await harness.runtime.dispose()
  })

  it('merges host development bindings when the area mounts', async () => {
    const harness = await mountPanel(
      (remote) => {
        ;(remote as unknown as Record<string, unknown>).appAreaSessions = vi.fn(async () => ({
          ok: true as const,
          value: { conversations: [], development: [{ sessionId: 'dev-host', appId: 'workbook' }] },
        }))
      },
      undefined,
      undefined,
      async (runtime) => {
        await runtime.sessions.add({ id: 'dev-host' })
        await seedWorkspaces(runtime, [{ workspaceId: 'w-area', sessionIds: [] }, { workspaceId: 'w-source', sessionIds: ['dev-host'] }])
      },
    )
    renderPanel(harness)
    await settle()
    const stored = JSON.parse(localStorage.getItem('dsh.applications.preferences.v1')!) as {
      readonly developmentSessions?: readonly { readonly sessionId: string; readonly appId: string }[]
    }
    expect(stored.developmentSessions).toContainEqual({ sessionId: 'dev-host', appId: 'workbook' })
    await harness.runtime.dispose()
  })

  it('keeps a development binding whose Session lives in another Workspace', async () => {
    // The platform Session list is the area Workspace's; a development Session
    // works in the human-chosen source Workspace, so absence from that list is
    // not evidence the Session is gone.
    const harness = await mountPanel(
      (remote) => {
        ;(remote as unknown as Record<string, unknown>).appAreaSessions = vi.fn(async () => ({
          ok: true as const,
          value: { conversations: [], development: [{ sessionId: 'dev-source', appId: 'workbook' }] },
        }))
      },
      undefined,
      undefined,
      async (runtime) => {
        await runtime.sessions.add({ id: 'area-1' })
        await seedWorkspaces(runtime, [{ workspaceId: 'w-area', sessionIds: ['area-1'] }, { workspaceId: 'w-source', sessionIds: ['dev-source'] }])
      },
    )
    renderPanel(harness)
    await settle()
    const stored = JSON.parse(localStorage.getItem('dsh.applications.preferences.v1')!) as {
      readonly developmentSessions?: readonly { readonly sessionId: string; readonly appId: string }[]
    }
    expect(stored.developmentSessions).toContainEqual({ sessionId: 'dev-source', appId: 'workbook' })
    await harness.runtime.dispose()
  })

  it('does not clear host bindings while the Workspace registry is pending', async () => {
    const harness = await mountPanel(
      (remote) => {
        ;(remote as unknown as Record<string, unknown>).appAreaSessions = vi.fn(async () => ({
          ok: true as const,
          value: { conversations: [], development: [{ sessionId: 'dev-pending', appId: 'workbook' }] },
        }))
      },
      undefined,
      undefined,
      async (runtime) => { await seedWorkspaces(runtime, [], 'pending') },
    )
    renderPanel(harness)
    await settle()
    await harness.runtime.dispose()
  })

  it('keeps an archived development binding visible to the Session row', async () => {
    const harness = await mountPanel(
      (remote) => {
        ;(remote as unknown as Record<string, unknown>).appAreaSessions = vi.fn(async () => ({
          ok: true as const,
          value: { conversations: [], development: [{ sessionId: 'dev-archived', appId: 'workbook' }] },
        }))
      },
      undefined,
      undefined,
      async (runtime) => {
        await seedWorkspaces(runtime, [{ workspaceId: 'w-source', sessionIds: [] }])
        await runtime.workspaces.update((draft) => { draft.archivedSessionIds = ['dev-archived'] as never })
      },
    )
    renderPanel(harness)
    await settle()
    const stored = JSON.parse(localStorage.getItem('dsh.applications.preferences.v1')!) as {
      readonly developmentSessions?: readonly { readonly sessionId: string; readonly appId: string }[]
    }
    expect(stored.developmentSessions).toContainEqual({ sessionId: 'dev-archived', appId: 'workbook' })
    await harness.runtime.dispose()
  })

  it('opens the dock for existing development Sessions without an area conversation', async () => {
    const harness = await mountPanel(
      (remote) => {
        ;(remote as unknown as Record<string, unknown>).appAreaSessions = vi.fn(async () => ({
          ok: true as const,
          value: { conversations: [], development: [{ sessionId: 'dev-source', appId: 'workbook' }] },
        }))
      },
      undefined,
      undefined,
      async (runtime) => {
        await runtime.sessions.add({ id: 'dev-source' })
        await seedWorkspaces(runtime, [{ workspaceId: 'w-source', sessionIds: ['dev-source'] }])
      },
    )
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    // No first-use Workspace dialog: the dock opens with its development tab.
    expect(document.body.querySelector('[data-app-conversation-setup]')).toBeNull()
    expect(document.body.querySelector('[data-app-dock-tab="dev-source"]')).not.toBeNull()
    await harness.runtime.dispose()
  })

})
