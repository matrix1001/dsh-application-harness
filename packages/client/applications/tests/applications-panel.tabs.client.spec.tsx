// @vitest-environment jsdom
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useEffect } from 'react'
import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AppInfo } from '@matrix1001/dsh-application-harness-host-bridge/client'
import { APPLICATION_PANEL_KEY } from '../src/client/panel-key.ts'
import { en } from '../src/client/locales.ts'
import type { ApplicationViewProps } from '../src/client/contract.ts'
import { ok, app, notePage, labelPage, markerPage, jumpPage, mountPanel, settle, renderPanel, register, navRow, nav, inDocument, openManageList, mountWithTriggers, rowsFor, rows, pageSource, applicationSource } from './applications-panel.helpers.tsx'
import { installPanelHooks } from './applications-panel.helpers.tsx'
installPanelHooks()

describe('plugin bindings', () => {
  it('renders a tab for every application that draws a page, and the sidebar entry beside the area', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    register(harness, 'disk-analysis', markerPage('disk', 'Disk analysis'))
    const panel = renderPanel(harness)
    await settle()
    const navigation = nav(panel)
    expect(navRow(panel, 'workbook').textContent).toContain('workbook title')
    // The registration's own name wins over the host's when it declares one.
    expect(navRow(panel, 'disk-analysis').textContent).toContain('Disk analysis')
    // An application without a page is reached through management, never here:
    // losing the page half is not losing the application.
    expect(navigation.querySelector('[data-app-tab="info-hub"]')).toBeNull()
    const rail = harness.runtime.renderSlot('sidebar.panellist', { size: 16, active: false }, { only: APPLICATION_PANEL_KEY })
    expect(rail.container.querySelector('svg')).not.toBeNull()
    // The trailing entry carries the waiting-confirmation count; the fixture
    // holds one parked confirmation.
    const trailing = harness.runtime.renderSlot('sidebar.panellist.trailing', { wide: true, active: false }, { only: APPLICATION_PANEL_KEY })
    const badge = trailing.container.querySelector('[data-app-rail-badge]')
    expect(badge?.querySelector('[aria-hidden="true"]')?.textContent).toBe('1')
    expect(badge?.textContent).toContain('1')
    await harness.runtime.dispose()
  })

  it('selects composer guidance for application-area and development Sessions', async () => {
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({
      appConversation: { workspaceId: 'w-area', sessionId: 's-area' },
      appConversations: [{ workspaceId: 'w-area', sessionId: 's-area' }],
      developmentSessions: [{ appId: 'workbook', sessionId: 's-dev' }],
    }))
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    await settle()
    const [entry] = harness.runtime.slots.entriesOfSlot('conversation.input.placeholder')
    const select = entry?.select
    expect(select).toBeTypeOf('function')
    expect(select!({ sessionId: 's-area' } as never)).toEqual({ text: expect.stringContaining('application page') })
    expect(select!({ sessionId: 's-dev' } as never)).toEqual({ text: expect.stringContaining('workbook') })
    expect(select!({ sessionId: 's-other' } as never)).toBeNull()
    await harness.runtime.dispose()
  })

  it('opens the first application that draws a page, and switches on a row click', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    register(harness, 'disk-analysis', markerPage('disk', 'Disk analysis'))
    const panel = renderPanel(harness)
    await settle()
    // Rows in, nobody selected: the first application with a page takes the area.
    expect(panel.view.getByTestId('workbook-page')).toBeDefined()
    expect(navRow(panel, 'workbook').getAttribute('aria-selected')).toBe('true')
    fireEvent.click(navRow(panel, 'disk-analysis'))
    expect(panel.view.getByTestId('disk-page')).toBeDefined()
    expect(panel.view.queryByTestId('workbook-page')).toBeNull()
    expect(navRow(panel, 'disk-analysis').getAttribute('aria-selected')).toBe('true')
    await harness.runtime.dispose()
  })

  it('unpins from the complete application list and reopens the temporary tab there', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    register(harness, 'disk-analysis', markerPage('disk', 'Disk analysis'))
    const panel = renderPanel(harness)
    await settle()
    // The list is complete even on a fresh deployment where every page
    // application is already fixed; it is not an overflow-only menu.
    fireEvent.click(inDocument('[data-app-all]'))
    expect(inDocument('[data-app-apps-panel]')).not.toBeNull()
    const unpin = inDocument('[data-app-pin-toggle="disk-analysis"]')
    expect(unpin.getAttribute('aria-pressed')).toBe('true')
    unpin.focus()
    fireEvent.click(unpin)
    await settle()
    // Pinning is a row action: the panel stays open and focus stays on it.
    expect(inDocument('[data-app-apps-panel]')).not.toBeNull()
    expect(document.activeElement).toBe(inDocument('[data-app-pin-toggle="disk-analysis"]'))
    expect(inDocument('[data-app-pin-toggle="disk-analysis"]').getAttribute('aria-pressed')).toBe('false')
    expect(nav(panel).querySelector('[data-app-tab="disk-analysis"]')).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    await settle()
    expect(document.activeElement).toBe(inDocument('[data-app-all]'))
    // The unpinned application is reopened from the same complete list.
    fireEvent.click(inDocument('[data-app-all]'))
    fireEvent.click(inDocument('[data-app-apps-row="disk-analysis"]'))
    await settle()
    expect(panel.view.getByTestId('disk-page')).toBeDefined()
    expect(navRow(panel, 'disk-analysis').getAttribute('aria-selected')).toBe('true')
    // The current application is not fixed: it is a temporary last tab until
    // the human pins it or leaves it.
    expect(navRow(panel, 'disk-analysis').getAttribute('data-app-tab-temporary')).toBe('true')
    fireEvent.click(inDocument('[data-app-all]'))
    fireEvent.click(inDocument('[data-app-pin-toggle="disk-analysis"]'))
    await settle()
    expect(navRow(panel, 'disk-analysis').getAttribute('data-app-tab-temporary')).toBeNull()
    await harness.runtime.dispose()
  })

  it('pins and unpins from the tab context menu and moves focus to the survivor', async () => {
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({ pinned: ['workbook'], lastAppId: 'disk-analysis',
    }))
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    register(harness, 'disk-analysis', markerPage('disk', 'Disk analysis'))
    const panel = renderPanel(harness)
    await settle()
    // The active, unpinned application is the temporary last tab.
    expect(navRow(panel, 'disk-analysis').getAttribute('data-app-tab-temporary')).toBe('true')
    fireEvent.contextMenu(navRow(panel, 'disk-analysis'), { clientX: 20, clientY: 20 })
    fireEvent.click(within(inDocument('[role="menu"]')).getByRole('menuitem', { name: 'Pin' }))
    await settle()
    expect(navRow(panel, 'disk-analysis').getAttribute('data-app-tab-temporary')).toBeNull()
    // Unpinning the other (inactive) tab removes it and moves focus to the
    // surviving tab, not to body.
    fireEvent.contextMenu(navRow(panel, 'workbook'), { clientX: 20, clientY: 20 })
    fireEvent.click(within(inDocument('[role="menu"]')).getByRole('menuitem', { name: 'Unpin' }))
    await settle()
    expect(nav(panel).querySelector('[data-app-tab="workbook"]')).toBeNull()
    await waitFor(() => { expect(document.activeElement).toBe(navRow(panel, 'disk-analysis')) })
    // Unpinning the active tab keeps it as the temporary last tab.
    fireEvent.contextMenu(navRow(panel, 'disk-analysis'), { clientX: 20, clientY: 20 })
    fireEvent.click(within(inDocument('[role="menu"]')).getByRole('menuitem', { name: 'Unpin' }))
    await settle()
    expect(navRow(panel, 'disk-analysis').getAttribute('data-app-tab-temporary')).toBe('true')
    await waitFor(() => { expect(document.activeElement).toBe(navRow(panel, 'disk-analysis')) })
    // Dismissing the menu returns focus to the tab; the temporary tab also
    // cannot start a drag.
    fireEvent.contextMenu(navRow(panel, 'disk-analysis'), { clientX: 20, clientY: 20 })
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => { expect(document.activeElement).toBe(navRow(panel, 'disk-analysis')) })
    const transfer = { effectAllowed: '', dropEffect: '', setData: vi.fn(), setDragImage: vi.fn() }
    fireEvent.dragStart(navRow(panel, 'disk-analysis'), { dataTransfer: transfer })
    expect(navRow(panel, 'disk-analysis').getAttribute('data-app-tab-dragging')).toBeNull()
    fireEvent.dragEnd(navRow(panel, 'disk-analysis'), { dataTransfer: transfer })
    await harness.runtime.dispose()
  })

  it('treats a drop after the last tab as a no-op and clears the insertion line on leave', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    register(harness, 'disk-analysis', markerPage('disk', 'Disk analysis'))
    register(harness, 'info-hub', markerPage('info'))
    const panel = renderPanel(harness)
    await settle()
    const order = (): Array<string | null> => [...nav(panel).querySelectorAll('[data-app-tab]')].map(row => row.getAttribute('data-app-tab'))
    const rows = ['workbook', 'disk-analysis', 'info-hub'].map(id => navRow(panel, id))
    rows.forEach((row, index) => {
      Object.defineProperty(row, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({ left: index * 100, width: 80, right: index * 100 + 80, top: 0, bottom: 28, height: 28, x: index * 100, y: 0, toJSON: () => ({}) }),
      })
    })
    const transfer = { effectAllowed: '', dropEffect: '', setData: vi.fn(), setDragImage: vi.fn() }
    // Dropping the last tab beyond the last midpoint is its current slot: no
    // line and no preference write.
    fireEvent.dragStart(rows[2]!, { dataTransfer: transfer })
    fireEvent.dragOver(nav(panel), { clientX: 250, dataTransfer: transfer })
    expect(document.body.querySelector('[data-app-drop-line]')).toBeNull()
    fireEvent.drop(nav(panel), { clientX: 250, dataTransfer: transfer })
    await settle()
    expect(order()).toEqual(['workbook', 'disk-analysis', 'info-hub'])
    fireEvent.dragEnd(rows[2]!, { dataTransfer: transfer })
    // A drag that leaves the strip hides the caret; the drop then recomputes
    // the slot from the pointer instead of trusting stale state.
    fireEvent.dragStart(rows[0]!, { dataTransfer: transfer })
    fireEvent.dragOver(nav(panel), { clientX: 250, dataTransfer: transfer })
    expect(document.body.querySelector('[data-app-drop-line]')).not.toBeNull()
    fireEvent.dragLeave(nav(panel), { relatedTarget: document.body })
    expect(document.body.querySelector('[data-app-drop-line]')).toBeNull()
    fireEvent.drop(nav(panel), { clientX: 250, dataTransfer: transfer })
    await settle()
    expect(order()).toEqual(['disk-analysis', 'info-hub', 'workbook'])
    // A drag source without a DataTransfer (or an older transfer without
    // setDragImage) still starts and ends cleanly.
    fireEvent.dragStart(rows[0]!, {})
    fireEvent.dragEnd(rows[0]!, {})
    const plain = { effectAllowed: '', dropEffect: '', setData: vi.fn() }
    fireEvent.dragStart(rows[0]!, { dataTransfer: plain })
    fireEvent.dragEnd(rows[0]!, { dataTransfer: plain })
    await harness.runtime.dispose()
  })

  it('shows a non-ready application status in the complete list', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([app('workbook', 'available'), app('disk-analysis', 'starting')]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    register(harness, 'disk-analysis', markerPage('disk'))
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-all]'))
    expect(inDocument('[data-app-apps-row="disk-analysis"] [data-tone="warn"]')).not.toBeNull()
    await harness.runtime.dispose()
  })

  it('ignores unrelated tab keys and drag events without a drag source', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    register(harness, 'disk-analysis', markerPage('disk'))
    const panel = renderPanel(harness)
    await settle()
    const order = (): Array<string | null> => [...nav(panel).querySelectorAll('[data-app-tab]')].map(row => row.getAttribute('data-app-tab'))
    fireEvent.keyDown(navRow(panel, 'workbook'), { key: 'x' })
    fireEvent.dragOver(nav(panel), { clientX: 10 })
    fireEvent.drop(nav(panel), { clientX: 10 })
    await settle()
    expect(order()).toEqual(['workbook', 'disk-analysis'])
    await harness.runtime.dispose()
  })

  it('moves a fixed tab from its context menu without a custom shortcut', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    register(harness, 'disk-analysis', markerPage('disk', 'Disk analysis'))
    register(harness, 'info-hub', markerPage('info'))
    const panel = renderPanel(harness)
    await settle()
    const order = (): Array<string | null> => [...nav(panel).querySelectorAll('[data-app-tab]')].map(row => row.getAttribute('data-app-tab'))
    expect(order()).toEqual(['workbook', 'disk-analysis', 'info-hub'])
    fireEvent.contextMenu(navRow(panel, 'workbook'), { clientX: 20, clientY: 20 })
    fireEvent.click(within(inDocument('[role="menu"]')).getByRole('menuitem', { name: 'Move right' }))
    await settle()
    expect(order()).toEqual(['disk-analysis', 'workbook', 'info-hub'])
    fireEvent.contextMenu(navRow(panel, 'workbook'), { clientX: 20, clientY: 20 })
    fireEvent.click(within(inDocument('[role="menu"]')).getByRole('menuitem', { name: 'Move left' }))
    await settle()
    expect(order()).toEqual(['workbook', 'disk-analysis', 'info-hub'])
    await harness.runtime.dispose()
  })
  it('re-reads the rows through the real retry the surface offers', async () => {
    const harness = await mountPanel()
    renderPanel(harness)
    await settle()
    expect(harness.remote.list).toHaveBeenCalledTimes(1)
    // The live connection went down: the surface says so and offers the real read.
    harness.stream().end()
    await settle()
    const banner = inDocument('[data-app-connection]')
    fireEvent.click(within(banner).getByRole('button', { name: 'Read again' }))
    await settle()
    expect(harness.remote.list).toHaveBeenCalledTimes(2)
    await harness.runtime.dispose()
  })

  it('closes the management dialog with the area it belongs to', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    // Open the dialog, then take the panel away (the platform unmounts the
    // keyed entry when the selection moves). The request lives in the framework
    // INSTANCE, so it would outlive the component — and coming back would show
    // a modal nobody asked for again.
    openManageList(panel)
    await settle()
    expect(document.body.querySelector('[data-manage-page]')).not.toBeNull()
    act(() => { panel.update({}, { entryKey: 'conversation' }) })
    await settle()
    expect(document.body.querySelector('[data-manage-page]')).toBeNull()
    act(() => { panel.update({}, { entryKey: APPLICATION_PANEL_KEY }) })
    await settle()
    expect(document.body.querySelector('[data-manage-page]')).toBeNull()
    expect(document.body.querySelector('[data-manage-list]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('leaves for the conversation from the header’s own button', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-back]'))
    await waitFor(() => { expect(harness.selectPanel).toHaveBeenCalledWith(null) })
    await harness.runtime.dispose()
  })

  it('asks the page leave guard before the header returns to the conversation', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', {
      Component: (props) => {
        useEffect(() => props.registerLeaveGuard?.(() => false), [])
        return <p data-testid="guarded-page">guarded</p>
      },
    })
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-back]'))
    await settle()
    expect(harness.selectPanel).not.toHaveBeenCalled()
    await harness.runtime.dispose()
  })

  it('clears the record origin when the human switches tabs directly', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', jumpPage('disk-analysis'))
    register(harness, 'disk-analysis', markerPage('disk', 'Disk analysis'))
    const panel = renderPanel(harness)
    await settle()
    fireEvent.click(panel.view.getByTestId('jump-page'))
    await settle()
    expect(inDocument('[data-app-back]').getAttribute('aria-label')).toBe('Back to workbook title')
    // A direct tab switch is not a record back: the origin is dropped and the
    // one back goes to the conversation again.
    fireEvent.click(navRow(panel, 'workbook'))
    await settle()
    expect(panel.view.getByTestId('jump-page')).toBeDefined()
    expect(inDocument('[data-app-back]').getAttribute('aria-label')).toBe('Back to the conversation')
    await harness.runtime.dispose()
  })

  it('uses one contextual back for a cross-application record, then for the conversation', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', jumpPage('disk-analysis'))
    register(harness, 'disk-analysis', markerPage('disk', 'Disk analysis'))
    const panel = renderPanel(harness)
    await settle()
    expect(inDocument('[data-app-back]').getAttribute('aria-label')).toBe('Back to the conversation')
    expect(document.body.querySelector('[data-app-record-back]')).toBeNull()
    fireEvent.click(panel.view.getByTestId('jump-page'))
    await settle()
    expect(panel.view.getByTestId('disk-page')).toBeDefined()
    // Still one back control; it points at the origin application.
    expect(document.body.querySelectorAll('[data-app-header] [data-app-back]')).toHaveLength(1)
    expect(document.body.querySelector('[data-app-record-back]')).toBeNull()
    expect(inDocument('[data-app-back]').getAttribute('aria-label')).toBe('Back to workbook title')
    fireEvent.click(inDocument('[data-app-back]'))
    await settle()
    expect(panel.view.getByTestId('jump-page')).toBeDefined()
    expect(inDocument('[data-app-back]').getAttribute('aria-label')).toBe('Back to the conversation')
    fireEvent.click(inDocument('[data-app-back]'))
    await waitFor(() => { expect(harness.selectPanel).toHaveBeenCalledWith(null) })
    await harness.runtime.dispose()
  })

  it('keeps working with no session anywhere (the surface is global)', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    expect(harness.runtime.ctx.get('sessions')).toBeDefined()
    expect(panel.view.getByTestId('workbook-page')).toBeDefined()
    await harness.runtime.dispose()
  })

  it('offers first-use setup instead of borrowing a main Session for the conversation pane', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    expect(document.body.querySelector('[data-app-conversation-pane]')).toBeNull()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    // No dedicated conversation target exists yet: the pane must NOT open on
    // the main Session. The explicit first-use setup is the only way in.
    expect(document.body.querySelector('[data-app-conversation-pane]')).toBeNull()
    expect(document.body.querySelector('[data-app-conversation-setup]')).not.toBeNull()
    expect(document.body.querySelector('[data-app-conversation-setup-hint]')).not.toBeNull()
    // The application page stays mounted underneath the modal.
    expect(panel.view.getByTestId('workbook-page')).toBeDefined()
    fireEvent.click(inDocument('[data-app-conversation-setup-cancel]'))
    await settle()
    expect(document.body.querySelector('[data-app-conversation-setup]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('warns once when the activation table could not be read', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([{ ...app('workbook'), activationUnavailable: true }]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    const notice = inDocument('[data-app-activation-unavailable]')
    expect(notice.textContent).toContain(en['activation.unavailable'])
    // It lives behind the header status control, closed by default; it never
    // floats over the page toolbar.
    const status = inDocument('[data-app-status]')
    expect(status.getAttribute('aria-expanded')).toBe('false')
    expect(status.getAttribute('aria-controls')).toBe('app-status-panel')
    expect(status.getAttribute('aria-haspopup')).toBeNull()
    expect(inDocument('[data-shell-notices]').getAttribute('role')).toBe('region')
    expect(inDocument('[data-shell-notices]').getAttribute('id')).toBe('app-status-panel')
    expect(inDocument('[data-shell-notices]').getAttribute('data-open')).toBe('false')
    fireEvent.click(status)
    expect(status.getAttribute('aria-expanded')).toBe('true')
    expect(inDocument('[data-shell-notices]').getAttribute('data-open')).toBe('true')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(inDocument('[data-shell-notices]').getAttribute('data-open')).toBe('false')
  })

  it('dismisses the first-use setup without creating anything', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', labelPage())
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.keyDown(document, { key: 'Escape' })
    await settle()
    expect(document.body.querySelector('[data-app-conversation-setup]')).toBeNull()
    expect(harness.runtime.workspaces.calls.filter(call => call.method === 'create')).toHaveLength(0)
    await harness.runtime.dispose()
  })

  it('creates a development session in the application source root', async () => {
    const harness = await mountPanel()
    const sessionId = await harness.runtime.sessions.add({ id: 'dev-session' })
    harness.runtime.sessions.stubCreate(async () => sessionId)
    harness.runtime.workspaces.stub('create', async ({ path }) => ({ workspaceId: 'w-dev', path }) as never)
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-menu]'))
    await settle()
    const develop = [...document.body.querySelectorAll('button')].find(button => button.textContent?.includes('Develop this application') || button.textContent?.includes('开发此应用'))!
    fireEvent.click(develop)
    await settle()
    // The source root is derived, not typed: the dialog shows it and creates
    // the Workspace over exactly that directory.
    expect(inDocument('[data-develop-source]').textContent).toContain('/src/application')
    fireEvent.click(inDocument('[data-develop-submit]'))
    await settle()
    expect(harness.remote.developmentSourceRoot).toHaveBeenCalledWith('workbook')
    expect(harness.runtime.workspaces.calls.filter(call => call.method === 'create')).toHaveLength(1)
    expect(harness.runtime.workspaces.calls.find(call => call.method === 'create')!.args[0]).toMatchObject({ path: '/src/application' })
    expect(inDocument('[data-develop-created]')).not.toBeNull()
    const retain = vi.spyOn(harness.runtime.sessions, 'retain')
    fireEvent.click(inDocument('[data-develop-open]'))
    await settle()
    // The dock renders the platform Conversation, so its reference keeps the
    // `conversation` facet; without it the platform assembly never folds the
    // Session's event window.
    expect(retain).toHaveBeenCalledWith(sessionId, expect.objectContaining({ facets: { conversation: true } }))
    retain.mockRestore()
    // A development Session opens in the app-area dock by default: one tab,
    // marked as a development Session, with the application page still there.
    const devTab = inDocument('[data-app-dock-tab]')
    expect(devTab.getAttribute('data-kind')).toBe('development')
    expect(devTab.getAttribute('data-active')).toBe('true')
    // The source-Workspace Session is not in the area's own Session list, so
    // the tab falls back to naming the application instead of one generic title.
    expect(devTab.textContent).toContain('workbook')
    expect(document.body.querySelector('[data-app-conversation-pane]')).not.toBeNull()
    expect(document.body.querySelector('[data-app-dock-empty]')).toBeNull()
    fireEvent.click(inDocument('[data-develop-done]'))
    await settle()
    expect(document.body.querySelector('[data-develop-dialog]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('explains the missing source root and refuses to create a development session', async () => {
    const harness = await mountPanel((remote) => {
      ;(remote as unknown as Record<string, unknown>).developmentSourceRoot = vi.fn(async () => ({ ok: true as const, value: undefined }))
    })
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-menu]'))
    await settle()
    const develop = [...document.body.querySelectorAll('button')].find(button => button.textContent?.includes('Develop this application') || button.textContent?.includes('开发此应用'))!
    fireEvent.click(develop)
    await settle()
    expect(inDocument('[data-develop-no-source]')).not.toBeNull()
    expect((inDocument('[data-develop-submit]') as HTMLButtonElement).disabled).toBe(true)
    await harness.runtime.dispose()
  })

  it('lists remembered development Sessions by most recently used', async () => {
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({
      developmentSessions: [
        { appId: 'workbook', sessionId: 'dev-older', usedAt: 1 },
        { appId: 'workbook', sessionId: 'dev-newer', usedAt: 2 },
      ],
    }))
    const harness = await mountPanel()
    await harness.runtime.sessions.add({ id: 'dev-older' })
    await harness.runtime.sessions.add({ id: 'dev-newer' })
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-menu]'))
    await settle()
    const develop = [...document.body.querySelectorAll('button')].find(button => button.textContent?.includes('Develop this application') || button.textContent?.includes('开发此应用'))!
    fireEvent.click(develop)
    await settle()
    const rows = [...document.body.querySelectorAll('[data-develop-existing-session]')]
    expect(rows.map(row => row.getAttribute('data-develop-existing-session'))).toEqual(['dev-newer', 'dev-older'])
    await harness.runtime.dispose()
  })

  it('archives a remembered development Session without deleting it', async () => {
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({
      developmentSessions: [{ appId: 'workbook', sessionId: 'dev-forget' }],
    }))
    const harness = await mountPanel()
    await harness.runtime.sessions.add({ id: 'dev-forget' })
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-menu]'))
    await settle()
    const develop = [...document.body.querySelectorAll('button')].find(button => button.textContent?.includes('Develop this application') || button.textContent?.includes('开发此应用'))!
    fireEvent.click(develop)
    await settle()
    expect(inDocument('[data-develop-existing]')).not.toBeNull()
    fireEvent.click(inDocument('[data-develop-archive="dev-forget"]'))
    await settle()
    expect(harness.runtime.workspaces.calls.some(call => call.method === 'archiveSession' && call.args[0] === 'dev-forget')).toBe(true)
    expect(document.body.querySelector('[data-develop-existing]')).toBeNull()
    // The mapping stays so unarchiving can bring the tab back.
    const stored = JSON.parse(localStorage.getItem('dsh.applications.preferences.v1')!) as {
      readonly developmentSessions?: readonly { readonly sessionId: string }[]
    }
    expect(stored.developmentSessions).toEqual([{ appId: 'workbook', sessionId: 'dev-forget' }])
    await harness.runtime.dispose()
  })

  it('keeps the row when archiving fails', async () => {
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({
      developmentSessions: [{ appId: 'workbook', sessionId: 'dev-refused' }],
    }))
    const harness = await mountPanel()
    harness.runtime.workspaces.stub('archiveSession', async () => { throw new Error('the host could not archive') })
    await harness.runtime.sessions.add({ id: 'dev-refused' })
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-menu]'))
    await settle()
    const develop = [...document.body.querySelectorAll('button')].find(button => button.textContent?.includes('Develop this application') || button.textContent?.includes('开发此应用'))!
    fireEvent.click(develop)
    await settle()
    fireEvent.click(inDocument('[data-develop-archive="dev-refused"]'))
    await settle()
    expect(inDocument('[role="alert"]').textContent).toContain('could not archive')
    expect(document.body.querySelector('[data-develop-existing]')).not.toBeNull()
    await harness.runtime.dispose()
  })

  it('archives the development Session the dock is currently showing', async () => {
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({
      developmentSessions: [
        { appId: 'workbook', sessionId: 'dev-a' },
        { appId: 'workbook', sessionId: 'dev-b' },
      ],
    }))
    const harness = await mountPanel()
    await harness.runtime.sessions.add({ id: 'dev-a' })
    await harness.runtime.sessions.add({ id: 'dev-b' })
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-dock-tab="dev-a"]'))
    await settle()
    fireEvent.click(inDocument('[data-app-dock-tab="dev-b"]'))
    await settle()
    fireEvent.click(inDocument('[data-app-menu]'))
    await settle()
    const develop = [...document.body.querySelectorAll('button')].find(button => button.textContent?.includes('Develop this application') || button.textContent?.includes('开发此应用'))!
    fireEvent.click(develop)
    await settle()
    fireEvent.click(inDocument('[data-develop-archive="dev-b"]'))
    await settle()
    expect(harness.runtime.workspaces.calls.some(call => call.method === 'archiveSession' && call.args[0] === 'dev-b')).toBe(true)
    await harness.runtime.dispose()
  })

  it('selects a provider and model from the live catalog', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([{ ...app('workbook'), model: { provider: 'p1', model: 'm1' } }]))
      remote.modelCatalog.mockResolvedValue(ok({ providers: [
        { id: 'p1', name: 'Provider One', models: [{ id: 'm1', name: 'Model One' }, { id: 'm2', name: 'Model Two' }] },
        { id: 'p2', name: 'Provider Two', models: [{ id: 'm3', name: 'Model Three' }] },
      ] }))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    fireEvent.click(inDocument('[data-manage-tab="permissions"]'))
    await settle()
    const provider = inDocument('[data-model-provider]') as HTMLSelectElement
    expect(provider.tagName).toBe('SELECT')
    expect((inDocument('[data-model-name]') as HTMLSelectElement).value).toBe('m1')
    fireEvent.change(inDocument('[data-model-name]'), { target: { value: 'm2' } })
    fireEvent.click(inDocument('[data-model-save]'))
    await settle()
    expect(harness.remote.setAppModel).toHaveBeenCalledWith('workbook', { provider: 'p1', model: 'm2' })
    fireEvent.change(provider, { target: { value: 'p2' } })
    fireEvent.click(inDocument('[data-model-save]'))
    await settle()
    expect(harness.remote.setAppModel).toHaveBeenCalledWith('workbook', { provider: 'p2', model: 'm3' })
    await harness.runtime.dispose()
  })


  it('keeps the four areas separate without remounting the application', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    // Status carries the facts and declarations; the model lives in
    // permissions and the store facts in data.
    expect(inDocument('[data-manage-info]')).toBeTruthy()
    expect(inDocument('[data-app-ops]')).toBeTruthy()
    expect(document.body.querySelector('[data-manage-area="permissions"]')?.hasAttribute('hidden')).toBe(true)
    expect(document.body.querySelector('[data-manage-area="data"]')?.hasAttribute('hidden')).toBe(true)

    fireEvent.click(inDocument('[data-manage-tab="permissions"]'))
    await settle()
    expect(inDocument('[data-manage-model]')).toBeTruthy()
    expect(document.body.querySelector('[data-manage-area="status"]')?.hasAttribute('hidden')).toBe(true)
    expect(document.body.querySelector('[data-manage-area="data"]')?.hasAttribute('hidden')).toBe(true)

    fireEvent.click(inDocument('[data-manage-tab="data"]'))
    await settle()
    expect(inDocument('[data-manage-data]')).toBeTruthy()
    expect(document.body.querySelector('[data-manage-area="permissions"]')?.hasAttribute('hidden')).toBe(true)
    expect(document.body.querySelector('[data-manage-area="status"]')?.hasAttribute('hidden')).toBe(true)

    fireEvent.click(inDocument('[data-manage-tab="status"]'))
    await settle()
    expect(inDocument('[data-manage-info]')).toBeTruthy()
    expect(inDocument('[data-app-ops]')).toBeTruthy()
    expect(document.body.querySelector('[data-manage-area="data"]')?.hasAttribute('hidden')).toBe(true)
    await harness.runtime.dispose()
  })

  it('falls back to text inputs when the model catalog is unavailable', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([app('workbook')]))
      remote.modelCatalog.mockRejectedValueOnce(new Error('offline'))
      remote.modelUsage.mockRejectedValueOnce(new Error('offline'))
      remote.modelLimits.mockRejectedValueOnce(new Error('offline'))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    fireEvent.click(inDocument('[data-manage-tab="permissions"]'))
    await settle()
    expect((inDocument('[data-model-provider]') as HTMLInputElement).tagName).toBe('INPUT')
    await harness.runtime.dispose()
  })

  it('keeps the development dialog open on failure and closes cleanly', async () => {
    const harness = await mountPanel()
    const sessionId = await harness.runtime.sessions.add({ id: 'dev-session' })
    harness.runtime.sessions.stubCreate(async () => sessionId)
    harness.runtime.workspaces.stub('create', async ({ path }) => ({ workspaceId: 'w-dev', path }) as never)
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    const open = async (): Promise<void> => {
      fireEvent.click(inDocument('[data-app-menu]'))
      await settle()
      const item = [...document.body.querySelectorAll('button')].find(button => button.textContent?.includes('Develop this application') || button.textContent?.includes('开发此应用'))!
      fireEvent.click(item)
      await settle()
    }
    await open()
    expect(document.body.textContent).not.toContain(`v8 ${'ignore'}`)
    fireEvent.click(inDocument('[data-develop-cancel]'))
    await settle()
    expect(document.body.querySelector('[data-develop-dialog]')).toBeNull()

    harness.runtime.workspaces.stub('create', async () => { throw new Error('refused by host') })
    await open()
    fireEvent.click(inDocument('[data-develop-submit]'))
    await settle()
    expect(inDocument('[data-develop-dialog]')).not.toBeNull()
    expect(inDocument('[role="alert"]').textContent).toContain('refused by host')
    fireEvent.click(inDocument('[aria-label="Close"]'))
    await settle()
    expect(document.body.querySelector('[data-develop-dialog]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('binds the current page to the development session', async () => {
    const harness = await mountPanel()
    const sessionId = await harness.runtime.sessions.add({ id: 'dev-page-session' })
    harness.runtime.sessions.stubCreate(async () => sessionId)
    harness.runtime.workspaces.stub('create', async ({ path }) => ({ workspaceId: 'w-dev-page', path }) as never)
    register(harness, 'workbook', notePage())
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-menu]'))
    await settle()
    const item = [...document.body.querySelectorAll('button')].find(button => button.textContent?.includes('Develop this application') || button.textContent?.includes('开发此应用'))!
    fireEvent.click(item)
    await settle()
    fireEvent.click(inDocument('[data-develop-submit]'))
    await settle()
    // Creation alone must not hand the page to a Session the dock has not
    // displayed yet: a page command has no owner there.
    expect(harness.remote.setAppConversationContext).not.toHaveBeenCalledWith(sessionId, expect.anything())
    harness.remote.completePageCommand.mockClear()
    harness.stream().push({ kind: 'page-command', command: { commandId: 'pc-before', sessionId, action: 'open', appId: 'workbook', view: 'list' } })
    await settle()
    // No client owns that Session yet, so the command is left unanswered for
    // the host's own timeout instead of being executed against the page.
    expect(harness.remote.completePageCommand).not.toHaveBeenCalled()
    // Opening the Session is the display point; the page follows it.
    fireEvent.click(inDocument('[data-develop-open]'))
    await settle()
    expect(harness.remote.setAppConversationContext).toHaveBeenLastCalledWith(sessionId, expect.objectContaining({
      appId: 'workbook',
      label: '笔记 n1',
      view: 'list',
      draftId: 'draft-1',
      hasUnsavedChanges: true,
    }))
    harness.remote.completePageCommand.mockClear()
    harness.stream().push({ kind: 'page-command', command: { commandId: 'pc-dev', sessionId, action: 'open', appId: 'workbook', view: 'list' } })
    await settle()
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-dev', true)
    await harness.runtime.dispose()
  })

  it('drops a development Session’s page pointer when the dock closes', async () => {
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({
      developmentSessions: [{ appId: 'workbook', sessionId: 'dev-close' }],
      dockExpanded: true,
    }))
    const harness = await mountPanel()
    await harness.runtime.sessions.add({ id: 'dev-close' })
    register(harness, 'workbook', notePage())
    renderPanel(harness)
    await settle()
    if (document.body.querySelector('[data-app-conversation-pane]') === null) {
      fireEvent.click(inDocument('[data-sidebar-right-expand]'))
      await settle()
    }
    fireEvent.click(inDocument('[data-app-dock-tab="dev-close"]'))
    await settle()
    expect(harness.remote.setAppConversationContext).toHaveBeenLastCalledWith('dev-close', expect.objectContaining({ appId: 'workbook' }))
    harness.remote.setAppConversationContext.mockClear()
    fireEvent.click(inDocument('[data-app-conversation-close]'))
    await new Promise<void>(resolve => { setTimeout(() => { resolve() }, 320) })
    await settle()
    expect(harness.remote.setAppConversationContext).toHaveBeenLastCalledWith('dev-close', null)
    await harness.runtime.dispose()
  })

  it('creates the dedicated conversation on first use and shows the current-page chip', async () => {
    const harness = await mountPanel()
    const sessionId = await harness.runtime.sessions.add({ id: 'app-conversation' })
    harness.runtime.sessions.stubCreate(async () => sessionId)
    register(harness, 'workbook', notePage())
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()
    expect(document.body.querySelector('[data-app-conversation-setup]')).toBeNull()
    expect(document.body.querySelector('[data-app-conversation-pane]')).not.toBeNull()
    expect(harness.remote.setAppConversationContext).toHaveBeenLastCalledWith(sessionId, {
      appId: 'workbook',
      label: '笔记 n1',
      record: { appId: 'workbook', kind: 'note', id: 'n1' },
      view: 'list',
      draftId: 'draft-1',
      selection: [{ appId: 'workbook', kind: 'note', id: 'n1' }],
      filters: { status: 'open' },
      visibleRange: { from: '2026-01-01', to: '2026-01-31' },
      hasUnsavedChanges: true,
    })
    const contextTab = inDocument('[data-app-dock-tab]')
    expect(contextTab).toBeTruthy()
    // Host page commands are answered only by the client that owns the app
    // conversation Session.
    harness.remote.completePageCommand.mockClear()
    harness.stream().push({ kind: 'page-command', command: { commandId: 'pc-other', sessionId: 'other', action: 'open', appId: 'workbook' } })
    await settle()
    expect(harness.remote.completePageCommand).not.toHaveBeenCalled()
    harness.stream().push({ kind: 'page-command', command: { commandId: 'pc-owner', sessionId, action: 'open', appId: 'workbook', view: 'list' } })
    await settle()
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-owner', true)
    harness.stream().push({ kind: 'page-command', command: { commandId: 'pc-record', sessionId, action: 'open', appId: 'workbook', record: { kind: 'note', id: 'n1' } } })
    await settle()
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-record', true)
    fireEvent.click(inDocument('[data-app-context-remove]'))
    await settle()
    expect(harness.remote.setAppConversationContext).toHaveBeenLastCalledWith(sessionId, null)
    expect(inDocument('[data-app-context-bar]').getAttribute('data-enabled')).toBe('false')
    fireEvent.click(inDocument('[data-app-context-restore]'))
    await settle()
    expect(inDocument('[data-app-context-bar]').getAttribute('data-enabled')).toBe('true')
    expect(harness.remote.setAppConversationContext).toHaveBeenLastCalledWith(sessionId, expect.objectContaining({ appId: 'workbook' }))
    // The expand button hides while the dock is open (like the platform right
    // Sidebar); the strip's collapse closes it; the remembered target then
    // reopens without a second setup.
    fireEvent.click(inDocument('[data-app-conversation-close]'))
    await new Promise<void>(resolve => { setTimeout(() => { resolve() }, 320) })
    await settle()
    expect(document.body.querySelector('[data-app-conversation-pane]')).toBeNull()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    expect(document.body.querySelector('[data-app-conversation-pane]')).not.toBeNull()
    fireEvent.click(inDocument('[data-app-conversation-close]'))
    await new Promise<void>(resolve => { setTimeout(() => { resolve() }, 320) })
    await settle()
    expect(document.body.querySelector('[data-app-conversation-pane]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('closes a Session tab without deleting it and reopens it from the add menu', async () => {
    const harness = await mountPanel()
    const sessionId = await harness.runtime.sessions.add({ id: 'app-conversation' })
    harness.runtime.sessions.stubCreate(async () => sessionId)
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()
    expect(document.querySelectorAll('[data-app-dock-tab]').length).toBe(1)
    fireEvent.click(inDocument('[data-app-dock-close]'))
    await settle()
    expect(document.querySelectorAll('[data-app-dock-tab]').length).toBe(0)
    expect(inDocument('[data-app-dock-empty]')).toBeTruthy()
    fireEvent.click(inDocument('[data-app-dock-new]'))
    await settle()
    const menu = inDocument('[role="menu"]')
    const openItem = [...menu.querySelectorAll('[role="menuitem"]')].find(item => item.textContent?.includes('Application area session'))
    expect(openItem).toBeTruthy()
    fireEvent.click(openItem as HTMLElement)
    await settle()
    expect(document.querySelectorAll('[data-app-dock-tab]').length).toBe(1)
    expect(document.body.querySelector('[data-app-conversation-pane]')).not.toBeNull()
    await harness.runtime.dispose()
  })

  it('resizes the dock from its full-height edge and jumps to the active Session', async () => {
    const opened: string[] = []
    const harness = await mountPanel(undefined, (ctx) => {
      ctx.provide('uiWorkspace', { openSession: (sessionId: string) => { opened.push(sessionId) } } as never)
    })
    const sessionId = await harness.runtime.sessions.add({ id: 'app-conversation' })
    harness.runtime.sessions.stubCreate(async () => sessionId)
    register(harness, 'workbook', notePage())
    const panel = renderPanel(harness)
    await settle()
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()
    const body = inDocument('[data-app-dock-body]')
    expect(body.style.width).toBe('522px')
    const handle = inDocument('[data-app-dock-resize]')
    expect(handle.className).toContain('dockResize')
    const capture = { has: true }
    Object.assign(handle, {
      setPointerCapture: () => {},
      hasPointerCapture: () => capture.has,
      releasePointerCapture: () => {},
    })
    fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientX: 1000 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 900 })
    await new Promise<void>(resolve => { requestAnimationFrame(() => { resolve() }) })
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 900 })
    await settle()
    expect(inDocument('[data-app-dock-body]').style.width).toBe('622px')
    expect(handle.getAttribute('role')).toBe('separator')
    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    await settle()
    expect(inDocument('[data-app-dock-body]').style.width).toBe('632px')
    fireEvent.click(inDocument('[data-app-dock-open-session]'))
    await settle()
    expect(opened).toContain(sessionId)
    expect(panel).toBeTruthy()
    await harness.runtime.dispose()
  })

  it('closes other dock tabs and tabs to the right from the tab menu', async () => {
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({
      developmentSessions: [{ appId: 'workbook', sessionId: 'dev-1' }],
    }))
    const harness = await mountPanel()
    await harness.runtime.sessions.add({ id: 'dev-1' })
    const appSession = await harness.runtime.sessions.add({ id: 'app-conversation' })
    harness.runtime.sessions.stubCreate(async () => appSession)
    register(harness, 'workbook', notePage())
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    // The existing development Session lets the dock open without a first-use
    // area conversation; that conversation is still an explicit empty-pane action.
    fireEvent.click(inDocument('[data-app-dock-empty-new]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()
    expect(inDocument('[data-app-dock-tab="dev-1"]')).toBeTruthy()
    const appTab = inDocument(`[data-app-dock-tab="${appSession}"]`)
    fireEvent.contextMenu(appTab, { clientX: 40, clientY: 60 })
    fireEvent.click([...inDocument('[role="menu"]').querySelectorAll('[role="menuitem"]')]
      .find(item => item.textContent === 'Close other sessions') as HTMLElement)
    await settle()
    expect(document.querySelector('[data-app-dock-tab="dev-1"]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('closes dock tabs to the right from the tab menu', async () => {
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({
      developmentSessions: [{ appId: 'workbook', sessionId: 'dev-1' }],
    }))
    const harness = await mountPanel()
    await harness.runtime.sessions.add({ id: 'dev-1' })
    const appSession = await harness.runtime.sessions.add({ id: 'app-conversation' })
    harness.runtime.sessions.stubCreate(async () => appSession)
    register(harness, 'workbook', notePage())
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-dock-empty-new]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()
    const appTab = inDocument(`[data-app-dock-tab="${appSession}"]`)
    fireEvent.contextMenu(appTab, { clientX: 40, clientY: 60 })
    fireEvent.click([...inDocument('[role="menu"]').querySelectorAll('[role="menuitem"]')]
      .find(item => item.textContent === 'Close sessions to the right') as HTMLElement)
    await settle()
    expect(document.querySelector('[data-app-dock-tab="dev-1"]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('ignores a second submit while the workspace creation is in flight', async () => {
    const harness = await mountPanel()
    const sessionId = await harness.runtime.sessions.add({ id: 'app-conversation' })
    harness.runtime.sessions.stubCreate(async () => sessionId)
    const gate = Promise.withResolvers<void>()
    harness.runtime.workspaces.stub('create', async ({ path }) => {
      await gate.promise
      return { workspaceId: 'w-app', path } as never
    })
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    const form = inDocument('[data-app-conversation-setup]')!
    fireEvent.submit(form)
    await settle()
    fireEvent.submit(form)
    await settle()
    expect(harness.runtime.workspaces.calls.filter(call => call.method === 'create')).toHaveLength(1)
    gate.resolve()
    await settle()
    expect(document.body.querySelector('[data-app-conversation-setup]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('reports a failed first-use workspace creation and keeps the setup dialog open', async () => {
    const harness = await mountPanel()
    harness.runtime.workspaces.stub('create', async () => { throw new Error('cannot create workspace') })
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()
    expect(document.body.querySelector('[data-app-conversation-setup]')).not.toBeNull()
    expect(inDocument('[data-app-conversation-setup-error]')!.textContent).toContain('cannot create workspace')
    await harness.runtime.dispose()
  })

  it('labels the rail entry from the dictionary', async () => {
    const harness = await mountPanel()
    const entries = harness.runtime.ctx.slots.entries('sidebar.panellist')
    const label = entries[0]?.options.label
    expect(resolveSlotLabel(label)).toBe('Applications')
    await harness.runtime.dispose()
  })

  it('says it is reading while the first list read is still out', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockReturnValue(new Promise(() => {}))
    })
    renderPanel(harness)
    // "Not known yet" is not "nothing runs": neither the surface nor the
    // navigation claims the host has no applications.
    expect(inDocument('[data-app-loading]').textContent).toBe('Reading…')
    expect(inDocument('[data-app-tabs-empty]').textContent).toBe('Reading…')
    fireEvent.click(inDocument('[data-app-all]'))
    expect(inDocument('[data-app-apps-empty]').textContent).toBe('Reading…')
    await harness.runtime.dispose()
  })

  it('says the host runs nothing when the list is empty', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([]))
    })
    renderPanel(harness)
    await settle()
    const empty = inDocument('[data-app-state="empty"]')
    expect(empty.textContent).toContain('This host runs no applications')
    // Nothing to open does not mean nothing to manage: the state's own action
    // opens the management list, which says the same thing.
    fireEvent.click(inDocument('[data-app-all]'))
    expect(inDocument('[data-app-apps-empty]').textContent).toBe('No application provides a page yet')
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(within(empty).getByRole('button', { name: 'Manage applications' }))
    expect(document.body.querySelector('[data-manage-page]')).not.toBeNull()
    expect(document.body.querySelector('[data-manage-row]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('renders the saved pinned order, appends a new application and ignores a removed id', async () => {
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({
      pinned: ['info-hub', 'gone', 'workbook'],
    }))
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([
        app('workbook', 'available'), app('disk-analysis', 'available'), app('info-hub', 'available'),
      ]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    register(harness, 'disk-analysis', markerPage('disk'))
    register(harness, 'info-hub', markerPage('info'))
    const panel = renderPanel(harness)
    await settle()
    expect([...nav(panel).querySelectorAll('[data-app-tab]')].map(row => row.getAttribute('data-app-tab')))
      .toEqual(['info-hub', 'workbook'])
    await harness.runtime.dispose()
  })

  it('says no application provides a page, and still offers the way into management', async () => {
    const harness = await mountPanel()
    renderPanel(harness)
    await settle()
    const state = inDocument('[data-app-state="no-page"]')
    expect(state.textContent).toContain('None of these applications registers a page')
    expect(within(state).getByRole('button', { name: 'Manage applications' })).toBeDefined()
    expect(inDocument('[data-app-tabs-empty]').textContent).toBe('No application provides a page yet')
    await harness.runtime.dispose()
  })

  it('shows an application whose page is gone as such, with the management way in', async () => {
    // The human was on an application whose page package has not loaded (or was
    // unloaded): the place is kept, and the surface says what is missing.
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({ lastAppId: 'info-hub' }))
    const harness = await mountPanel()
    renderPanel(harness)
    await settle()
    const state = inDocument('[data-app-state="no-view"]')
    expect(state.textContent).toContain('This application registers no page')
    expect(within(state).getByRole('button', { name: 'Manage applications' })).toBeDefined()
    await harness.runtime.dispose()
  })
})

