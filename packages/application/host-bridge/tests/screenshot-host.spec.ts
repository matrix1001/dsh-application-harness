// The host side of the page screenshot: the settings switch, the page binding,
// the client answer and the attachment store, one branch at a time.
import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { demoApp, host, seedConversation } from './harness.ts'

interface Bridge {
  screenshotPage(sessionId: string): Promise<{ status: string; error?: { code: string }; result?: unknown }>; setConversationWorkspace(path: string): Promise<unknown>; setScreenshotAllowed(allowed: boolean): Promise<unknown>; completePageCommand(id: string, accepted: boolean, error?: string, result?: unknown): boolean
}

async function fixture(payload: unknown | undefined, options: { readonly accepted?: boolean; readonly save?: boolean; readonly page?: boolean; readonly view?: string; readonly saveThrows?: unknown; readonly clientError?: boolean } = {}) {
  const conversation = mkdtempSync(join(tmpdir(), 'screenshot-host-'))
  const sessions = new Map([['s-conv', conversation]])
  const { bridge, ctx } = await host([demoApp('notes')], {}, { identity: { sessions } })
  ctx.provide('appTools', { mark: () => {}, unmark: () => {}, markDevelopment: () => {} } as never)
  await bridge.setConversationWorkspace(conversation)
  seedConversation(bridge, 's-conv')
  ctx.provide('appConversationContext', { get: (id: string) => id === 's-conv' && options.page !== false ? { appId: 'notes', pageId: 'p-1', ...(options.view === undefined ? { view: 'list' } : options.view === '' ? {} : { view: options.view }) } : undefined } as never)
  const saveImage = vi.fn(async (input: { data: Uint8Array; mediaType: string }) => {
    if (options.saveThrows !== undefined) throw options.saveThrows
    return { attachmentId: 'image-1', mediaType: input.mediaType, bytes: input.data.length, width: 1, height: 1 }
  })
  if (options.save !== false) ctx.provide('attachments', { saveImage } as never)
  const fake = bridge as unknown as Bridge
  const dispatch = vi.fn((_sessionId: string, command: { commandId: string }) => {
    void Promise.resolve().then(() => { fake.completePageCommand(command.commandId, options.accepted !== false, options.accepted === false && options.clientError !== false ? 'client failed' : undefined, payload) })
  })
  ;(bridge as unknown as { dispatchPageCommand: unknown }).dispatchPageCommand = dispatch
  return { bridge: fake, ctx, conversation, saveImage, cleanup: () => rmSync(conversation, { recursive: true, force: true }) }
}

const image = { dataUrl: 'data:image/webp;base64,AAAA', mediaType: 'image/webp', width: 100, height: 50 }

describe('page screenshot', () => {
  it('stores the client image and returns the attachment with page facts', async () => {
    const f = await fixture(image)
    try {
      const out = await f.bridge.screenshotPage('s-conv')
      expect(out.status).toBe('success')
      expect(out.result).toMatchObject({ pageId: 'p-1', view: 'list', width: 100, height: 50, image: { attachmentId: 'image-1' } })
      expect(f.saveImage).toHaveBeenCalled()
    } finally { f.cleanup() }
  })

  it('is exposed on the appPages service', async () => {
    const f = await fixture(image)
    try {
      const pages = f.ctx.get('appPages') as { screenshot: (id: string) => Promise<{ status: string }> }
      expect(await pages.screenshot('s-conv')).toMatchObject({ status: 'success' })
    } finally { f.cleanup() }
  })

  it('refuses a non-area Session and a disabled switch', async () => {
    const f = await fixture(image)
    try {
      expect(await f.bridge.screenshotPage('s-other')).toMatchObject({ status: 'rejected', error: { code: 'platform.page-unavailable' } })
      await f.bridge.setScreenshotAllowed(false)
      expect(await f.bridge.screenshotPage('s-conv')).toMatchObject({ status: 'rejected', error: { code: 'platform.denied' } })
      await f.bridge.setScreenshotAllowed(true)
    } finally { f.cleanup() }
  })

  it('refuses when no page is open', async () => {
    const f = await fixture(image, { page: false })
    try {
      expect(await f.bridge.screenshotPage('s-conv')).toMatchObject({ status: 'rejected', error: { code: 'platform.page-unavailable' } })
    } finally { f.cleanup() }
  })

  it('refuses a client refusal, a missing result and an invalid payload', async () => {
    const refused = await fixture(image, { accepted: false })
    try {
      expect(await refused.bridge.screenshotPage('s-conv')).toMatchObject({ status: 'rejected', error: { code: 'platform.screenshot-unavailable' } })
    } finally { refused.cleanup() }
    const missing = await fixture(undefined)
    try {
      expect(await missing.bridge.screenshotPage('s-conv')).toMatchObject({ status: 'rejected', error: { code: 'platform.screenshot-unavailable' } })
    } finally { missing.cleanup() }
    const invalid = await fixture({ dataUrl: 1, mediaType: 'image/webp', width: 1, height: 1 })
    try {
      expect(await invalid.bridge.screenshotPage('s-conv')).toMatchObject({ status: 'rejected', error: { code: 'platform.screenshot-unavailable' } })
    } finally { invalid.cleanup() }
  })

  it('refuses an unsupported encoding and a mismatched media type', async () => {
    const bad = await fixture({ ...image, dataUrl: 'data:image/gif;base64,AAAA' })
    try {
      expect(await bad.bridge.screenshotPage('s-conv')).toMatchObject({ status: 'rejected', error: { code: 'platform.screenshot-unavailable' } })
    } finally { bad.cleanup() }
    const mismatch = await fixture({ ...image, mediaType: 'image/png' })
    try {
      expect(await mismatch.bridge.screenshotPage('s-conv')).toMatchObject({ status: 'rejected', error: { code: 'platform.screenshot-unavailable' } })
    } finally { mismatch.cleanup() }
  })

  it('omits the view when the page reports none and passes a non-Error save failure through', async () => {
    const noView = await fixture(image, { view: '' })
    try {
      const out = await noView.bridge.screenshotPage('s-conv')
      expect(out.result).toMatchObject({ view: 'default' })
    } finally { noView.cleanup() }
    const failed = await fixture(image, { saveThrows: 'disk offline' })
    try {
      const out = await failed.bridge.screenshotPage('s-conv')
      expect(out).toMatchObject({ status: 'rejected', error: { code: 'platform.screenshot-unavailable' } })
    } finally { failed.cleanup() }
  })

  it('reports a client refusal without an error message', async () => {
    const f = await fixture(image, { accepted: false, clientError: false })
    try {
      expect(await f.bridge.screenshotPage('s-conv')).toMatchObject({ status: 'rejected', error: { code: 'platform.screenshot-unavailable' } })
    } finally { f.cleanup() }
  })

  it('refuses without an attachment store and reports a save failure', async () => {
    const none = await fixture(image, { save: false })
    try {
      expect(await none.bridge.screenshotPage('s-conv')).toMatchObject({ status: 'rejected', error: { code: 'platform.screenshot-unavailable' } })
    } finally { none.cleanup() }
    const failing = await fixture(image)
    try {
      failing.saveImage.mockRejectedValueOnce(new Error('disk full'))
      expect(await failing.bridge.screenshotPage('s-conv')).toMatchObject({ status: 'rejected', error: { code: 'platform.screenshot-unavailable' } })
    } finally { failing.cleanup() }
  })
})
