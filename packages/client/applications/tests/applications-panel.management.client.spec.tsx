// @vitest-environment jsdom
import { useEffect, useState } from 'react'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { apply as applyLocale, inject as localeInject } from '@deepseek-ai/dsh-client-locale/client'
import type { ILayout } from '@deepseek-ai/dsh-client-ui-layout/client'
import { type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { AppDataRestorePreview, AppDataRestoreResult, AppInfo, AppOp, CallOutcome, CapabilityGrant, DelegationInfo, HistoryRecord, TaskSnapshot } from '@matrix1001/dsh-application-harness-host-bridge/client'
import { apply, inject } from '../src/client/index.ts'
import { en, zh } from '../src/client/locales.ts'
import type { ApplicationSettingsProps, ApplicationViewProps } from '../src/client/contract.ts'
import { ok, carrierFailure, app, op, record, grant, markerPage, actionPage, draftPage, LingerWatch, delegationRecord, fakeRemote, mountPanel, settle, renderPanel, register, navRow, nav, inDialog, inDocument, confirmDataAction, openManageList } from './applications-panel.helpers.tsx'
import { installPanelHooks } from './applications-panel.helpers.tsx'
installPanelHooks()

describe('the management dialog', () => {
  it('previews and restores one application from a whole-database backup', async () => {
    const backupPath = '/tmp/app-data.sqlite.before-import-restore'
    const harness = await mountPanel((remote) => {
      remote.dataInfo.mockResolvedValue(ok({
        appId: 'workbook', path: '/tmp/app-data.sqlite', byteSize: 1024, schemaVersion: 2, documentCount: 1, collections: { notes: 3 },
        backups: [{ path: backupPath, byteSize: 2048, modifiedAt: 1 }], backupCount: 1,
      }))
      remote.dataRestorePreview.mockResolvedValue(ok<AppDataRestorePreview>({
        appId: 'workbook', backupPath, backupModifiedAt: 1, backupByteSize: 2048,
        documents: { backupOnly: 1, currentOnly: 1, modified: 1, unchanged: 0 },
        collections: { backupOnly: 0, currentOnly: 0, modified: 0, unchanged: 0 },
        conflicts: [{ kind: 'document', name: 'notes' }], conflictCount: 1, truncated: false, metaChanged: [], previewFingerprint: 'fingerprint', planId: 'plan_restore', expiresAt: Date.now() + 60_000,
      }))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    fireEvent.click(inDocument('[data-manage-tab="data"]'))
    await waitFor(() => expect(inDocument('[data-manage-data]')).toBeDefined())
    fireEvent.click(inDocument(`[data-manage-data-restore="${backupPath}"]`))
    await waitFor(() => expect(inDocument('[data-manage-data-restore-preview]')).toBeDefined())
    expect(harness.remote.dataRestorePreview).toHaveBeenCalledWith('workbook', backupPath)
    expect(inDocument('[data-manage-data-restore-conflicts]').textContent).toContain('notes')
    fireEvent.click(inDocument('[data-manage-data-restore-confirm]'))
    await waitFor(() => expect(document.body.querySelector('[data-data-confirm-dialog]')).not.toBeNull())
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Restore this backup?')
    await waitFor(() => expect(document.activeElement).toBe(document.body.querySelector('[data-data-confirm-no]')))
    fireEvent.keyDown(document.body.querySelector('[data-data-confirm-no]')!, { key: 'Escape' })
    await waitFor(() => expect(document.body.querySelector('[data-data-confirm-dialog]')).toBeNull())
    expect(harness.remote.dataRestore).not.toHaveBeenCalled()
    await confirmDataAction(inDocument('[data-manage-data-restore-confirm]'))
    await waitFor(() => expect(inDocument('[data-manage-data-restore-result]').textContent).toContain('/tmp/pre-restore.sqlite'))
    const restoreArgs = harness.remote.dataRestore.mock.calls[0]!
    expect(restoreArgs.slice(0, 2)).toEqual(['workbook', 'plan_restore'])
    expect(restoreArgs[2]).toEqual(expect.any(String))
    await harness.runtime.dispose()
  })

  it('handles restore preview failure, cancel, truncation and reload failure', async () => {
    const backupPath = '/tmp/app-data.sqlite.before-import-edge'
    const harness = await mountPanel((remote) => {
      remote.dataInfo.mockResolvedValue(ok({
        appId: 'workbook', path: '/tmp/app-data.sqlite', byteSize: 1024, schemaVersion: 2, documentCount: 1, collections: { notes: 3 },
        backups: [{ path: backupPath, byteSize: 2048, modifiedAt: 1 }], backupCount: 1,
      }))
      remote.dataRestorePreview
        .mockRejectedValueOnce(new Error('preview down'))
        .mockResolvedValue(ok<AppDataRestorePreview>({
          appId: 'workbook', backupPath, backupModifiedAt: 1, backupByteSize: 2048,
          documents: { backupOnly: 0, currentOnly: 1, modified: 1, unchanged: 0 },
          collections: { backupOnly: 0, currentOnly: 0, modified: 0, unchanged: 0 },
          conflicts: [{ kind: 'document', name: 'notes' }], conflictCount: 51, truncated: true, metaChanged: ['legacy'],
          previewFingerprint: 'fingerprint', planId: 'plan_restore', expiresAt: Date.now() + 60_000,
        }))
      remote.dataRestore.mockResolvedValue(ok<AppDataRestoreResult>({
        appId: 'workbook', restoredFrom: backupPath, backupPath: '/tmp/pre-restore.sqlite', documents: 1, collections: 0,
        reload: 'failed', reloadError: 'reload down',
      }))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    fireEvent.click(inDocument('[data-manage-tab="data"]'))
    await waitFor(() => expect(inDocument('[data-manage-data]')).toBeDefined())
    fireEvent.click(inDocument(`[data-manage-data-restore="${backupPath}"]`))
    await waitFor(() => expect(inDocument('[data-manage-data-restore-error]').textContent).toContain('preview down'))
    fireEvent.click(inDocument(`[data-manage-data-restore="${backupPath}"]`))
    await waitFor(() => expect(inDocument('[data-manage-data-restore-preview]')).toBeDefined())
    expect(inDocument('[data-manage-data-restore-truncated]').textContent).toContain('50')
    expect(inDocument('[data-manage-data-restore-meta]').textContent).toContain('1')
    fireEvent.click(inDocument('[data-manage-data-restore-cancel]'))
    expect(document.body.querySelector('[data-manage-data-restore-preview]')).toBeNull()
    fireEvent.click(inDocument(`[data-manage-data-restore="${backupPath}"]`))
    await waitFor(() => expect(inDocument('[data-manage-data-restore-preview]')).toBeDefined())
    harness.remote.dataRestore.mockRejectedValueOnce(new Error('restore down'))
    await confirmDataAction(inDocument('[data-manage-data-restore-confirm]'))
    await waitFor(() => expect(inDocument('[data-manage-data-restore-error]').textContent).toContain('restore down'))
    expect(inDocument('[data-manage-data-restore-error]').textContent).toContain('Restore failed')
    await confirmDataAction(inDocument('[data-manage-data-restore-confirm]'))
    await waitFor(() => expect(inDocument('[data-manage-data-restore-reload-failed]')).toBeDefined())
    fireEvent.click(inDocument('[data-manage-data-restore-reload-retry]'))
    await settle()
    await harness.runtime.dispose()
  })

  it('saves the area settings from the management entry', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-setting="area"]'))
    await settle()
    expect(inDocument('[data-area-settings]')).not.toBeNull()
    fireEvent.change(inDocument('[data-area-conversation-path]'), { target: { value: '/tmp/other' } })
    fireEvent.click(inDocument('[data-area-conversation-save]'))
    await settle()
    expect(harness.remote.setConversationWorkspace).toHaveBeenCalledWith('/tmp/other')
    fireEvent.click(inDocument('[data-area-conversation-reset]'))
    await settle()
    expect(harness.remote.setConversationWorkspace).toHaveBeenCalledWith(null)
    fireEvent.click(inDocument('[data-area-screenshot-toggle]'))
    await settle()
    expect(harness.remote.setScreenshotAllowed).toHaveBeenCalledWith(false)
    await harness.runtime.dispose()
  })

  it('lists every application the host runs, including the view-less ones, beside the detail', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    expect(document.body.querySelector('[data-manage-list]')).not.toBeNull()
    const ids = [...document.body.querySelectorAll('[data-manage-row]')].map(row => row.getAttribute('data-manage-row'))
    expect(ids).toEqual(['workbook', 'disk-analysis', 'info-hub'])
    expect(inDocument('[data-manage-row="workbook"]').textContent).toContain('workbook description')
    expect(inDocument('[data-manage-row="workbook"]').textContent).toContain('ready')
    // The row's content is its accessible name; no aria-label hides the status.
    expect(inDocument('[data-manage-row="workbook"]').getAttribute('aria-label')).toBeNull()
    expect(inDocument('[data-manage-row="workbook"]').textContent).not.toContain('no page')
    expect(inDocument('[data-manage-row="info-hub"]').textContent).toContain('info-hub description')
    expect(inDocument('[data-manage-row="info-hub"]').textContent).toContain('no page')
    // The list is persistent; selecting a row changes the subject of the
    // detail, not the application the area will return to.
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    expect(inDocument('[data-manage-list]')).not.toBeNull()
    expect(inDocument('[data-manage-detail]').getAttribute('data-app-id')).toBe('workbook')
    expect(inDocument('[data-manage-row="workbook"]').getAttribute('aria-current')).toBe('true')
    expect(inDocument('[data-manage-tab="status"]')).not.toBeNull()
    // Closing gives the page back exactly as it was.
    fireEvent.click(inDocument('[data-manage-return]'))
    expect(document.body.querySelector('[data-manage-page]')).toBeNull()
    expect(panel.view.getByTestId('workbook-page')).toBeDefined()
    await harness.runtime.dispose()
  })
  it('lists durable background tasks and cancels one from the tasks tab', async () => {
    const task: TaskSnapshot = {
      taskId: 'task-1', traceId: 'task-1', appId: 'workbook', kind: 'scan', title: 'Scan', origin: { kind: 'background' },
      state: 'running', startedAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      progress: { message: 'half', updatedAt: '2026-01-01T00:00:01.000Z' },
    }
    const harness = await mountPanel((remote) => {
      remote.tasks.mockResolvedValue(ok<readonly TaskSnapshot[]>([task]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    await settle()
    // The cross-application queue shows the live background task too.
    fireEvent.click(inDocument('[data-manage-queue="running"]'))
    await settle()
    expect(inDocument('[data-manage-background-task="task-1"]').textContent).toContain('Scan')
    fireEvent.click(inDocument('[data-manage-background-task="task-1"] [data-manage-background-task-cancel]'))
    await settle()
    expect(harness.remote.cancelTask).toHaveBeenCalledWith('workbook', 'task-1')
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    fireEvent.click(inDocument('[data-manage-tab="data"]'))
    await settle()
    expect(inDocument('[data-manage-background-task="task-1"]').textContent).toContain('half')
    fireEvent.click(inDocument('[data-manage-background-task-cancel]'))
    await settle()
    expect(harness.remote.cancelTask).toHaveBeenCalledWith('workbook', 'task-1')
    await harness.runtime.dispose()
  })

  it('shows the task-retry control when the task read fails, and retries it', async () => {
    const harness = await mountPanel((remote) => {
      remote.tasks.mockResolvedValueOnce(carrierFailure())
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    await settle()
    fireEvent.click(inDocument('[data-manage-queue="running"]'))
    await settle()
    fireEvent.click(inDocument('[data-manage-tasks-retry]'))
    await settle()
    expect(harness.remote.tasks).toHaveBeenCalledTimes(2)
    await harness.runtime.dispose()
  })

  it('enables and disables an application from its info tab', async () => {
    let activation: 'enabled' | 'disabled' = 'enabled'
    const harness = await mountPanel((remote) => {
      remote.list.mockImplementation(async () => ok<readonly AppInfo[]>([
        { ...app('workbook'), activation },
      ]))
      remote.setActivation.mockImplementation(async (_appId, next) => {
        activation = next
        return ok<readonly AppInfo[]>([{ ...app('workbook'), activation }])
      })
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    fireEvent.click(inDocument('[data-manage-tab="status"]'))
    expect(inDocument('[data-manage-activation]').getAttribute('data-activation')).toBe('enabled')
    fireEvent.click(inDocument('[data-manage-activation] button'))
    await settle()
    expect(harness.remote.setActivation).toHaveBeenCalledWith('workbook', 'disabled')
    expect(inDocument('[data-manage-activation]').getAttribute('data-activation')).toBe('disabled')
    expect(inDocument('[data-manage-activation] button')).toBeDefined()
    await harness.runtime.dispose()
  })

  it('shows the runtime/health/reason/detail projection and runs the explicit health check', async () => {
    let checked = false
    const degraded = {
      ...app('workbook'),
      health: 'degraded' as const,
      detail: 'the model is not configured',
    }
    const harness = await mountPanel((remote) => {
      remote.list.mockImplementation(async () => ok<readonly AppInfo[]>([checked ? degraded : app('workbook')]))
      remote.checkHealth.mockImplementation(async () => {
        checked = true
        return ok<readonly AppInfo[]>([degraded])
      })
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    const health = inDocument('[data-manage-health]')
    expect(health.getAttribute('data-runtime')).toBe('ready')
    expect(health.getAttribute('data-health')).toBe('ok')
    expect(health.getAttribute('data-activation')).toBe('enabled')
    expect(document.body.querySelector('[data-health-detail]')).toBeNull()
    fireEvent.click(inDocument('[data-health-check]'))
    await settle()
    expect(harness.remote.checkHealth).toHaveBeenCalledWith('workbook')
    expect(inDocument('[data-manage-health]').getAttribute('data-health')).toBe('degraded')
    expect(inDocument('[data-health-detail]').textContent).toContain('the model is not configured')
    await harness.runtime.dispose()
  })

  it('shows the check as running and reports a failed check on the header', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof harness.remote.checkHealth>>>()
    harness.remote.checkHealth.mockReturnValueOnce(pending.promise)
    fireEvent.click(inDocument('[data-health-check]'))
    await settle()
    expect((inDocument('[data-health-check]') as HTMLButtonElement).disabled).toBe(true)
    pending.resolve(carrierFailure<readonly AppInfo[]>())
    await settle()
    expect(inDocument('[data-health-error]')).toBeDefined()
    expect((inDocument('[data-health-check]') as HTMLButtonElement).disabled).toBe(false)
    await harness.runtime.dispose()
  })

  it('omits the health row while an application is not ready', async () => {
    const stopped = app('workbook', 'stopped')
    delete (stopped as { health?: 'ok' | 'degraded' }).health
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValueOnce(ok([{ ...stopped, activation: 'disabled', reason: 'platform.start-failed' }]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    expect(inDocument('[data-manage-info]').textContent).not.toContain('info.health')
    await harness.runtime.dispose()
  })

  it('lists runtime, health, reason and detail in the overview instead of a legacy status', async () => {
    const row = {
      ...app('workbook'),
      health: 'degraded' as const,
      reason: 'platform.updating' as const,
      detail: 'application data is being updated',
    }
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([row]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    fireEvent.click(inDocument('[data-manage-tab="status"]'))
    await settle()
    const info = inDocument('[data-manage-info]')
    expect(info.textContent).toContain('Runtime')
    expect(info.textContent).toContain('Health')
    expect(info.textContent).toContain('Platform updating')
    expect(inDocument('[data-health-reason-code]').textContent).toBe('platform.updating')
    expect(inDocument('[data-health-detail]').textContent).toContain('application data is being updated')
    await harness.runtime.dispose()
  })

  it('treats an explicit enable of a health-failed application as its restart', async () => {
    const failed = {
      ...app('workbook'),
      runtime: 'stopped' as const,
      activation: 'enabled' as const,
      health: 'degraded' as const,
      reason: 'platform.health-failed' as const,
      detail: 'git is missing',
    }
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([failed]))
      remote.setActivation.mockResolvedValue(ok<readonly AppInfo[]>([app('workbook')]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    // The header says why it is down; the app is still enabled.
    expect(inDocument('[data-manage-health]').getAttribute('data-reason')).toBe('platform.health-failed')
    expect(inDocument('[data-health-detail]').textContent).toContain('git is missing')
    fireEvent.click(inDocument('[data-manage-tab="status"]'))
    await settle()
    const activation = inDocument('[data-manage-activation]')
    expect(activation.getAttribute('data-activation')).toBe('enabled')
    fireEvent.click(within(activation).getByRole('button'))
    await settle()
    expect(harness.remote.setActivation).toHaveBeenCalledWith('workbook', 'enabled')
    await harness.runtime.dispose()
  })

  it('lists an in-flight task and cancels it from the tasks tab', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    // An idle application says so instead of showing an empty card list.
    fireEvent.click(inDocument('[data-manage-tab="data"]'))
    expect(inDocument('[data-manage-tasks-empty]')).toBeDefined()
    // Start a call from the debug form and hold it on the wire.
    fireEvent.click(inDocument('[data-manage-tab="status"]'))
    fireEvent.click(inDocument('[data-manage-debug-toggle]'))
    let finish: ((value: RemoteResult<CallOutcome>) => void) | undefined
    harness.remote.call.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    fireEvent.click(inDialog().getByRole('button', { name: 'Call' }))
    await settle()
    fireEvent.click(inDocument('[data-manage-tab="data"]'))
    await settle()
    const requestId = harness.remote.call.mock.calls.at(-1)?.[3]
    expect(typeof requestId).toBe('string')
    expect(document.body.querySelector('[data-manage-task]')).not.toBeNull()
    expect(inDocument('[data-manage-task]').textContent).toBeDefined()
    // The shell's watch fan feeds the same task view: a progress notice for
    // this call is shown beside it, not hidden.
    harness.stream().push({
      kind: 'progress',
      notice: { appId: 'workbook', op: 'write', callId: requestId ?? 'request', message: 'working' },
    })
    await settle()
    expect(inDocument('[data-manage-task-progress]').textContent).toContain('working')
    fireEvent.click(inDocument('[data-manage-task-cancel]'))
    await settle()
    expect(harness.remote.cancel).toHaveBeenCalledWith(requestId)
    finish?.({ ok: true, value: { callId: requestId ?? 'request', status: 'cancelled', error: { code: 'platform.cancelled', message: 'cancelled' } } })
    await settle()
    expect(document.body.querySelector('[data-manage-task]')).toBeNull()
    expect(document.body.querySelector('[data-manage-task-outcome]')?.textContent).toContain('cancelled')
    await harness.runtime.dispose()
  })

  it('shows an in-flight call across applications in the management list and cancels it', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    fireEvent.click(inDocument('[data-manage-tab="status"]'))
    fireEvent.click(inDocument('[data-manage-debug-toggle]'))
    let finish: ((value: RemoteResult<CallOutcome>) => void) | undefined
    harness.remote.call.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    fireEvent.click(inDialog().getByRole('button', { name: 'Call' }))
    await settle()
    fireEvent.click(inDocument('[data-manage-queue="running"]'))
    await settle()
    expect(document.body.querySelector('[data-manage-active-task]')).not.toBeNull()
    expect(inDocument('[data-manage-active-tasks]').textContent).toContain('workbook')
    const requestId = harness.remote.call.mock.calls.at(-1)?.[3]
    fireEvent.click(inDocument('[data-manage-active-task-cancel]'))
    await settle()
    expect(harness.remote.cancel).toHaveBeenCalledWith(requestId)
    finish?.({ ok: true, value: { callId: requestId ?? 'request', status: 'cancelled', error: { code: 'platform.cancelled', message: 'cancelled' } } })
    await settle()
    expect(document.body.querySelector('[data-manage-active-task]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('shows the settings tab only where settings are registered, and renders each application’s own', async () => {
    const harness = await mountPanel()
    const registry = harness.runtime.ctx.applicationViews
    const settingsSeen: ApplicationSettingsProps[] = []
    register(harness, 'workbook', {
      Component: () => <p data-testid="workbook-page">workbook page</p>,
      Settings: (props) => {
        settingsSeen.push(props)
        return <p data-testid="workbook-settings">{`${props.appId} settings`}</p>
      },
    })
    // Settings alone is a registration too: no page, still manageable here.
    register(harness, 'info-hub', {
      Settings: (props) => {
        settingsSeen.push(props)
        return <p data-testid="info-settings">{`${props.appId} settings`}</p>
      },
    })
    registry.state('workbook').set({ tab: 'calendar' })
    const panel = renderPanel(harness)
    await settle()
    expect(panel.view.getByTestId('workbook-page')).toBeDefined()
    openManageList(panel)
    // An application with settings offers the settings area; the page opens on
    // its status area like every other application.
    fireEvent.click(inDocument('[data-manage-row="info-hub"]'))
    await settle()
    expect(inDocument('[data-manage-tab="settings"]')).not.toBeNull()
    fireEvent.click(inDocument('[data-manage-tab="settings"]'))
    await settle()
    expect(document.body.querySelector('[data-manage-settings]')).not.toBeNull()
    expect(inDialog().getByTestId('info-settings').textContent).toBe('info-hub settings')
    const infoProps = settingsSeen.at(-1)
    expect(infoProps?.appId).toBe('info-hub')
    // The settings carry THAT application's own view state and call face…
    expect(infoProps?.ui).toBe(registry.state('info-hub'))
    expect(infoProps?.ui.getSnapshot()).toEqual({})
    await infoProps?.call('scan', {})
    expect(harness.remote.call).toHaveBeenCalledWith('info-hub', 'scan', {}, expect.any(String), undefined)
    // …and managing another application never switches the page underneath.
    expect(panel.view.getByTestId('workbook-page')).toBeDefined()
    expect(inDocument('[data-app-frame]').getAttribute('data-app-id')).toBe('workbook')
    // An application without settings has no settings tab; its detail keeps
    // the status area, and the list is still there to switch back.
    fireEvent.click(inDocument('[data-manage-row="disk-analysis"]'))
    await settle()
    expect(document.body.querySelector('[data-manage-tab="settings"]')).toBeNull()
    expect(inDocument('[data-manage-tab="status"]').getAttribute('aria-selected')).toBe('true')
    // The workbook's settings see the workbook's own state, not the other's.
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    fireEvent.click(inDocument('[data-manage-tab="settings"]'))
    await settle()
    expect(inDialog().getByTestId('workbook-settings').textContent).toBe('workbook settings')
    expect(settingsSeen.at(-1)?.ui).toBe(registry.state('workbook'))
    expect(settingsSeen.at(-1)?.ui.getSnapshot()).toEqual({ tab: 'calendar' })
    await harness.runtime.dispose()
  })

  it('restores the surface scroll for the view a page reports', async () => {
    // jsdom computes no layout: the heights the framework's clamp reads are
    // stubbed for this case only.
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight')
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 1000 })
    try {
      const harness = await mountPanel()
      // A page shaped like a real one: it reports which view it draws and when
      // that view is ready; a tab switch is a NEW key.
      register(harness, 'workbook', {
        Component: (props) => {
          const [tab, setTab] = useState('a')
          useEffect(() => props.viewport.report({ key: `tab:${tab}`, ready: true }), [props.viewport, tab])
          return (
            <button type="button" data-switch-tab onClick={() => { setTab(tab === 'a' ? 'b' : 'a') }}>
              {tab}
            </button>
          )
        },
      })
      const panel = renderPanel(harness)
      await settle()
      const surface = inDocument('[data-app-surface]')
      act(() => {
        surface.scrollTop = 300
        surface.dispatchEvent(new Event('scroll'))
      })
      // Another view: it starts at its own position (nowhere), never the other's.
      const switchTab = (): HTMLElement => panel.container.querySelector('[data-switch-tab]') as HTMLElement
      fireEvent.click(switchTab())
      await settle()
      expect(inDocument('[data-app-surface]').scrollTop).toBe(0)
      // Back to the first view: its position comes back.
      fireEvent.click(switchTab())
      await settle()
      expect(inDocument('[data-app-surface]').scrollTop).toBe(300)
      await harness.runtime.dispose()
    } finally {
      if (original === undefined) delete (HTMLElement.prototype as { scrollHeight?: unknown }).scrollHeight
      else Object.defineProperty(HTMLElement.prototype, 'scrollHeight', original)
    }
  })

  it('hands a page the same viewport face across repaints, and one per application', async () => {
    const harness = await mountPanel()
    const seen: ApplicationViewProps[] = []
    register(harness, 'workbook', {
      Component: (props) => {
        seen.push(props)
        return <p data-testid="workbook-page">workbook</p>
      },
    })
    const panel = renderPanel(harness)
    await settle()
    expect(seen.length).toBeGreaterThan(0)
    // A repaint (a frame the panel renders for) reaches the page with the SAME
    // reporting face: a page keys an effect on it, so a fresh object per render
    // would re-report every view on every repaint.
    act(() => {
      harness.stream().push({ kind: 'progress', notice: { appId: 'workbook', op: 'write', callId: 'call-1', message: 'working' } })
    })
    await settle()
    expect(seen.length).toBeGreaterThan(1)
    expect(seen.at(-1)?.viewport).toBe(seen[0]?.viewport)
    // …and a different application gets its own face.
    expect(await panel.view.getByTestId('workbook-page').textContent).toBe('workbook')
    await harness.runtime.dispose()
  })

  it('hands a settings page stable bindings: a repaint is not a reason to read again', async () => {
    const harness = await mountPanel()
    const reads: string[] = []
    // A settings page shaped like a real one: subscribe once, read on mount,
    // both keyed on the props' own function identities.
    register(harness, 'info-hub', {
      Settings: (props: ApplicationSettingsProps) => {
        const [value, setValue] = useState('')
        useEffect(() => {
          let live = true
          const load = async (): Promise<void> => {
            reads.push('settings')
            const outcome = await props.call('settings', {})
            if (live) setValue(outcome.status)
          }
          const off = props.onChanged(() => { void load() })
          void load()
          return () => { live = false; off() }
        }, [props.call, props.onChanged])
        return <p data-testid="info-settings">{value}</p>
      },
    })
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="info-hub"]'))
    await settle()
    expect(inDialog().getByTestId('info-settings').textContent).toBe('success')
    expect(reads).toHaveLength(1)
    // A frame that is NOT this application's change (a progress notice) still
    // repaints the dialog and rebuilds the props object around the bindings.
    act(() => {
      harness.stream().push({ kind: 'progress', notice: { appId: 'workbook', op: 'write', callId: 'call-9', message: 'working' } })
    })
    await settle()
    expect(reads).toHaveLength(1)
    // The application's own change notification is the one thing that re-reads.
    act(() => { harness.stream().push({ kind: 'changed', appId: 'info-hub' }) })
    await settle()
    expect(reads).toHaveLength(2)
    await harness.runtime.dispose()
  })

  it('opens the current application’s settings straight from the header menu', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', {
      Component: () => <p data-testid="workbook-page">workbook page</p>,
      Settings: (props) => <p data-testid="workbook-settings">{props.appId}</p>,
    })
    const panel = renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-menu]'))
    // Escape closes the manage menu without opening anything.
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.body.querySelector('[data-manage-page]')).toBeNull()
    fireEvent.click(inDocument('[data-app-menu]'))
    fireEvent.click(panel.view.getByRole('menuitem', { name: 'Settings' }))
    expect(document.body.querySelector('[data-manage-settings]')).not.toBeNull()
    expect(inDialog().getByTestId('workbook-settings').textContent).toBe('workbook')
    fireEvent.click(inDocument('[data-manage-return]'))
    // The header's own management trigger is hidden while the page shows, so
    // the page gives focus back to the application it returns to: its tab.
    await waitFor(() => expect(document.activeElement).toBe(inDocument('[data-app-tab-active]')))
    // The same menu's debug entry opens THIS application's info tab, where the
    // explicit debug form lives.
    fireEvent.click(inDocument('[data-app-menu]'))
    fireEvent.click(panel.view.getByRole('menuitem', { name: 'Debug call' }))
    expect(document.body.querySelector('[data-manage-info]')).not.toBeNull()
    expect(document.body.querySelector('[data-manage-debug-toggle]')).not.toBeNull()
    fireEvent.click(inDocument('[data-manage-tab="data"]'))
    await waitFor(() => expect(document.body.querySelector('[data-manage-data]')).not.toBeNull())
    const data = document.body.querySelector('[data-manage-data]')!
    expect(data.textContent).toContain('/tmp/app-data.sqlite')
    expect(data.textContent).toContain('1.00 KiB')
    expect(data.textContent).toContain('notes: 3')
    const create = vi.fn(() => 'blob:data')
    const revoke = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revoke })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
    fireEvent.click(document.body.querySelector('[data-manage-data-export]')!)
    await waitFor(() => expect(click).toHaveBeenCalled())
    expect(create).toHaveBeenCalled()
    expect(revoke).toHaveBeenCalled()
    click.mockRestore()
    // A refused export states its reason instead of pretending a file exists.
    harness.remote.dataExport.mockRejectedValueOnce(new Error('export down'))
    fireEvent.click(document.body.querySelector('[data-manage-data-export]')!)
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-error]')?.textContent ?? '').toContain('export down'))
    expect(document.body.querySelector('[data-manage-data-error]')?.textContent).toContain('Data operation failed')
    expect(document.body.querySelector('[data-manage-data-error] details summary')?.textContent).toBe('Diagnostics')
    // Pruning old backups is a warning dialog, never a silent delete.
    fireEvent.click(document.body.querySelector('[data-manage-data-prune]')!)
    await waitFor(() => expect(document.body.querySelector('[data-data-confirm-dialog]')).not.toBeNull())
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Prune old backups?')
    expect(document.activeElement).toBe(document.body.querySelector('[data-data-confirm-no]'))
    fireEvent.click(document.body.querySelector('[data-data-confirm-no]')!)
    expect(document.body.querySelector('[data-data-confirm-dialog]')).toBeNull()
    expect(harness.remote.dataPruneBackups).not.toHaveBeenCalled()
    await confirmDataAction(document.body.querySelector('[data-manage-data-prune]'))
    await waitFor(() => expect(harness.remote.dataPruneBackups).toHaveBeenCalledWith(5))
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-pruned]')?.textContent ?? '').toContain('2'))
    // The post-prune re-read can fail without discarding the prune answer.
    harness.remote.dataInfo.mockRejectedValueOnce(new Error('reload down'))
    await confirmDataAction(document.body.querySelector('[data-manage-data-prune]'))
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-error]')?.textContent ?? '').toContain('reload down'))
    harness.remote.dataPruneBackups.mockRejectedValueOnce(new Error('prune down'))
    await confirmDataAction(document.body.querySelector('[data-manage-data-prune]'))
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-error]')?.textContent ?? '').toContain('prune down'))
    // Preview, then confirm a JSON import; the result names the backup.
    const file = { text: async () => '{"version":1,"apps":{"workbook":{}}}' } as File
    const fileInput = document.body.querySelector('[data-manage-data-file]') as HTMLInputElement
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
    fireEvent.change(fileInput)
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-preview]')).not.toBeNull())
    fireEvent.click(document.body.querySelector('[data-manage-data-confirm]')!)
    await waitFor(() => expect(document.body.querySelector('[data-data-confirm-dialog]')).not.toBeNull())
    expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('Import data?')
    await waitFor(() => expect(document.activeElement).toBe(document.body.querySelector('[data-data-confirm-no]')))
    fireEvent.keyDown(document.body.querySelector('[data-data-confirm-no]')!, { key: 'Escape' })
    await waitFor(() => expect(document.body.querySelector('[data-data-confirm-dialog]')).toBeNull())
    expect(harness.remote.dataImport).not.toHaveBeenCalled()
    await confirmDataAction(document.body.querySelector('[data-manage-data-confirm]'))
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-result]')?.textContent).toContain('/tmp/app-data.before-import.sqlite'))
    expect(document.body.querySelector('[data-manage-data-result]')?.getAttribute('role')).toBe('status')
    // Cancelling a preview abandons the file and returns the import to idle.
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
    fireEvent.change(fileInput)
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-preview]')).not.toBeNull())
    fireEvent.click(document.body.querySelector('[data-manage-data-cancel]')!)
    expect(document.body.querySelector('[data-manage-data-preview]')).toBeNull()
    expect(document.body.querySelector('[data-manage-data-file-name]')).toBeNull()
    // The commit presents the preview's plan and its own request id: without
    // them the host has no baseline to compare and the merge could overwrite a
    // write the preview never showed (the import path used to drop both).
    expect(harness.remote.dataImport).toHaveBeenCalledWith(
      'workbook', 'plan_import_1', expect.any(String),
    )
    // A committed import whose reload failed keeps the application held: the
    // result names the failure and offers the reload retry.
    harness.remote.dataImport.mockResolvedValueOnce(ok({
      appId: 'workbook', apps: 1, documents: 1, collections: 0,
      newDocuments: 1, overwrittenDocuments: 0, removedDocuments: 0, newCollectionItems: 0, overwrittenCollectionItems: 0, removedCollectionItems: 0,
      backupPath: '/tmp/app-data.before-import.sqlite', reload: 'failed', reloadError: 'reload hook down',
    }))
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
    fireEvent.change(fileInput)
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-preview]')).not.toBeNull())
    await confirmDataAction(document.body.querySelector('[data-manage-data-confirm]'))
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-reload-failed]')?.textContent ?? '').toContain('reload hook down'))
    fireEvent.click(document.body.querySelector('[data-manage-data-reload-retry]')!)
    await waitFor(() => expect(harness.remote.dataReload).toHaveBeenCalledWith('workbook'))
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-reload-failed]')).toBeNull())
    // A retry that still fails surfaces its error and keeps the failed-import notice.
    harness.remote.dataReload.mockRejectedValueOnce(new Error('retry down'))
    harness.remote.dataImport.mockResolvedValueOnce(ok({
      appId: 'workbook', apps: 1, documents: 1, collections: 0,
      newDocuments: 1, overwrittenDocuments: 0, removedDocuments: 0, newCollectionItems: 0, overwrittenCollectionItems: 0, removedCollectionItems: 0,
      backupPath: '/tmp/app-data.before-import.sqlite', reload: 'failed', reloadError: 'reload hook down',
    }))
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
    fireEvent.change(fileInput)
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-preview]')).not.toBeNull())
    await confirmDataAction(document.body.querySelector('[data-manage-data-confirm]'))
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-reload-failed]')).not.toBeNull())
    fireEvent.click(document.body.querySelector('[data-manage-data-reload-retry]')!)
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-error]')?.textContent ?? '').toContain('retry down'))
    // A re-read after the import can fail without discarding the import answer.
    harness.remote.dataInfo.mockRejectedValueOnce(new Error('reload down'))
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
    fireEvent.change(fileInput)
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-preview]')).not.toBeNull())
    await confirmDataAction(document.body.querySelector('[data-manage-data-confirm]'))
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-error]')?.textContent ?? '').toContain('reload down'))
    expect(document.body.querySelector('[data-manage-data-error]')?.getAttribute('role')).toBe('alert')
    // An empty chooser is a no-op; a refused preview and a refused import surface their error.
    fireEvent.change(fileInput, { target: { files: [] } })
    harness.remote.dataImportPreview.mockRejectedValueOnce(new Error('preview down'))
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
    fireEvent.change(fileInput)
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-error]')?.textContent ?? '').toContain('preview down'))
    harness.remote.dataImport.mockRejectedValueOnce(new Error('import down'))
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
    fireEvent.change(fileInput)
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-preview]')).not.toBeNull())
    harness.remote.dataImportPreview.mockClear()
    await confirmDataAction(document.body.querySelector('[data-manage-data-confirm]'))
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-error]')?.textContent ?? '').toContain('import down'))
    // A refused commit has spent its one-shot plan: the dialog re-reads the
    // preview so the next confirm compares against the CURRENT data instead of
    // retrying a dead token.
    await waitFor(() => expect(harness.remote.dataImportPreview).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-preview]')).not.toBeNull())
    // A refused commit whose preview refresh ALSO fails drops the preview
    // instead of leaving a dead plan on screen.
    harness.remote.dataImport.mockRejectedValueOnce(new Error('import down twice'))
    harness.remote.dataImportPreview.mockRejectedValueOnce(new Error('refresh down'))
    await confirmDataAction(document.body.querySelector('[data-manage-data-confirm]'))
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-error]')?.textContent ?? '').toContain('import down twice'))
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-preview]')).toBeNull())
    // A failed info read and a failed export stay in the data section.
    harness.remote.dataInfo.mockRejectedValueOnce(new Error('data down'))
    fireEvent.click(document.body.querySelector('[data-manage-tab="permissions"]')!)
    fireEvent.click(document.body.querySelector('[data-manage-tab="data"]')!)
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-error]')?.textContent ?? '').toContain('data down'))
    fireEvent.click(document.body.querySelector('[data-manage-tab="permissions"]')!)
    fireEvent.click(document.body.querySelector('[data-manage-tab="data"]')!)
    await waitFor(() => expect(document.body.querySelector('[data-manage-data]')).not.toBeNull())
    harness.remote.dataExport.mockRejectedValueOnce(new Error('export down'))
    fireEvent.click(document.body.querySelector('[data-manage-data-export]')!)
    await waitFor(() => expect(document.body.querySelector('[data-manage-data-error]')?.textContent ?? '').toContain('export down'))
    expect(document.body.querySelector('[data-manage-data-error]')?.textContent).toContain('Data operation failed')
    expect(document.body.querySelector('[data-manage-data-error] details summary')?.textContent).toBe('Diagnostics')
    await harness.runtime.dispose()
  })

  it('shows recent pre-import backups', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    harness.remote.dataInfo.mockResolvedValue(ok({
      appId: 'workbook', path: '/tmp/app-data.sqlite', byteSize: 2048, schemaVersion: 1, documentCount: 1, collections: { notes: 3 },
      backups: [
        { path: '/tmp/app-data.sqlite.before-import-new', byteSize: 2048, modifiedAt: Date.parse('2026-10-28T12:00:00Z') },
        { path: '/tmp/app-data.sqlite.before-import-old', byteSize: 1024, modifiedAt: Date.parse('2026-10-27T12:00:00Z') },
      ],
      backupCount: 3,
    }))
    const panel = renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-menu]'))
    fireEvent.click(panel.view.getByRole('menuitem', { name: 'Debug call' }))
    fireEvent.click(inDocument('[data-manage-tab="data"]'))
    await waitFor(() => expect(document.body.querySelector('[data-manage-data]')).not.toBeNull())
    const backups = document.body.querySelector('[data-manage-data-backups]')!
    expect(backups.textContent).toContain('Pre-import database snapshots')
    expect(backups.textContent).toContain('/tmp/app-data.sqlite.before-import-new')
    expect(backups.textContent).toContain('Pre-import database snapshots')
    expect(document.body.querySelector('[data-manage-data-backup-more]')?.textContent).toContain('1')
    await harness.runtime.dispose()
  })

  it('walks the detail tabs with the arrow keys', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-menu]'))
    fireEvent.click(panel.view.getByRole('menuitem', { name: 'Permissions' }))
    await settle()
    expect(inDocument('[data-manage-tab="permissions"]').getAttribute('aria-selected')).toBe('true')
    // The tablist model: the arrows move the selection, wrapping at the ends.
    fireEvent.click(inDocument('[data-manage-tab="data"]'))
    expect(inDocument('[data-manage-tab="data"]').getAttribute('aria-selected')).toBe('true')
    await settle()
    // The history tab read the calls targeting this application.
    expect(harness.remote.history).toHaveBeenCalledWith(50, 'workbook')
    fireEvent.keyDown(inDocument('[data-manage-tab="data"]'), { key: 'ArrowLeft' })
    expect(inDocument('[data-manage-tab="permissions"]').getAttribute('aria-selected')).toBe('true')
    // Any other key is the tablist's own business, not this handler's.
    fireEvent.keyDown(inDocument('[data-manage-tab="permissions"]'), { key: 'Enter' })
    expect(inDocument('[data-manage-tab="permissions"]').getAttribute('aria-selected')).toBe('true')
    await harness.runtime.dispose()
  })

  it('moves the DOM focus with the tab selection, and walks to the ends with Home and End', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-menu]'))
    fireEvent.click(panel.view.getByRole('menuitem', { name: 'Permissions' }))
    await settle()
    const tab = (key: string): HTMLElement => inDocument(`[data-manage-tab="${key}"]`)
    tab('permissions').focus()
    // The arrow moves the selection AND the focus: a roving tabindex that only
    // moved the selection would strand the keyboard user on a tab it no longer
    // owns (the shared TabBar's rule).
    fireEvent.keyDown(tab('permissions'), { key: 'ArrowRight' })
    expect(tab('data').getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tab('data'))
    fireEvent.keyDown(tab('data'), { key: 'End' })
    expect(tab('data').getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(tab('data'), { key: 'Home' })
    expect(tab('status').getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tab('status'))
    // The pane is the tablist's labelled panel, and the tab points at it.
    const body = inDocument('[data-manage-body]')
    expect(body.getAttribute('role')).toBe('tabpanel')
    expect(body.getAttribute('aria-labelledby')).toBe(tab('status').id)
    expect(tab('status').getAttribute('aria-controls')).toBe(body.id)
    await harness.runtime.dispose()
  })

  it('shows each application under its own localized name, with its own icon everywhere', async () => {
    const harness = await mountPanel()
    // A registration whose name follows the locale and whose icon is its own.
    register(harness, 'workbook', {
      name: () => (harness.runtime.ctx.locale.getSnapshot().active === 'zh' ? '工作簿' : 'Notebook'),
      icon: ({ size }) => <span data-testid="workbook-icon">{size}</span>,
      tone: 'business',
      Component: markerPage('workbook').Component!,
    })
    const panel = renderPanel(harness)
    await settle()
    const row = navRow(panel, 'workbook')
    expect(row.textContent).toContain('Notebook')
    expect(within(row).getByTestId('workbook-icon')).toBeDefined()
    // …and in the management list, which also says what the application is.
    openManageList(panel)
    const manageRow = inDocument('[data-manage-row="workbook"]')
    expect(within(manageRow).getByTestId('workbook-icon')).toBeDefined()
    expect(manageRow.textContent).toContain('Notebook')
    expect(manageRow.textContent).toContain('workbook description')
    // A language switch renames it in place: the getter runs per render, so
    // the name was never fixed to the language the registration happened in.
    act(() => { harness.runtime.ctx.locale.setLocale('zh') })
    // The tab strip is hidden while the management page shows, so read the
    // page's own row here; the tab is checked after going back to the page.
    expect(inDocument('[data-manage-row="workbook"]').textContent).toContain('工作簿')
    // An application with no declared icon gets the framework's neutral glyph.
    expect(inDocument('[data-manage-row="disk-analysis"]').querySelector('[data-app-icon]')).not.toBeNull()
    fireEvent.click(inDocument('[data-manage-return]'))
    expect(navRow(panel, 'workbook').textContent).toContain('工作簿')
    await harness.runtime.dispose()
  })

  it('opens the debug surface of an application that draws no page', async () => {
    localStorage.setItem('dsh.applications.preferences.v1', JSON.stringify({ lastAppId: 'info-hub' }))
    const harness = await mountPanel()
    renderPanel(harness)
    await settle()
    // The surface offers the two ways in for an application without a page: the
    // debug surface of THIS application, and the management list.
    const state = inDocument('[data-app-state="no-view"]')
    expect(within(state).getByRole('button', { name: 'Manage applications' })).toBeDefined()
    fireEvent.click(within(state).getByRole('button', { name: 'Debug call' }))
    expect(document.body.querySelector('[data-manage-info]')).not.toBeNull()
    // The list is the page's persistent navigation, so it stays beside the
    // detail; the detail is the application without a page.
    expect(inDocument('[data-manage-detail]').getAttribute('data-app-id')).toBe('info-hub')
    expect(inDocument('[data-manage-debug-toggle]')).toBeDefined()
    await harness.runtime.dispose()
  })

  it('reads the calls targeting the application on screen, never another application’s', async () => {
    const harness = await mountPanel((remote) => {
      remote.history.mockResolvedValue(ok<readonly HistoryRecord[]>([
        record('call-1'),
        record('call-2', { target: 'disk-analysis', op: 'scan' }),
      ]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    // The header's own menu opens the current application's history.
    fireEvent.click(inDocument('[data-app-menu]'))
    fireEvent.click(panel.view.getByRole('menuitem', { name: 'Call history' }))
    await settle()
    expect(harness.remote.history).toHaveBeenCalledWith(50, 'workbook')
    expect(document.body.querySelector('[data-manage-history]')).not.toBeNull()
    expect(within(document.querySelector<HTMLElement>('[data-manage-area="data"]:not([hidden])')!).getByText('write')).toBeDefined()
    // A record targeting another application is not this application's history.
    expect(inDialog().queryByText('scan')).toBeNull()
    // The next application's history names IT on the wire, and shows its own.
    fireEvent.click(inDocument('[data-manage-row="disk-analysis"]'))
    fireEvent.click(inDocument('[data-manage-tab="data"]'))
    await settle()
    expect(harness.remote.history).toHaveBeenLastCalledWith(50, 'disk-analysis')
    const visible = document.querySelector<HTMLElement>('[data-manage-area="data"]:not([hidden])')!
    expect(within(visible).getByText('scan')).toBeDefined()
    expect(within(visible).queryByText('write')).toBeNull()
    await harness.runtime.dispose()
  })

  it('shows a failed history read and retries it in place', async () => {
    const harness = await mountPanel((remote) => {
      remote.history.mockResolvedValueOnce(carrierFailure<readonly HistoryRecord[]>())
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-app-menu]'))
    fireEvent.click(panel.view.getByRole('menuitem', { name: 'Call history' }))
    await settle()
    expect(document.body.querySelector('[data-history-failed]')).not.toBeNull()
    fireEvent.click(inDocument('[data-history-retry]'))
    await settle()
    expect(document.body.querySelector('[data-history-failed]')).toBeNull()
    expect(within(document.querySelector<HTMLElement>('[data-manage-area="data"]:not([hidden])')!).getByText('write')).toBeDefined()
    expect(harness.remote.history).toHaveBeenLastCalledWith(50, 'workbook')
    await harness.runtime.dispose()
  })

  it('shows the waiting confirmations with their count, and answers them from the list', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    // A parked caller is visible the moment the area is, without a tab of its
    // own on the business page.
    expect(inDocument('[data-app-header] [data-app-pending-count]').textContent).toBe('1')
    openManageList(panel)
    // `start` read the pending list once; opening the surface reads it again
    // (the human is looking at it now).
    await settle()
    expect(harness.remote.pendingConfirmations).toHaveBeenCalledTimes(2)
    fireEvent.click(inDocument('[data-manage-queue="confirmations"]'))
    await settle()
    expect(document.body.querySelector('[data-manage-confirmations]')).not.toBeNull()
    expect(inDialog().getByText('the agent wants to delete a task')).toBeDefined()
    expect(inDocument('[data-confirm-waiting]').textContent).toContain('Waiting')
    fireEvent.click(inDocument('[data-confirm-allow-once]'))
    await settle()
    expect(harness.remote.answerConfirmation).toHaveBeenCalledWith('confirmation-1', 'allowed-once')
    fireEvent.click(inDocument('[data-confirm-deny]'))
    await settle()
    expect(harness.remote.answerConfirmation).toHaveBeenLastCalledWith('confirmation-1', 'denied')
    fireEvent.click(inDocument('[data-confirm-withdraw]'))
    await settle()
    expect(harness.remote.cancelConfirmation).toHaveBeenCalledWith('confirmation-1')
    await harness.runtime.dispose()
  })

  it('renders every declared schema shape in the debug form and validates fields', async () => {
    const shape: AppOp = {
      name: 'shape',
      description: 'every shape',
      params: {
        name: { type: 'string', required: true, description: 'the name' },
        enabled: { type: 'boolean' },
        count: { type: 'integer' },
        ratio: { type: 'number' },
        nothing: { type: 'null', required: true },
        tags: { type: 'array' },
        meta: { type: 'object', additionalProperties: false },
        choice: { oneOf: [{ type: 'string' }, { type: 'number' }], required: true },
        mode: { type: 'string', enum: ['a', 'b'] },
        payload: { type: 'json' },
      },
      exposure: {},
    }
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([
        app('workbook', 'available', [shape, { name: 'ping', description: 'no args', params: {}, exposure: {} }]),
        app('disk-analysis'),
        app('info-hub'),
      ]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    fireEvent.click(inDocument('[data-manage-tab="status"]'))
    fireEvent.click(inDocument('[data-manage-debug-toggle]'))
    const form = inDialog()
    fireEvent.change(form.getByLabelText('Operation'), { target: { value: 'shape' } })
    fireEvent.click(inDocument('[data-call-mode-form]'))
    expect(inDocument('[data-call-form-fields]')).toBeDefined()
    expect(inDocument('[data-call-field="nothing"]').textContent).toContain('null')
    // A required text field that is empty is named, not sent as an invented value.
    fireEvent.click(form.getByRole('button', { name: 'Call' }))
    await settle()
    expect(inDocument('[data-call-field-error="name"]').textContent).toContain('Required')
    expect(harness.remote.call).not.toHaveBeenCalled()
    fireEvent.change(inDocument('[data-call-input="name"]'), { target: { value: 'draft' } })
    fireEvent.click(inDocument('[data-call-input="enabled"]'))
    fireEvent.change(inDocument('[data-call-input="count"]'), { target: { value: '2' } })
    fireEvent.change(inDocument('[data-call-input="ratio"]'), { target: { value: '1.5' } })
    fireEvent.change(inDocument('[data-call-input="tags"]'), { target: { value: '["a"]' } })
    fireEvent.change(inDocument('[data-call-input="meta"]'), { target: { value: '{"a":1}' } })
    fireEvent.change(inDocument('[data-call-input="choice"]'), { target: { value: '"x"' } })
    fireEvent.change(inDocument('[data-call-input="mode"]'), { target: { value: 'b' } })
    fireEvent.change(inDocument('[data-call-input="payload"]'), { target: { value: '' } })
    fireEvent.click(form.getByRole('button', { name: 'Call' }))
    await settle()
    expect(harness.remote.call).toHaveBeenLastCalledWith('workbook', 'shape', {
      name: 'draft', enabled: true, count: 2, ratio: 1.5, nothing: null, tags: ['a'], meta: { a: 1 }, choice: 'x', mode: 'b',
    }, expect.any(String), undefined)
    // A non-required invalid value and a malformed JSON field are field errors.
    fireEvent.change(inDocument('[data-call-input="count"]'), { target: { value: '1.5' } })
    fireEvent.click(form.getByRole('button', { name: 'Call' }))
    await settle()
    expect(inDocument('[data-call-field-error="count"]').textContent).toContain('Invalid')
    fireEvent.change(inDocument('[data-call-input="count"]'), { target: { value: '2' } })
    fireEvent.change(inDocument('[data-call-input="tags"]'), { target: { value: '{bad' } })
    fireEvent.click(form.getByRole('button', { name: 'Call' }))
    await settle()
    expect(inDocument('[data-call-field-error="tags"]').textContent).toContain('Invalid')
    fireEvent.change(inDocument('[data-call-input="tags"]'), { target: { value: '["a"]' } })
    // An operation with no parameters says so and submits `{}`.
    fireEvent.change(form.getByLabelText('Operation'), { target: { value: 'ping' } })
    expect(inDocument('[data-call-form-fields]').textContent).toContain('no parameters')
    fireEvent.click(form.getByRole('button', { name: 'Call' }))
    await settle()
    expect(harness.remote.call).toHaveBeenLastCalledWith('workbook', 'ping', {}, expect.any(String), undefined)
    const clipboard = { writeText: vi.fn(async () => {}) }
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard })
    fireEvent.click(inDocument('[data-call-copy]'))
    await settle()
    expect(clipboard.writeText).toHaveBeenCalled()
    await harness.runtime.dispose()
  })

  it('approves and revokes declared needs', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([
        { ...app('workbook'), needs: ['capability:model'] },
      ]))
      remote.grants.mockResolvedValue(ok<readonly CapabilityGrant[]>([
        grant({ kind: 'app', appId: 'workbook' }, ['capability:model']),
      ]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    fireEvent.click(inDocument('[data-manage-tab="permissions"]'))
    await settle()
    const needSwitch = (need: string): HTMLElement =>
      inDocument(`[data-app-need="${need}"] [role="switch"]`)
    expect(needSwitch('capability:model').getAttribute('aria-checked')).toBe('true')
    fireEvent.click(needSwitch('capability:model'))
    await settle()
    expect(harness.remote.revoke).toHaveBeenCalledWith({ kind: 'app', appId: 'workbook' }, 'capability:model')
    await harness.runtime.dispose()
  })

  it('shares a draft and serves an owner-session draft read', async () => {
    const received: unknown[] = []
    const harness = await mountPanel()
    const sessionId = await harness.runtime.sessions.add({ id: 'app-conversation' })
    harness.runtime.sessions.stubCreate(async () => sessionId)
    register(harness, 'workbook', draftPage(received))
    renderPanel(harness)
    await settle()
    // Before the app conversation exists there is no owner Session to share to.
    fireEvent.click(inDocument('[data-draft-share]'))
    fireEvent.click(inDocument('[data-draft-revoke]'))
    await settle()
    expect(harness.remote.shareDraft).not.toHaveBeenCalled()
    expect(harness.remote.revokeDraftShare).not.toHaveBeenCalled()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()
    fireEvent.click(inDocument('[data-draft-share]'))
    await settle()
    expect(harness.remote.shareDraft).toHaveBeenCalledWith(sessionId, 'd1', ['/title'])
    fireEvent.click(inDocument('[data-draft-revoke]'))
    await settle()
    expect(harness.remote.revokeDraftShare).toHaveBeenCalledWith(sessionId, 'd1')

    harness.stream().push({
      kind: 'page-command',
      command: { commandId: 'pc-draft', sessionId, action: 'draft-read', appId: 'workbook', input: { draftId: 'd1', fields: ['/title'] } },
    })
    await settle()
    expect(received).toEqual([{ draftId: 'd1', fields: ['/title'] }])
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-draft', true, undefined, { revision: 'r1', values: { '/title': 'shared' } })
    harness.stream().push({
      kind: 'page-command',
      command: { commandId: 'pc-draft-no-input', sessionId, action: 'draft-read', appId: 'workbook' },
    })
    await settle()
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-draft-no-input', true, undefined, { revision: 'r1', values: { '/title': 'shared' } })
    harness.stream().push({
      kind: 'page-command',
      command: { commandId: 'pc-draft-update', sessionId, action: 'draft-update', appId: 'workbook', input: { draftId: 'd1', revision: 'r1', values: { '/title': 'new' } } },
    })
    await settle()
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-draft-update', true, undefined, { revision: 'r2', values: { '/title': 'new' } })
    harness.stream().push({
      kind: 'page-command',
      command: { commandId: 'pc-draft-conflict', sessionId, action: 'draft-update', appId: 'workbook', input: { draftId: 'd1', revision: 'old', values: { '/title': 'new' } } },
    })
    await settle()
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-draft-conflict', true, undefined, { conflict: true })
    harness.stream().push({
      kind: 'page-command',
      command: { commandId: 'pc-draft-update-none', sessionId, action: 'draft-update', appId: 'other', input: { draftId: 'd1', revision: 'r1', values: {} } },
    })
    await settle()
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-draft-update-none', false)
    harness.stream().push({
      kind: 'page-command',
      command: { commandId: 'pc-draft-update-no-input', sessionId, action: 'draft-update', appId: 'workbook' },
    })
    await settle()
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-draft-update-no-input', true, undefined, { revision: 'r2', values: undefined })

    harness.stream().push({
      kind: 'page-command',
      command: { commandId: 'pc-draft-none', sessionId, action: 'draft-read', appId: 'other', input: { draftId: 'd1' } },
    })
    await settle()
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-draft-none', false)
    await harness.runtime.dispose()
  })

  it('routes set-filters/select page commands to the mounted page controller', async () => {
    const received: Array<{ action: string; input: unknown }> = []
    const harness = await mountPanel()
    const sessionId = await harness.runtime.sessions.add({ id: 'app-conversation' })
    harness.runtime.sessions.stubCreate(async () => sessionId)
    register(harness, 'workbook', actionPage(received))
    renderPanel(harness)
    await settle()
    fireEvent.click(inDocument('[data-sidebar-right-expand]'))
    await settle()
    fireEvent.click(inDocument('[data-app-conversation-setup] button[type="submit"]'))
    await settle()

    harness.remote.completePageCommand.mockClear()
    harness.stream().push({
      kind: 'page-command',
      command: { commandId: 'pc-filters', sessionId, action: 'set-filters', appId: 'workbook', input: { filters: { status: 'open' } } },
    })
    await settle()
    expect(received).toContainEqual({ action: 'set-filters', input: { filters: { status: 'open' } } })
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-filters', true)

    harness.stream().push({
      kind: 'page-command',
      command: { commandId: 'pc-select', sessionId, action: 'select', appId: 'workbook', input: { selection: [{ kind: 'note', id: 'n1' }] } },
    })
    await settle()
    expect(received).toContainEqual({ action: 'select', input: { selection: [{ kind: 'note', id: 'n1' }] } })
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-select', true)
    harness.stream().push({
      kind: 'page-command',
      command: { commandId: 'pc-refuse', sessionId, action: 'select', appId: 'workbook', input: { selection: [], refuse: true } },
    })
    await settle()
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-refuse', false)
    harness.stream().push({
      kind: 'page-command',
      command: { commandId: 'pc-none', sessionId, action: 'set-filters', appId: 'other', input: { filters: {} } },
    })
    await settle()
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-none', false)
    harness.stream().push({
      kind: 'page-command',
      command: { commandId: 'pc-no-input', sessionId, action: 'set-filters', appId: 'workbook' },
    })
    await settle()
    expect(harness.remote.completePageCommand).toHaveBeenCalledWith('pc-no-input', true)
    await harness.runtime.dispose()
  })

  it('shows declared connections, capabilities and object types in the info tab', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([{
        ...app('workbook'),
        needs: ['capability:network', 'capability:process'],
        connections: [
          { kind: 'call', target: 'notes', ops: ['list'], available: true },
          { kind: 'subscription', publisher: 'notes', event: 'changed', open: true, available: true },
        ],
        objectTypes: [{ type: 'task', description: 'a task', resolveOperation: 'resolve' }],
        model: { provider: 'provider', model: 'model-name' },
        events: [{ type: 'changed', description: 'a change', subscription: 'open' }],
      }]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    fireEvent.click(inDocument('[data-manage-tab="status"]'))
    await settle()
    expect(inDocument('[data-connection="notes"]').textContent).toContain('list')
    expect(inDocument('[data-connection="notes#changed"]').textContent).toContain('open')
    expect(inDocument('[data-capability="capability:network"]').textContent).toContain('network')
    expect(inDocument('[data-object-type="task"]').textContent).toContain('resolve')
    fireEvent.click(inDocument('[data-manage-tab="permissions"]'))
    await settle()
    expect(inDocument('[data-model-usage]').textContent).toContain('2')
    expect(inDocument('[data-model-usage]').getAttribute('data-model-tokens')).toBe('30')
    expect(document.body.querySelector('[data-model-last]')).toBeNull()
    expect((inDocument('[data-limits-background]') as HTMLInputElement).checked).toBe(true)
    expect((inDocument('[data-model-provider]') as HTMLInputElement).value).toBe('provider')
    fireEvent.change(inDocument('[data-model-provider]'), { target: { value: 'next-provider' } })
    fireEvent.change(inDocument('[data-model-name]'), { target: { value: 'next-model' } })
    fireEvent.click(inDocument('[data-model-save]'))
    await settle()
    expect(harness.remote.setAppModel).toHaveBeenCalledWith('workbook', { provider: 'next-provider', model: 'next-model' })
    fireEvent.click(inDocument('[data-model-reset]'))
    await settle()
    expect(harness.remote.setAppModel).toHaveBeenCalledWith('workbook', null)
    harness.remote.setAppModel.mockResolvedValueOnce(ok(false))
    fireEvent.click(inDocument('[data-model-save]'))
    await settle()
    expect(inDocument('[data-manage-model] [role="alert"]')).not.toBeNull()
    harness.remote.setAppModel.mockResolvedValueOnce(ok(false))
    fireEvent.click(inDocument('[data-model-reset]'))
    await settle()
    expect(inDocument('[data-manage-model] [role="alert"]')).not.toBeNull()
    fireEvent.click(inDocument('[data-limits-background]'))
    fireEvent.change(inDocument('[data-limits-concurrent]'), { target: { value: '3' } })
    fireEvent.change(inDocument('[data-limits-per-minute]'), { target: { value: '7' } })
    fireEvent.click(inDocument('[data-limits-save]'))
    await settle()
    expect(harness.remote.setModelLimits).toHaveBeenCalledWith('workbook', { background: false, maxConcurrent: 3, maxCallsPerMinute: 7 })
    harness.remote.setModelLimits.mockResolvedValueOnce(ok(false))
    fireEvent.click(inDocument('[data-limits-save]'))
    await settle()
    expect(inDocument('[data-model-limits] [role="alert"]')).not.toBeNull()
    await harness.runtime.dispose()
  })

  it('shows unknown token usage instead of zero and names the last model and status', async () => {
    const harness = await mountPanel((remote) => {
      remote.modelUsage.mockResolvedValueOnce(ok({
        calls: 1, succeeded: 1, failed: 0, cancelled: 0, usageMissing: 1, totalDurationMs: 7,
        lastModel: { provider: 'provider', model: 'model-name' }, lastStatus: 'success',
      }))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    fireEvent.click(inDocument('[data-manage-tab="permissions"]'))
    await settle()
    expect(inDocument('[data-model-usage]').getAttribute('data-model-tokens')).toBe('unknown')
    expect(inDocument('[data-model-last]').getAttribute('data-model-last-model')).toBe('provider/model-name')
    expect(inDocument('[data-model-last]').getAttribute('data-model-last-status')).toBe('success')
    await harness.runtime.dispose()
  })

  it('sets an operation policy from the permissions tab', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([{
        ...app('workbook'),
        ops: [{ name: 'write', description: 'write a task', params: {}, exposure: { ai: 'confirm' } }],
        events: [
          { type: 'changed', description: 'a change', subscription: 'open' },
          { type: 'private', description: 'private', subscription: 'closed' },
        ],
      }]))
      remote.policies.mockResolvedValueOnce(carrierFailure())
      remote.policies.mockResolvedValue(ok([]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    fireEvent.click(inDocument('[data-manage-tab="permissions"]'))
    await settle()

    // The first policy read failed, so the table offers the same loadPolicies
    // prop the shell start uses; retrying it succeeds and renders the selectors.
    const retry = inDocument('[data-policies-retry]')
    fireEvent.click(retry)
    await settle()
    const select = inDocument('[data-app-policy="write"] select') as HTMLSelectElement
    expect(select.value).toBe('default')
    fireEvent.change(select, { target: { value: 'allow' } })
    await settle()
    expect(harness.remote.setPolicy).toHaveBeenCalledWith('workbook', 'write', 'allow')
    expect(harness.remote.policies.mock.invocationCallOrder.at(-1))
      .toBeGreaterThan(harness.remote.setPolicy.mock.invocationCallOrder.at(-1) as number)
    await harness.runtime.dispose()
  })

  it('calls operations from the explicit debug form, with the outcome and the failures', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([
        app('workbook', 'available', [{ name: 'write', description: 'write', params: { text: { type: 'string', required: true } }, exposure: {} }]),
        app('disk-analysis', 'available', [op('scan')]),
        app('info-hub'),
      ]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    fireEvent.click(inDocument('[data-manage-tab="status"]'))
    fireEvent.click(inDocument('[data-manage-debug-toggle]'))
    const form = inDialog()
    fireEvent.change(form.getByLabelText('Operation'), { target: { value: 'write' } })
    fireEvent.change(form.getByLabelText('Arguments (JSON)'), { target: { value: '{"text":"draft"}' } })
    fireEvent.click(form.getByRole('button', { name: 'Call' }))
    await settle()
    expect(harness.remote.call).toHaveBeenCalledWith('workbook', 'write', { text: 'draft' }, expect.any(String), undefined)
    // The FORM owns its call's result: it renders what its own request
    // answered, not the application's last settled outcome (which a background
    // read could have replaced meanwhile).
    expect(inDocument('[data-call-result]').textContent).toContain('"called": "workbook#write"')
    expect(inDocument('[data-call-result]').textContent).toContain('Result')
    expect(document.body.querySelector('[data-app-outcome]')).toBeNull()
    // The schema form is an alternative to writing JSON by hand; it submits
    // the same typed operation arguments and keeps the JSON mode available.
    fireEvent.click(inDocument('[data-call-mode-form]'))
    fireEvent.change(form.getByLabelText(/text/), { target: { value: 'form draft' } })
    fireEvent.click(form.getByRole('button', { name: 'Call' }))
    await settle()
    expect(harness.remote.call).toHaveBeenLastCalledWith('workbook', 'write', { text: 'form draft' }, expect.any(String), undefined)
    fireEvent.click(inDocument('[data-call-mode-json]'))
    // A refused transport is a live-region error, not a silent line.
    harness.remote.call.mockRejectedValueOnce(new Error('call down'))
    fireEvent.change(form.getByLabelText('Arguments (JSON)'), { target: { value: '{"text":"again"}' } })
    fireEvent.click(form.getByRole('button', { name: 'Call' }))
    await settle()
    expect(inDocument('[data-call-error]').textContent).toContain('call down')
    expect(inDocument('[data-call-error]').getAttribute('role')).toBe('alert')

    // Arguments that are not JSON are refused without a call.
    harness.remote.call.mockClear()
    fireEvent.change(form.getByLabelText('Arguments (JSON)'), { target: { value: 'not json' } })
    fireEvent.click(form.getByRole('button', { name: 'Call' }))
    await settle()
    expect(harness.remote.call).not.toHaveBeenCalled()
    expect(form.getByText('the arguments are not valid JSON')).toBeDefined()

    // An outcome that never arrived is shown as the Remote error it is.
    harness.remote.call.mockResolvedValue(carrierFailure<CallOutcome>())
    fireEvent.change(form.getByLabelText('Arguments (JSON)'), { target: { value: '{}' } })
    fireEvent.click(form.getByRole('button', { name: 'Call' }))
    await settle()
    expect(form.getByText('gateway/internal: the carrier is gone')).toBeDefined()

    // While the call is in flight the form offers its own cancellation.
    const pending = Promise.withResolvers<RemoteResult<CallOutcome>>()
    harness.remote.call.mockReturnValue(pending.promise)
    fireEvent.click(form.getByRole('button', { name: 'Call' }))
    await settle()
    expect(form.getByText('calling')).toBeDefined()
    fireEvent.click(form.getByRole('button', { name: 'Cancel' }))
    await settle()
    expect(harness.remote.cancel).toHaveBeenCalledWith(expect.any(String))
    await act(async () => {
      pending.resolve(ok<CallOutcome>({ callId: 'runtime-1', status: 'cancelled', error: { code: 'platform.cancelled', message: 'cancelled' } }))
      await pending.promise
    })
    await settle()
    await harness.runtime.dispose()
  })

  it('renders the debug form for an application that declares no operation', async () => {
    const harness = await mountPanel()
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="info-hub"]'))
    fireEvent.click(inDocument('[data-manage-tab="status"]'))
    fireEvent.click(inDocument('[data-manage-debug-toggle]'))
    const form = inDialog()
    expect(form.getByLabelText('Operation')).toBeDefined()
    expect(form.getByRole('button', { name: 'Call' })).toBeDefined()
    await harness.runtime.dispose()
  })
})

describe('management coverage', () => {
  it('keeps the page surface inert while the management page is open', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    expect(inDocument('[data-app-surface]').hasAttribute('inert')).toBe(false)
    openManageList(panel)
    await settle()
    expect(inDocument('[data-app-surface]').hasAttribute('inert')).toBe(true)
    fireEvent.click(inDocument('[data-manage-return]'))
    await settle()
    expect(inDocument('[data-app-surface]').hasAttribute('inert')).toBe(false)
    await harness.runtime.dispose()
  })
})

describe('live state', () => {
  it('shows the progress notices of the running application and a failed row’s status', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([app('workbook', 'failed')]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    harness.stream().push({
      kind: 'progress',
      notice: { appId: 'workbook', op: 'write', callId: 'call-1', message: 'scanning step 2' },
    })
    await settle()
    expect(inDocument('[data-app-progress]').textContent).toContain('scanning step 2')
    // A failed application states the status and why; the row says it too.
    const state = inDocument('[data-app-state="failed"]')
    expect(state.textContent).toContain('failed')
    expect(state.textContent).toContain('workbook failed to start')
    expect(navRow(panel, 'workbook').getAttribute('aria-label')).toContain('failed')
    // The state's retry is the shell's ordinary re-read.
    const reads = harness.remote.list.mock.calls.length
    fireEvent.click(within(state).getByRole('button', { name: en['state.retry'] }))
    await settle()
    expect(harness.remote.list.mock.calls.length).toBeGreaterThan(reads)
    await harness.runtime.dispose()
  })

  it('shows a degraded application’s readable detail beside its page', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok<readonly AppInfo[]>([{
        ...app('workbook'),
        health: 'degraded',
        detail: 'the model is not configured',
      }]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    // The health line moves into the header status control; the page itself
    // keeps its content and does not spend a row on shell-level status.
    const notice = inDocument('[data-app-health-degraded]')
    expect(notice.textContent).toContain(en['status.degraded'])
    expect(notice.textContent).toContain('the model is not configured')
    expect(document.body.querySelector('[data-app-state="degraded"]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('answers a permission refusal with the application’s own permission page and a re-read', async () => {
    const harness = await mountPanel((remote) => {
      remote.call.mockResolvedValue(ok<CallOutcome>({
        callId: 'runtime-1', status: 'failed', error: { code: 'capability-not-approved', message: 'the user has not approved the storage capability for this application' },
      }))
    })
    // A page that reads on mount, the way every real one does: the refusal
    // arrives through the framework's own call face.
    let mounts = 0
    register(harness, 'workbook', {
      Component: (props) => {
        const [state, setState] = useState('reading')
        // The call face is stable per application (the shell's own binding), so
        // this is a mount read — exactly the one a real page runs.
        const call = props.call
        useEffect(() => {
          mounts += 1
          void call('read', {}).then(outcome => { setState(outcome.status) })
        }, [call])
        return <p data-page-state>{state}</p>
      },
    })
    const panel = renderPanel(harness)
    await settle()
    expect(panel.container.querySelector('[data-page-state]')?.textContent).toBe('failed')
    // The framework adds what the page cannot: what this refusal means in the
    // human's language, the way into the permission page, and a re-read.
    const notice = await waitFor(() => {
      const found = panel.container.querySelector('[data-app-refusal]')
      expect(found).toBeTruthy()
      return found as HTMLElement
    })
    expect(notice.getAttribute('data-app-refusal')).toBe('capability-not-approved')
    // The fallback locale before a language is chosen is English.
    expect(notice.textContent).toContain(en['refused.notApproved'])
    // The English sentence stays the host's (the page may show it); nothing
    // here parses it, and no capability is guessed into a selector.
    expect(notice.textContent).not.toContain('storage capability')

    // The retry re-mounts the page: its own read runs again. The actions live
    // in the header status panel; opening it is how a reader reaches them.
    fireEvent.click(inDocument('[data-app-status]'))
    expect(inDocument('[data-shell-notices]').getAttribute('data-open')).toBe('true')
    fireEvent.click(panel.container.querySelector('[data-app-refusal-retry]')!)
    await settle()
    expect(mounts).toBe(2)

    // The way out is THIS application's permission page, in the one dialog.
    fireEvent.click(inDocument('[data-app-status]'))
    fireEvent.click(panel.container.querySelector('[data-app-refusal-manage]')!)
    await settle()
    const dialog = document.body.querySelector('[data-manage-page]')!
    expect(dialog.querySelector('[data-manage-tab="permissions"]')?.getAttribute('aria-selected')).toBe('true')
    // The detail is the application the refusal belongs to (its row's own
    // name — this case registers no display name).
    expect(dialog.textContent).toContain('workbook title')
    await harness.runtime.dispose()
  })

  it('clears a refusal through the first-run prompt, after the adjustment path', async () => {
    const harness = await mountPanel((remote) => {
      const row = { ...app('workbook'), needs: ['capability:storage'] }
      remote.list.mockResolvedValue(ok([row]))
      remote.grants.mockResolvedValue(ok([]))
      remote.onboarding.mockResolvedValue(ok({ apps: {} }))
      remote.call.mockResolvedValue(ok<CallOutcome>({
        callId: 'runtime-1', status: 'failed', error: { code: 'capability-not-approved', message: 'the user has not approved the storage capability for this application' },
      }))
    })
    let mounts = 0
    register(harness, 'workbook', {
      Component: (props) => {
        const call = props.call
        useEffect(() => {
          mounts += 1
          void call('read', {})
        }, [call])
        return <p data-page-state>page</p>
      },
    })
    const panel = renderPanel(harness)
    await settle()
    // The prompt owns the refusal while it is open: no second copy underneath.
    await waitFor(() => expect(document.body.querySelector('[data-onboarding-app="workbook"]')).not.toBeNull())
    expect(panel.container.querySelector('[data-app-refusal]')).toBeNull()
    // Adjustment opens the application's permission page ON TOP of the prompt.
    fireEvent.click(document.body.querySelector('[data-onboarding-action="adjust"]')!)
    await settle()
    const dialog = document.body.querySelector('[data-manage-page]')!
    expect(dialog.querySelector('[data-manage-tab="permissions"]')?.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(document, { key: 'Escape' })
    await settle()
    // Approval grants, records, and re-runs the page's read (one remount).
    fireEvent.click(document.body.querySelector('[data-onboarding-action="allow-all"]')!)
    await settle()
    expect(harness.remote.grant).toHaveBeenCalledWith({ kind: 'app', appId: 'workbook' }, ['capability:storage'])
    expect(harness.remote.markOnboardingSeen).toHaveBeenCalled()
    await waitFor(() => expect(mounts).toBe(2))
    await harness.runtime.dispose()
  })

  it('tells a declaration problem from a grantable one, and offers no empty promise', async () => {
    const harness = await mountPanel((remote) => {
      remote.call.mockResolvedValue(ok<CallOutcome>({
        callId: 'runtime-1', status: 'failed', error: { code: 'capability-undeclared', message: 'never declared storage', }
      }))
    })
    register(harness, 'workbook', {
      Component: (props) => (
        <button type="button" onClick={() => { void props.call('read', {}) }}>read</button>
      ),
    })
    const panel = renderPanel(harness)
    await settle()
    fireEvent.click(panel.view.getByRole('button', { name: 'read' }))
    await settle()
    const notice = await waitFor(() => {
      const found = panel.container.querySelector('[data-app-refusal]')
      expect(found).toBeTruthy()
      return found as HTMLElement
    })
    expect(notice.getAttribute('data-app-refusal')).toBe('capability-undeclared')
    expect(notice.textContent).toContain(en['refused.undeclared'])
    // Approving anything cannot fix it, so the permission entry is not offered;
    // the re-read still is.
    expect(panel.container.querySelector('[data-app-refusal-manage]')).toBeNull()
    expect(panel.container.querySelector('[data-app-refusal-retry]')).not.toBeNull()
    await harness.runtime.dispose()
  })

  it('clears the refusal once a call of that application succeeds again', async () => {
    const harness = await mountPanel((remote) => {
      remote.call.mockResolvedValue(ok<CallOutcome>({
        callId: 'runtime-1', status: 'failed', error: { code: 'capability-not-approved', message: 'not approved', }
      }))
    })
    register(harness, 'workbook', {
      Component: (props) => (
        <button type="button" onClick={() => { void props.call('read', {}) }}>read</button>
      ),
    })
    const panel = renderPanel(harness)
    await settle()
    fireEvent.click(panel.view.getByRole('button', { name: 'read' }))
    await settle()
    await waitFor(() => expect(panel.container.querySelector('[data-app-refusal]')).toBeTruthy())

    // The human granted it; the next read succeeds and the notice is gone —
    // the record follows the outcomes, never a guess.
    harness.remote.call.mockResolvedValue(ok<CallOutcome>({ callId: 'runtime-2', status: 'success', result: null }))
    fireEvent.click(panel.view.getByRole('button', { name: 'read' }))
    await settle()
    expect(panel.container.querySelector('[data-app-refusal]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('leaves a settled outcome to the page that made the call', async () => {
    const harness = await mountPanel((remote) => {
      remote.call.mockResolvedValue(ok<CallOutcome>({
        callId: 'runtime-1', status: 'rejected', error: { code: 'denied', message: 'the user refused', }
      }))
    })
    // A page that reports its own call, the way every real one does.
    register(harness, 'workbook', {
      Component: (props) => {
        const [line, setLine] = useState('')
        return (
          <button
            type="button"
            onClick={() => {
              void props.call('write', {}).then((outcome) => {
                setLine(outcome.status === 'rejected' ? `denied: ${outcome.error?.message}` : outcome.status)
              })
            }}
          >
            {line === '' ? 'write' : line}
          </button>
        )
      },
    })
    const panel = renderPanel(harness)
    await settle()
    fireEvent.click(panel.view.getByRole('button', { name: 'write' }))
    await settle()
    // The page says it, near the control the human used…
    expect(panel.view.getByRole('button', { name: 'denied: the user refused' })).toBeDefined()
    // …and the framework adds no technical strip of its own.
    expect(document.body.querySelector('[data-app-outcome]')).toBeNull()
    expect(document.body.querySelector('[data-app-progress]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('reopens the watch stream and lets the pages re-read on reconnect', async () => {
    const harness = await mountPanel()
    const changes: number[] = []
    register(harness, 'workbook', {
      Component: (props) => {
        props.onChanged(() => { changes.push(1) })
        return <p data-testid="view-body">view</p>
      },
    })
    const panel = renderPanel(harness)
    await settle()
    expect(harness.remote.watch).toHaveBeenCalledTimes(1)
    const first = harness.stream()
    await act(async () => { harness.runtime.ctx.emit('connection/reset') })
    await settle()
    expect(first.disposed).toBe(true)
    expect(harness.remote.watch).toHaveBeenCalledTimes(2)
    // `start` + the reconnect both list; the reconnect's read is the second.
    expect(harness.remote.list.mock.calls.length).toBeGreaterThanOrEqual(2)
    // The registered page heard the reconnect (it re-reads its own data).
    expect(changes.length).toBeGreaterThanOrEqual(1)
    expect(panel.view.getByTestId('view-body')).toBeDefined()
    await harness.runtime.dispose()
  })

  it('keeps a watch carrier failure in the connection notice and clears it on reconnect', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    harness.stream().fail(new Error('api gateway: Remote stream WebSocket closed'))
    await settle()
    expect(document.body.querySelector('[data-app-error]')).toBeNull()
    expect(inDocument('[data-app-connection]').textContent).toContain(en['conn.down'])
    expect(inDocument('[data-app-connection]').getAttribute('data-app-connection-error')).toContain('Remote stream WebSocket closed')
    await act(async () => { harness.runtime.ctx.emit('connection/reset') })
    await settle()
    expect(document.body.querySelector('[data-app-connection]')).toBeNull()
    expect(document.body.querySelector('[data-app-error]')).toBeNull()
    expect(harness.remote.watch).toHaveBeenCalledTimes(2)
    await harness.runtime.dispose()
  })

  it('ignores a late failure from the watch generation a reconnect already replaced', async () => {
    const watches: LingerWatch[] = []
    const harness = await mountPanel((remote) => {
      remote.watch = vi.fn(() => {
        const watch = new LingerWatch()
        watches.push(watch)
        return watch
      }) as unknown as typeof remote.watch
    })
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    await act(async () => { harness.runtime.ctx.emit('connection/reset') })
    await settle()
    expect(watches).toHaveLength(2)
    watches[0]!.fail(new Error('late old-generation close'))
    await settle()
    expect(document.body.querySelector('[data-app-error]')).toBeNull()
    expect(document.body.querySelector('[data-app-connection]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('shows a transport failure on the error line and keeps it through a successful re-read', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValueOnce(carrierFailure<readonly AppInfo[]>())
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    expect(inDocument('[data-app-error]').getAttribute('role')).toBe('alert')
    expect(inDocument('[data-app-error]').textContent)
      .toContain('The last action failed: gateway/internal: the carrier is gone')
    // The first read failed: the rows are still unknown, and nothing pretends
    // they were empty.
    expect(inDocument('[data-app-tabs-empty]').textContent).toBe('Reading…')
    // The reconnect re-reads the rows, and they come back — a read that worked
    // says nothing about the action that did not, so the failure stays visible.
    await act(async () => { harness.runtime.ctx.emit('connection/reset') })
    await settle()
    expect(nav(panel).querySelector('[data-app-tab="workbook"]')).not.toBeNull()
    expect(inDocument('[data-app-error]').textContent).toContain('gateway/internal: the carrier is gone')
    await harness.runtime.dispose()
  })

  it('ignores a rows refresh that settles after the shell was disposed', async () => {
    let release: ((value: RemoteResult<readonly AppInfo[]>) => void) | undefined
    const harness = await mountPanel((remote) => {
      remote.list.mockImplementation(() => new Promise<RemoteResult<readonly AppInfo[]>>((resolve) => { release = resolve }))
    })
    const panel = renderPanel(harness)
    await harness.runtime.dispose()
    release?.(ok<readonly AppInfo[]>([app('workbook')]))
    await settle()
    expect(panel.container.textContent).not.toContain('workbook title')
  })

  it('clears the area when the plugin unloads', async () => {
    const harness = await mountPanel()
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    expect(panel.view.getByTestId('workbook-page')).toBeDefined()
    await harness.runtime.dispose()
    expect(harness.runtime.ctx.get('applicationViews')).toBeUndefined()
  })
})

describe('the namespace mount', () => {
  it('mounts the generated contribution when the composition has not', async () => {
    const runtime = await SlotTestRuntime.create()
    const remote = fakeRemote()
    const disposeMount = vi.fn(async () => {})
    // A Remote double without the namespace yet: `$mount` is what installs it,
    // exactly as the platform gateway does for a generated contribution.
    runtime.ctx.set('remote', {
      ...runtime.remote,
      $mount: async () => {
        runtime.remote.provideNamespaces({ applications: remote })
        return disposeMount
      },
    } as never)
    runtime.ctx.provide('layout', {
      panelInfo: { getSnapshot: () => ({ activePanelId: null }), subscribe: () => () => {} },
      selectPanel: vi.fn(),
      beginNavigation: vi.fn(() => new AbortController().signal),
      toggleSidebar: vi.fn(),
      openRightbar: vi.fn(),
      closeRightbar: vi.fn(),
    } satisfies ILayout)
    runtime.ctx.provide('connection', {} as never)
    runtime.ctx.provide('configForms', { get: () => undefined } as never)
    await runtime.ctx.plugin({ inject: localeInject, apply: applyLocale }).await()
    await runtime.declare({ 'main': { kind: 'keyed', scope: 'root' } })
    const handle = await runtime.mount({ inject: [...inject], apply })
    await settle()
    expect(remote.list).toHaveBeenCalledTimes(1)
    await handle.dispose()
    expect(disposeMount).toHaveBeenCalledTimes(1)
    await runtime.dispose()
  })
})

describe('dictionaries', () => {
  it('pairs every Chinese key with an English one', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })
})

describe('the first-run permission card through the area', () => {
  it('grants and records via 全部允许, and only records via 稍后', async () => {
    const harness = await mountPanel((remote) => {
      const row = { ...app('info-hub'), needs: ['capability:storage'] }
      remote.list.mockResolvedValue(ok([row]))
      remote.grants.mockResolvedValue(ok([]))
      remote.onboarding.mockResolvedValue(ok({ apps: {} }))
    })
    const dispose = register(harness, 'info-hub', markerPage('info-hub'))
    try {
      const panel = renderPanel(harness)
      await settle()
      fireEvent.click(navRow(panel, 'info-hub'))
      await settle()
      fireEvent.click(document.body.querySelector('[data-onboarding-action="allow-all"]')!)
      await settle()
      expect(harness.remote.grant).toHaveBeenCalledWith({ kind: 'app', appId: 'info-hub' }, ['capability:storage'])
      expect(harness.remote.markOnboardingSeen).toHaveBeenCalledWith('info-hub', 'capability:storage')
      fireEvent.click(document.body.querySelector('[data-onboarding-action="later"]')!)
      await settle()
      expect(harness.remote.markOnboardingSeen).toHaveBeenCalledTimes(2)
    } finally {
      dispose()
      await harness.runtime.dispose()
    }
  })

  it('does not record onboarding when the grant write fails', async () => {
    const harness = await mountPanel((remote) => {
      const row = { ...app('info-hub'), needs: ['capability:storage'] }
      remote.list.mockResolvedValue(ok([row]))
      remote.grants.mockResolvedValue(ok([]))
      remote.onboarding.mockResolvedValue(ok({ apps: {} }))
      remote.grant.mockResolvedValue(carrierFailure())
    })
    const dispose = register(harness, 'info-hub', markerPage('info-hub'))
    try {
      const panel = renderPanel(harness)
      await settle()
      fireEvent.click(navRow(panel, 'info-hub'))
      await settle()
      fireEvent.click(document.body.querySelector('[data-onboarding-action="allow-all"]')!)
      await settle()
      expect(harness.remote.grant).toHaveBeenCalled()
      expect(harness.remote.markOnboardingSeen).not.toHaveBeenCalled()
    } finally {
      dispose()
      await harness.runtime.dispose()
    }
  })
})

describe('the management dialog declared data', () => {
  it('shows an own-sqlite declaration', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValue(ok([{
        ...app('disk-space'),
        data: { kind: 'own-sqlite', path: 'disk-space/index.db', schemaVersion: 1 },
      }]))
    })
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="disk-space"]'))
    fireEvent.click(inDocument('[data-manage-tab="data"]'))
    await waitFor(() => expect(inDocument('[data-manage-data]')).toBeDefined())
    expect(inDocument('[data-manage-data-declared]').textContent).toContain('own-sqlite')
    expect(inDocument('[data-manage-data-declared]').textContent).toContain('disk-space/index.db')
  })

  it('reports a failed activation instead of silently bouncing back', async () => {
    const harness = await mountPanel((remote) => {
      remote.setActivation.mockResolvedValueOnce(carrierFailure())
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    await settle()
    fireEvent.click(inDocument('[data-manage-tab="status"]'))
    fireEvent.click(inDocument('[data-manage-activation] button'))
    await settle()
    expect(inDocument('[data-manage-activation-error]').textContent).toContain('not saved')
    await harness.runtime.dispose()
  })
})

describe('the management process commands', () => {
  it('shows the declared executables and commands in the permissions area', async () => {
    const harness = await mountPanel((remote) => {
      remote.list.mockResolvedValueOnce(ok([{
        ...app('workbook'),
        needs: ['capability:process'],
        process: [{ executable: 'git', commands: ['status', 'diff'], purpose: 'read a repository' }],
      }]))
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    fireEvent.click(inDocument('[data-manage-tab="permissions"]'))
    await settle()
    expect(inDocument('[data-app-process-entry="git"]')).toBeTruthy()
    expect(inDocument('[data-app-process-entry="git"]').textContent).toContain('status, diff')
    expect(inDocument('[data-app-process-entry="git"]').textContent).toContain('read a repository')
    await harness.runtime.dispose()
  })
})

describe('the management delegation records', () => {
  /** The delegation states the host can persist; each maps to one list label. */
  function delegationRows(): readonly DelegationInfo[] {
    return [
      delegationRecord({ id: 'd-pending', status: 'pending' }),
      delegationRecord({
        id: 'd-active', status: 'active', sessionId: 'area-1',
        latestReport: { outcome: 'blocked', summary: '等待答复', question: '选哪个？' },
      }),
      delegationRecord({
        id: 'd-needs', status: 'needs-person', sessionId: 'area-2',
        latestReport: { outcome: 'blocked', summary: '需要人', question: '怎么继续？' },
      }),
      delegationRecord({ id: 'd-done', status: 'ended', outcome: 'completed', latestReport: { outcome: 'completed', summary: '已完成' } }),
      delegationRecord({ id: 'd-failed', status: 'ended', outcome: 'failed' }),
      delegationRecord({ id: 'd-cancelled', status: 'ended', outcome: 'cancelled' }),
      delegationRecord({ id: 'd-interrupted', status: 'ended', outcome: 'interrupted' }),
      // The host never writes an ended record without an outcome; the list still
      // has a truthful fallback label instead of inventing a state.
      { ...delegationRecord({ id: 'd-unknown', status: 'ended' }), outcome: undefined } as unknown as DelegationInfo,
    ]
  }

  it('lists every delegation state for this application and opens the bound session', async () => {
    const opened: string[] = []
    const harness = await mountPanel(
      (remote) => {
        remote.delegations.mockResolvedValue(ok<readonly DelegationInfo[]>(delegationRows()))
        remote.delegation.mockImplementation(async (id: string) => ok(
          id === 'd-active' ? delegationRecord({ id, status: 'active', sessionId: 'area-1' }) : delegationRecord({ id }),
        ))
      },
      (ctx) => { ctx.provide('uiWorkspace', { openSession: (sessionId: string) => { opened.push(sessionId) } } as never) },
    )
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    fireEvent.click(inDocument('[data-manage-tab="permissions"]'))
    await settle()

    const label = (id: string): string => inDocument(`[data-manage-delegation="${id}"] [data-manage-delegation-state]`).textContent ?? ''
    expect(label('d-pending')).toContain('Awaiting send')
    expect(label('d-active')).toContain('Running')
    expect(label('d-active')).toContain('等待答复')
    expect(label('d-needs')).toContain('Needs a person')
    expect(label('d-done')).toContain('Completed')
    expect(label('d-failed')).toContain('Failed')
    expect(label('d-cancelled')).toContain('Cancelled')
    expect(label('d-interrupted')).toContain('Interrupted')
    expect(label('d-unknown')).toContain('Unavailable')
    // Only a pending record explains the human's next step.
    expect(inDocument('[data-manage-delegation="d-pending"] [data-manage-delegation-pending]')).toBeDefined()
    // The bound Session is the platform's identity, never the transcript.
    expect(inDocument('[data-manage-delegation="d-active"] [data-manage-delegation-session]').textContent).toBe('area-1')
    expect(document.body.querySelector('[data-manage-delegation="d-pending"] [data-manage-delegation-session]')).toBeNull()

    // Opening the execution goes through the host record and the area's own
    // Session opener, not an id the page supplied.
    fireEvent.click(inDocument('[data-manage-delegation="d-active"] [data-manage-delegation-open]'))
    await settle()
    expect(harness.remote.delegation).toHaveBeenCalledWith('d-active', 'workbook')
    expect(opened).toEqual(['area-1'])
    // A pending row gets no "open" action (nothing executes yet), and ended
    // rows get no cancel action.
    expect(document.body.querySelector('[data-manage-delegation="d-pending"] [data-manage-delegation-open]')).toBeNull()
    expect(document.body.querySelector('[data-manage-delegation="d-done"] [data-manage-delegation-cancel]')).toBeNull()
    await harness.runtime.dispose()
  })

  it('surfaces a needing-person delegation in the header and opens its queue', async () => {
    const opened: string[] = []
    const harness = await mountPanel(
      (remote) => {
        remote.delegations.mockResolvedValue(ok<readonly DelegationInfo[]>([
          delegationRecord({ id: 'd-needs', status: 'needs-person', sessionId: 'area-2', latestReport: { outcome: 'blocked', summary: 'need a person', question: 'which list?' } }),
        ]))
        remote.delegation.mockResolvedValue(ok(delegationRecord({ id: 'd-needs', status: 'needs-person', sessionId: 'area-2' })))
      },
      (ctx) => { ctx.provide('uiWorkspace', { openSession: (sessionId: string) => { opened.push(sessionId) } } as never) },
    )
    register(harness, 'workbook', markerPage('workbook'))
    renderPanel(harness)
    await settle()
    await new Promise((resolve) => { setTimeout(resolve, 250) })
    await settle()
    const notice = inDocument('[data-app-delegations]')
    expect(notice.textContent).toContain('1')
    fireEvent.click(inDocument('[data-app-delegations-open]'))
    await settle()

    const row = inDocument('[data-manage-delegation="d-needs"]')
    expect(row.textContent).toContain('which list?')
    fireEvent.click(inDocument('[data-manage-delegation="d-needs"] [data-manage-delegation-open]'))
    await settle()
    expect(harness.remote.delegation).toHaveBeenCalledWith('d-needs')
    expect(opened).toEqual(['area-2'])

    harness.remote.cancelDelegation.mockResolvedValueOnce(ok(delegationRecord({ id: 'd-needs', status: 'ended', outcome: 'cancelled' })))
    harness.remote.delegations.mockResolvedValue(ok<readonly DelegationInfo[]>([]))
    fireEvent.click(inDocument('[data-manage-delegation="d-needs"] [data-manage-delegation-end]'))
    await settle()
    expect(harness.remote.cancelDelegation).toHaveBeenCalledWith('d-needs')
    await harness.runtime.dispose()
  })

  it('shows loading, retries a failed read and reports an empty list', async () => {
    const pending = Promise.withResolvers<RemoteResult<readonly DelegationInfo[]>>()
    const harness = await mountPanel((remote) => {
      // The area's aggregate read and the tab's own read both wait.
      remote.delegations.mockReturnValueOnce(pending.promise)
      remote.delegations.mockReturnValueOnce(pending.promise)
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    fireEvent.click(inDocument('[data-manage-tab="permissions"]'))
    expect(inDocument('[data-manage-delegations-loading]')).toBeDefined()
    pending.resolve(carrierFailure<readonly DelegationInfo[]>())
    await settle()
    // A failed read is a retry, not a silently empty list.
    expect(inDocument('[data-manage-delegations-retry]')).toBeDefined()
    harness.remote.delegations.mockResolvedValue(ok<readonly DelegationInfo[]>([]))
    fireEvent.click(inDocument('[data-manage-delegations-retry]'))
    await settle()
    expect(inDocument('[data-manage-delegations-empty]')).toBeDefined()
    await harness.runtime.dispose()
  })

  it('cancels a live delegation, refreshes the list and reports a refused action', async () => {
    const harness = await mountPanel((remote) => {
      remote.delegations.mockResolvedValue(ok<readonly DelegationInfo[]>([
        delegationRecord({ id: 'd-live', status: 'active', sessionId: 'area-1' }),
      ]))
      // The first cancel is refused by the host, the retry lands.
      remote.cancelDelegation.mockResolvedValueOnce({ ok: false, error: new Error('the host refused the cancel') as never })
      remote.cancelDelegation.mockRejectedValueOnce('raw cancel failure')
    })
    register(harness, 'workbook', markerPage('workbook'))
    const panel = renderPanel(harness)
    await settle()
    openManageList(panel)
    fireEvent.click(inDocument('[data-manage-row="workbook"]'))
    fireEvent.click(inDocument('[data-manage-tab="permissions"]'))
    await settle()

    fireEvent.click(inDocument('[data-manage-delegation="d-live"] [data-manage-delegation-cancel]'))
    await settle()
    expect(harness.remote.cancelDelegation).toHaveBeenCalledWith('d-live', 'workbook')
    expect(inDocument('[data-manage-delegations-error]').textContent).toContain('the host refused the cancel')

    fireEvent.click(inDocument('[data-manage-delegation="d-live"] [data-manage-delegation-cancel]'))
    await settle()
    // A non-Error rejection is rendered as its raw text, never swallowed.
    expect(inDocument('[data-manage-delegations-error]').textContent).toContain('raw cancel failure')

    fireEvent.click(inDocument('[data-manage-delegation="d-live"] [data-manage-delegation-cancel]'))
    await settle()
    expect(document.body.querySelector('[data-manage-delegations-error]')).toBeNull()
    // A committed action re-reads the host record instead of patching a cache.
    expect(harness.remote.delegations.mock.calls.length).toBeGreaterThan(1)
    await harness.runtime.dispose()
  })
})