describe('page props', () => {
  it('gives pages a read-only application name resolver', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', {
      name: 'Workbook',
      Component: (props: ApplicationViewProps) => (
        <span data-name={props.applicationName?.('info-hub') ?? 'none'} data-missing={props.applicationName?.('missing') ?? 'none'}>names</span>
      ),
    })
    register(harness, 'info-hub', { name: 'Info Hub', Component: () => <p /> })
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-tab="workbook"]'))
    await settle()
    expect(inDocument('[data-name]').getAttribute('data-name')).toBe('Info Hub')
    expect(inDocument('[data-name]').getAttribute('data-missing')).toBe('none')
    await harness.runtime.dispose()
  })
})

describe('registered views', () => {
  it('renders the registered page with the shell props and its own view state', async () => {
    const harness = await mountPanel()
    const registry = harness.runtime.ctx.applicationViews
    const seen: ApplicationViewProps[] = []
    const dispose = register(harness, 'workbook', {
      name: 'Notebook',
      Component: (viewProps) => {
        seen.push(viewProps)
        return <p data-testid="view-body">{viewProps.running ? 'busy' : 'idle'}</p>
      },
    })
    const panel = renderPanel(harness)
    await settle()
    expect(panel.view.getByTestId('view-body').textContent).toBe('idle')
    expect(navRow(panel, 'workbook').textContent).toContain('Notebook')
    const props = seen.at(-1)
    expect(props?.running).toBe(false)
    // The page's own view state is the store of ITS registration.
    expect(props?.ui).toBe(registry.state('workbook'))
    await props?.call('write', { text: 'hi' })
    expect(harness.remote.call).toHaveBeenCalledWith('workbook', 'write', { text: 'hi' }, expect.any(String), undefined)
    // The page's change subscription is the shell's own fan.
    const listener = vi.fn()
    const off = props?.onChanged(listener)
    harness.stream().push({ kind: 'changed', appId: 'workbook' })
    await settle()
    expect(listener).toHaveBeenCalledTimes(1)
    off?.()
    dispose()
    await settle()
    expect(registry.views().size).toBe(0)
    await harness.runtime.dispose()
  })

  it('shows a page registered after the area was already rendered, and keeps the place when it leaves', async () => {
    const harness = await mountPanel()
    const panel = renderPanel(harness)
    await settle()
    expect(inDocument('[data-app-state="no-page"]')).toBeDefined()
    const dispose = register(harness, 'workbook', markerPage('late'))
    await settle()
    expect(panel.view.getByTestId('late-page')).toBeDefined()
    dispose()
    await settle()
    // The place survives the registration leaving: the frame still says which
    // application the area is on, the surface says it has no page, and the
    // navigation (which lists pages) no longer offers a row for it.
    expect(inDocument('[data-app-state="no-view"]')).toBeDefined()
    expect(inDocument('[data-app-frame]').getAttribute('data-app-id')).toBe('workbook')
    expect(nav(panel).querySelector('[data-app-tab="workbook"]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('keeps each application’s view state to itself across a switch away and back', async () => {
    const harness = await mountPanel()
    const registry = harness.runtime.ctx.applicationViews
    const pageOf = (appId: string) => ({
      Component: (props: ApplicationViewProps) => (
        <div data-testid={`${appId}-page`}>
          <p data-testid={`${appId}-draft`}>{String(props.ui.getSnapshot().draft ?? '')}</p>
          <button type="button" onClick={() => { props.ui.set({ draft: `${appId} draft` }) }}>{`edit ${appId}`}</button>
        </div>
      ),
    })
    register(harness, 'workbook', pageOf('workbook'))
    register(harness, 'disk-analysis', pageOf('disk-analysis'))
    const panel = renderPanel(harness)
    await settle()
    fireEvent.click(panel.view.getByRole('button', { name: 'edit workbook' }))
    fireEvent.click(navRow(panel, 'disk-analysis'))
    // The next application starts from its own state, not from the last page's.
    expect(panel.view.getByTestId('disk-analysis-draft').textContent).toBe('')
    fireEvent.click(panel.view.getByRole('button', { name: 'edit disk-analysis' }))
    fireEvent.click(navRow(panel, 'workbook'))
    // Unmounting is not forgetting: the human's choices are still there.
    expect(panel.view.getByTestId('workbook-draft').textContent).toBe('workbook draft')
    expect(registry.state('workbook').getSnapshot()).toEqual({ draft: 'workbook draft' })
    expect(registry.state('disk-analysis').getSnapshot()).toEqual({ draft: 'disk-analysis draft' })
    await harness.runtime.dispose()
  })
})

describe('the page reference source', () => {
  it('offers the page a registered page reports, and clears it when that page unmounts', async () => {
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({
      appConversation: { workspaceId: 'workspace-1', sessionId: 'session-1' },
      appConversations: [{ workspaceId: 'workspace-1', sessionId: 'session-1' }],
    }))
    const harness = await mountWithTriggers()
    const panel = renderPanel(harness)
    await settle()
    // Nothing is offered while no page is mounted.
    expect(harness.registered).toHaveLength(2)
    expect(await rows(pageSource(harness))).toEqual([])
    const dispose = register(harness, 'workbook', notePage())
    await settle()
    expect(panel.view.getByTestId('view-body')).toBeDefined()
    expect(await rows(pageSource(harness))).toEqual([{
      name: '笔记 n1',
      description: '笔记页选中',
      value: '@page:workbook:note:n1',
      section: 'Current page',
    }])

    // The page leaves the area: its effect cleanup clears the page with it.
    dispose()
    await settle()
    expect(await rows(pageSource(harness))).toEqual([])
    await harness.runtime.dispose()
    // The registration is the injected scope's effect: it leaves with the shell.
    expect(harness.registered).toEqual([])
  })

  it('mounts without a trigger registry, offering nothing and failing nothing', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    expect(panel.view.getByTestId('workbook-page')).toBeDefined()
    await harness.runtime.dispose()
  })
})

describe('the application reference source', () => {
  it('offers every available application and omits the one the page row already represents', async () => {
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({
      appConversation: { workspaceId: 'workspace-1', sessionId: 'session-1' },
      appConversations: [{ workspaceId: 'workspace-1', sessionId: 'session-1' }],
    }))
    const harness = await mountWithTriggers()
    register(harness, 'workbook', notePage())
    register(harness, 'disk-analysis', markerPage('disk', 'Disk analysis'))
    register(harness, 'info-hub', markerPage('hub', 'Info hub'))
    renderPanel(harness)
    await settle()
    expect((await rows(applicationSource(harness))).map(row => row.value)).toEqual([
      '@app:disk-analysis',
      '@app:info-hub',
    ])
    await harness.runtime.dispose()
  })

  it('keeps the current application for an ordinary Session with no page row', async () => {
    const harness = await mountWithTriggers()
    register(harness, 'workbook', notePage())
    register(harness, 'disk-analysis', markerPage('disk', 'Disk analysis'))
    renderPanel(harness)
    await settle()
    // The ordinary Session is not a page owner, so no page row exists.
    expect(await rowsFor(pageSource(harness), 'ordinary-1')).toEqual([])
    // The page's application must still be reachable through the app row.
    expect((await rowsFor(applicationSource(harness), 'ordinary-1')).map(row => row.value)).toEqual([
      '@app:workbook',
      '@app:disk-analysis',
      '@app:info-hub',
    ])
    await harness.runtime.dispose()
  })
})

describe('the application tabs and the header', () => {
  it('moves the selection with the keyboard and scrolls the active tab into view', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    register(harness, 'disk-analysis', markerPage('disk', 'Disk analysis'))
    register(harness, 'info-hub', markerPage('info'))
    const panel = renderPanel(harness)
    await settle()
    const scroll = vi.fn()
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll })
    try {
      fireEvent.keyDown(navRow(panel, 'workbook'), { key: 'ArrowRight' })
      await settle()
      expect(navRow(panel, 'disk-analysis').getAttribute('aria-selected')).toBe('true')
      expect(document.activeElement).toBe(navRow(panel, 'disk-analysis'))
      expect(navRow(panel, 'disk-analysis').getAttribute('tabindex')).toBe('0')
      fireEvent.keyDown(navRow(panel, 'disk-analysis'), { key: 'End' })
      await settle()
      expect(navRow(panel, 'info-hub').getAttribute('aria-selected')).toBe('true')
      fireEvent.keyDown(navRow(panel, 'info-hub'), { key: 'Home' })
      await settle()
      expect(navRow(panel, 'workbook').getAttribute('aria-selected')).toBe('true')
      expect(scroll).toHaveBeenCalled()
    } finally {
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView
    }
    await harness.runtime.dispose()
  })

  it('opens the complete application list from the header and pins management at its footer', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    register(harness, 'disk-analysis', markerPage('disk', 'Disk analysis'))
    const panel = renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-all]'))
    const list = inDocument('[data-app-apps-panel]')
    // Every page application is present, fixed or not, plus management.
    expect(within(list).getByRole('button', { name: 'workbook title' })).toBeDefined()
    expect(within(list).getByRole('button', { name: 'Disk analysis' })).toBeDefined()
    expect(within(list).getByRole('button', { name: 'Manage applications' })).toBeDefined()
    expect(inDocument('[data-app-pin-toggle="workbook"]').getAttribute('aria-pressed')).toBe('true')
    fireEvent.keyDown(document, { key: 'Escape' })
    await settle()
    expect(document.body.querySelector('[data-app-apps-panel]')).toBeNull()
    expect(document.activeElement).toBe(inDocument('[data-app-all]'))
    openManageList(panel)
    await settle()
    expect(inDocument('[data-manage-row="workbook"]')).not.toBeNull()
    await harness.runtime.dispose()
  })

  it('closes the application list on an outside press or a second trigger click', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-all]'))
    expect(inDocument('[data-app-apps-panel]')).not.toBeNull()
    // A press inside the panel and an unrelated key must not close it.
    fireEvent.pointerDown(inDocument('[data-app-apps-panel]'))
    fireEvent.keyDown(document, { key: 'Enter' })
    await settle()
    expect(inDocument('[data-app-apps-panel]')).not.toBeNull()
    fireEvent.pointerDown(document.body)
    await settle()
    expect(document.body.querySelector('[data-app-apps-panel]')).toBeNull()
    // The current application's row closes the panel without switching.
    fireEvent.click(inDocument('[data-app-all]'))
    fireEvent.click(inDocument('[data-app-apps-row="workbook"]'))
    await settle()
    expect(document.body.querySelector('[data-app-apps-panel]')).toBeNull()
    expect(navRow(panel, 'workbook').getAttribute('aria-selected')).toBe('true')
    // The trigger toggles closed too.
    fireEvent.click(inDocument('[data-app-all]'))
    expect(inDocument('[data-app-apps-panel]')).not.toBeNull()
    fireEvent.click(inDocument('[data-app-all]'))
    await settle()
    expect(document.body.querySelector('[data-app-apps-panel]')).toBeNull()
    await harness.runtime.dispose()
  })
})
