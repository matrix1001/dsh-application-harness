#!/usr/bin/env node
/**
 * The browser smoke lane: does the assembled product actually work?
 *
 * Unit coverage proves lines ran; these flows prove the product a user gets —
 * the platform shell boots the composed profile and the applications area
 * renders every deployed app. They run against an isolated instance
 * (`harness.mjs`), never the daily one.
 *
 * App-surface flows (opening the local applications and asserting their
 * anchors) need no API key: the app pages mount against the isolated workspace's
 * local data. Network/model flows, when added, belong behind an explicit key
 * gate of their own; they must not decide whether the local surfaces are
 * exercised.
 *
 * Usage: node tests/browser/smoke.test.mjs
 * @module tests/browser/smoke
 */

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { chromium } from 'playwright'
import { resolveChrome } from '../../scripts/playwright-chrome.mjs'
import { BROWSER_LOCALE, ROOT, startInstance } from './harness.mjs'

let instance
let browser
let page
const failures = []
// Chromium reports ERR_NETWORK_CHANGED for an in-flight background poll when
// the host's network state changes; the request never reached the server, so it
// is environment noise rather than a page or application defect. Every other
// page, console and request failure still reaches the final assertion.
const TRANSIENT_NETWORK = /net::ERR_NETWORK_CHANGED/u
before(async () => {
  instance = await startInstance()
  const executablePath = await resolveChrome()
  browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
  page = await browser.newPage({ locale: BROWSER_LOCALE })
  page.on('pageerror', error => failures.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() === 'error' && !TRANSIENT_NETWORK.test(message.text())) failures.push(`console: ${message.text()}`)
  })
  page.on('requestfailed', (request) => {
    const error = request.failure()?.errorText ?? ''
    if (!TRANSIENT_NETWORK.test(error)) failures.push(`requestfailed: ${request.url()} ${error}`)
  })
  await page.goto(instance.url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => undefined)
  await dismissOverlays()
  await openApplications()
})

after(async () => {
  await browser?.close()
  await instance?.stop()
})

/**
 * Close first-boot overlays. A fresh isolated home shows the platform's preview
 * note and may open the workspace picker; both mount a modal mask that would
 * otherwise intercept every click.
 */
async function dismissOverlays() {
  // The preview note mounts after the shell; wait for it rather than racing it.
  const cont = page.locator('button[aria-label="继续"], button[aria-label="Continue"], button').filter({ hasText: /^(继续|Continue)$/u })
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if ((await cont.count()) > 0) { await cont.first().click().catch(() => undefined); break }
    await page.waitForTimeout(250)
  }
  await page.keyboard.press('Escape').catch(() => undefined)
  await page.waitForTimeout(300)
}

/** Open the applications area once; later calls are a no-op while the rail is up. */
async function openApplications() {
  if (await page.locator('[data-app-tabs]').first().isVisible().catch(() => false)) return
  await dismissOverlays()
  const entry = page.locator('button[aria-label="应用"], button[aria-label="Applications"]')
  if (await entry.count()) await entry.first().click()
  // A fresh home may still ask which workspace to use; pick the seeded one.
  const picker = page.locator('button[aria-label="选择工作区"], button[aria-label="Choose workspace"]')
  if (await picker.count()) await picker.first().click().catch(() => undefined)
  const seeded = page.getByText('browser', { exact: true })
  if (await seeded.count()) await seeded.first().click().catch(() => undefined)
  await page.waitForSelector('[data-app-tabs]', { timeout: 60_000 })
  await dismissAppOnboarding()
}

/** Open the full management page from the header's app panel. */
async function openManagement() {
  if (await page.locator('[data-manage-page]').count() === 0) {
    await page.locator('[data-app-all]').click()
    await page.waitForSelector('[data-app-apps-panel]', { timeout: 10_000 })
    await page.locator('[data-app-manage-list]').click()
  }
  await page.waitForSelector('[data-manage-page]', { timeout: 15_000 })
}

/** Allow or postpone the app-area's first-run capability card before clicking a tab. */
async function dismissAppOnboarding() {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const allow = page.locator('[data-onboarding-action="allow-all"]')
    if ((await allow.count()) > 0) {
      await allow.first().click().catch(() => undefined)
      await page.waitForTimeout(500)
      continue
    }
    const later = page.locator('button').filter({ hasText: /^(稍后|Later)$/u })
    if ((await later.count()) > 0) {
      await later.first().click().catch(() => undefined)
      await page.waitForTimeout(300)
      continue
    }
    break
  }
}

describe('browser smoke', () => {
  it('renders every deployed app in the declared default order', async () => {
    await page.waitForFunction(() => document.querySelectorAll('[data-app-tab]').length >= 5, null, { timeout: 60_000 })
    const nav = await page.$$eval('[data-app-tab]', nodes => nodes.map(node => node.getAttribute('data-app-tab')))
    // The deployment descriptor's application order is the area's default
    // order; the generated bundle patch keeps it, so a reorder there shows up
    // here first.
    assert.deepEqual(nav, ['home', 'notes', 'todo', 'inbox', 'git-browser'])
  })

  it('creates and persists a note through the real storage path', async () => {
    await page.locator('[data-app-tab="notes"]').first().click()
    await page.waitForTimeout(500)
    await dismissAppOnboarding()
    await page.waitForSelector('[data-notes-page]', { timeout: 30_000 })
    assert.equal(await page.locator('[data-notes-page]').first().isVisible(), true)
    await page.locator('[data-notes-new]').first().click()
    await page.locator('[data-notes-source]').first().fill('# browser smoke note')
    await page.locator('[data-notes-save]').first().click()
    await page.waitForFunction(() => document.querySelectorAll('[data-notes-note]').length > 0, undefined, { timeout: 15_000 })
    assert.ok(await page.locator('[data-notes-note]').count() > 0)
  })

  it('opens the inbox application and shows its surface', async () => {
    await page.locator('[data-app-tab="inbox"]').first().click()
    await page.waitForTimeout(500)
    await dismissAppOnboarding()
    await page.waitForSelector('[data-inbox-page]', { timeout: 30_000 })
    assert.equal(await page.locator('[data-inbox-page]').first().isVisible(), true)
    assert.equal(await page.locator('[data-inbox-filter="need"]').count(), 1)
    // The form dialogs live in the shared portal now: the page's container
    // containment must not re-anchor their mask or center.
    await page.locator('button').filter({ hasText: /^添加链接$/u }).first().click()
    await page.waitForSelector('[data-inbox-dialog="link"]', { timeout: 15_000 })
    const modal = await page.evaluate(() => {
      const dialog = document.querySelector('[data-inbox-dialog="link"]')
      const panel = dialog?.closest('[role="dialog"]') ?? dialog
      const mask = document.querySelector('[data-modal-backdrop]')
      const rect = panel?.getBoundingClientRect()
      const maskRect = mask?.getBoundingClientRect()
      return {
        inPage: dialog?.closest('[data-inbox-page]') !== null,
        centeredX: rect === undefined ? false : Math.abs((rect.left + rect.right) / 2 - innerWidth / 2) < 4,
        maskFull: maskRect === undefined ? false : Math.abs(maskRect.width - innerWidth) < 2 && Math.abs(maskRect.height - innerHeight) < 2,
      }
    })
    assert.equal(modal.inPage, false)
    assert.equal(modal.centeredX, true)
    assert.equal(modal.maskFull, true)
    await page.locator('[role="dialog"] button[aria-label="关闭"]').first().click()
    await page.waitForSelector('[data-inbox-dialog="link"]', { state: 'detached', timeout: 15_000 })
  })

  it('opens the todo application on its today view', async () => {
    await page.locator('[data-app-tab="todo"]').first().click()
    await page.waitForTimeout(500)
    await dismissAppOnboarding()
    await page.waitForSelector('[data-todo-page]', { timeout: 30_000 })
    await page.waitForSelector('[data-today-view]', { timeout: 30_000 })
    assert.equal(await page.locator('[data-today-view]').first().isVisible(), true)
  })

  it('opens the home dashboard and shows its cards', async () => {
    await page.locator('[data-app-tab="home"]').first().click()
    await page.waitForTimeout(500)
    await dismissAppOnboarding()
    await page.waitForSelector('[data-home-page]', { timeout: 30_000 })
    await page.waitForSelector('[data-home-card="inbox"]', { state: 'attached', timeout: 30_000 })
    assert.equal(await page.locator('[data-home-page]').first().isVisible(), true)
    await page.waitForFunction(
      () => document.querySelector('[data-home-card="inbox"]')?.getAttribute('data-home-card-state') === 'ready',
      undefined,
      { timeout: 15_000 },
    )
    // 1280 resolves to the narrow composition: the cards live in the hidden right
    // column, and the compact strip carries the same bounded state on screen.
    assert.equal(await page.locator('[data-home-card="inbox"]').isVisible(), false)
    assert.equal(await page.locator('[data-home-quick-status]').isVisible(), true)
    assert.equal(await page.locator('[data-home-quick-stat="inbox"]').getAttribute('data-home-quick-stat-state'), 'ready')
    assert.ok((await page.locator('[data-home-quick-stat="inbox"]').textContent()).includes('需读'))
    assert.equal(await page.locator('[data-home-briefing]').count(), 1)
    assert.equal(await page.locator('[data-home-briefing]').getAttribute('data-home-briefing-state'), 'idle')
    assert.equal(await page.locator('[data-home-changes]').count(), 1)
    assert.equal(await page.locator('[data-home-weekly]').count(), 1)
  })

  it('installs every opened module stylesheet through the platform metadata', async () => {
    // The shell and each opened application view own their CSS through
    // `meta.stylesheets`; the platform DocumentStyles renderer installs one
    // `data-plugin`/`data-path` element per stylesheet. A missing or empty
    // element means the bundle lost the handoff (the old in-factory injection
    // would leave neither attribute).
    const installed = await page.evaluate(() => [...document.querySelectorAll('style[data-plugin][data-path]')]
      .map(node => ({ plugin: node.dataset.plugin, path: node.dataset.path, length: node.textContent?.length ?? 0 })))
    const owned = [
      ['@matrix1001/dsh-application-harness-client-applications', 'src/client/tokens.module.css'],
      ['@matrix1001/dsh-application-harness-notes-view', 'src/client/NotesView.module.css'],
      ['@matrix1001/dsh-application-harness-inbox-view', 'src/client/InboxView.module.css'],
      ['@matrix1001/dsh-application-harness-todo-view', 'src/client/TodoView.module.css'],
      ['@matrix1001/dsh-application-harness-home-view', 'src/client/HomeView.module.css'],
    ]
    for (const [plugin, path] of owned) {
      const style = installed.find(entry => entry.plugin === plugin && entry.path === path)
      assert.ok(style !== undefined, `no platform style element for ${plugin} ${path}`)
      assert.ok(style.length > 0, `empty platform style element for ${plugin} ${path}`)
    }
  })

  it('opens the application dock entry and offers first-use setup', async () => {
    // The header entry is the only path into the application-area conversation.
    // A fresh isolated home has no remembered conversation, so the entry opens
    // the first-use setup dialog; cancelling returns to the page without
    // creating a Workspace or a Session.
    await page.locator('[data-sidebar-right-expand]').first().click()
    await page.waitForSelector('[data-app-conversation-setup]', { timeout: 30_000 })
    await page.locator('[data-app-conversation-setup-cancel]').first().click()
    await page.waitForSelector('[data-app-conversation-setup]', { state: 'detached', timeout: 15_000 })
  })

  it('keeps every header action at 32×32 with a 16×16 glyph', async () => {
    const sizes = await page.evaluate(() => {
      const read = (selector) => {
        const node = document.querySelector(selector)
        if (node === null) return null
        const box = node.getBoundingClientRect()
        const svg = node.querySelector('svg')?.getBoundingClientRect()
        return { width: box.width, height: box.height, iconWidth: svg?.width, iconHeight: svg?.height }
      }
      return {
        back: read('[data-app-back]'),
        all: read('[data-app-all]'),
        menu: read('[data-app-menu]'),
        expand: read('[data-sidebar-right-expand]'),
        tab: read('[data-app-tab]'),
      }
    })
    for (const action of [sizes.back, sizes.all, sizes.menu, sizes.expand]) {
      assert.equal(action.width, 32)
      assert.equal(action.height, 32)
      assert.equal(action.iconWidth, 16)
      assert.equal(action.iconHeight, 16)
    }
    assert.equal(sizes.tab.height, 28)
    assert.equal(sizes.tab.iconWidth, 16)
    assert.equal(sizes.tab.iconHeight, 16)
  })

  it('lists every application in the header panel and pins from the row', async () => {
    await page.locator('[data-app-all]').click()
    await page.waitForSelector('[data-app-apps-panel]', { timeout: 10_000 })
    assert.equal(await page.locator('[data-app-apps-row]').count(), 5)
    assert.equal(await page.locator('[data-app-pin-toggle]').count(), 5)
    const pin = page.locator('[data-app-pin-toggle="git-browser"]')
    assert.equal(await pin.getAttribute('aria-pressed'), 'true')
    await pin.click()
    await page.waitForTimeout(200)
    assert.equal(await page.locator('[data-app-apps-panel]').count(), 1)
    assert.equal(await page.locator('[data-app-pin-toggle="git-browser"]').getAttribute('aria-pressed'), 'false')
    assert.equal(await page.locator('[data-app-tab="git-browser"]').count(), 0)
    await page.locator('[data-app-pin-toggle="git-browser"]').click()
    await page.waitForTimeout(200)
    assert.equal(await page.locator('[data-app-tab="git-browser"]').count(), 1)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
    assert.equal(await page.locator('[data-app-apps-panel]').count(), 0)
    assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-app-all')), true)
  })

  it('keeps the management footer visible when the application list overflows', async () => {
    await page.setViewportSize({ width: 1440, height: 260 })
    await page.locator('[data-app-all]').click()
    await page.waitForSelector('[data-app-apps-panel]', { timeout: 10_000 })
    const panel = await page.locator('[data-app-apps-panel]').boundingBox()
    const footer = await page.locator('[data-app-manage-list]').boundingBox()
    assert.ok(panel !== null && footer !== null)
    assert.ok(footer.y + footer.height <= panel.y + panel.height + 1, 'the management footer stays inside the panel')
    const list = await page.evaluate(() => {
      const element = document.querySelector('[data-app-apps-panel] ul')
      return element === null ? undefined : { scrollHeight: element.scrollHeight, clientHeight: element.clientHeight }
    })
    assert.ok(list !== undefined && list.scrollHeight > list.clientHeight, 'only the application list scrolls')
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  it('disables and re-enables an application without losing its data', async () => {
    await openManagement()
    await page.locator('[data-manage-row="notes"]').click()
    await page.waitForSelector('[data-manage-activation]', { timeout: 10_000 })
    await page.locator('[data-manage-activation] button').click()
    await page.waitForSelector('[data-manage-activation][data-activation="disabled"]', { timeout: 20_000 })
    await page.locator('[data-manage-return]').click()
    await page.waitForSelector('[data-manage-page]', { state: 'detached', timeout: 10_000 })

    await openManagement()
    await page.locator('[data-manage-row="notes"]').click()
    await page.locator('[data-manage-activation] button').click()
    await page.waitForSelector('[data-manage-activation][data-activation="enabled"]', { timeout: 20_000 })
    await page.locator('[data-manage-return]').click()
    await page.waitForSelector('[data-manage-page]', { state: 'detached', timeout: 10_000 })

    await page.locator('[data-app-tab="notes"]').click()
    await page.waitForSelector('[data-notes-page]', { timeout: 30_000 })
    await page.waitForFunction(() => document.querySelectorAll('[data-notes-note]').length > 0, undefined, { timeout: 15_000 })
    assert.ok(await page.locator('[data-notes-note]').count() > 0, 'the note survives the stop/start cycle')
  })

  it('keeps the narrow layouts free of horizontal overflow', async () => {
    for (const size of [{ width: 720, height: 450 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size)
      await page.waitForTimeout(300)
      const overflow = await page.evaluate(() => ({
        document: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }))
      assert.ok(overflow.document <= overflow.client + 1, `no horizontal overflow at ${size.width}px (${overflow.document} > ${overflow.client})`)
      assert.equal(await page.locator('[data-app-tabs]').first().isVisible(), true)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
  })

  it('reorders the tab strip by dragging a whole tab', async () => {
    const before = await page.$$eval('[data-app-tab]', nodes => nodes.map(node => node.getAttribute('data-app-tab')))
    const first = page.locator('[data-app-tab]').first()
    const last = page.locator('[data-app-tab]').last()
    const lastBox = await last.boundingBox()
    assert.ok(lastBox !== null)
    await first.dragTo(last, { targetPosition: { x: lastBox.width - 2, y: lastBox.height / 2 } })
    await page.waitForTimeout(400)
    const after = await page.$$eval('[data-app-tab]', nodes => nodes.map(node => node.getAttribute('data-app-tab')))
    assert.equal(after.length, before.length)
    assert.deepEqual([...after].sort(), [...before].sort())
    assert.notEqual(after[0], before[0])
  })

  it('keeps the dock seam on one pixel column and restores the expand icon', async () => {
    // The dock only sits beside the page above a 1040px AREA width; the default
    // 1280px page leaves 1000px for the area, which is the narrow overlay mode.
    await page.setViewportSize({ width: 1440, height: 900 })
    // Seed the dock preference, reload, and re-enter the area: the panel needs
    // a real 420px dock, and a fresh area has no Conversation to set one up.
    await page.evaluate(() => {
      const key = 'dsh.applications.preferences.v1'
      const raw = localStorage.getItem(key)
      const value = raw === null ? { navOrder: [] } : JSON.parse(raw)
      localStorage.setItem(key, JSON.stringify({ ...value, lastAppId: 'home', dockExpanded: true, dockWidth: 420 }))
    })
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 })
    await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => undefined)
    await openApplications()
    await page.waitForSelector('[data-app-dock-strip]', { timeout: 30_000 })
    await page.waitForTimeout(400)
    const seam = await page.evaluate(() => {
      const strip = document.querySelector('[data-app-dock-strip]').getBoundingClientRect()
      const body = document.querySelector('[data-app-dock-body]').getBoundingClientRect()
      const header = document.querySelector('[data-app-header]').getBoundingClientRect()
      return { stripLeft: strip.left, bodyLeft: body.left, stripBottom: strip.bottom, headerBottom: header.bottom }
    })
    assert.equal(seam.stripLeft, seam.bodyLeft)
    assert.equal(seam.stripBottom, seam.headerBottom)
    await page.locator('[data-app-dock-collapse]').click()
    await page.waitForTimeout(500)
    const expand = await page.evaluate(() => {
      const node = document.querySelector('[data-sidebar-right-expand]')
      const box = node.getBoundingClientRect()
      const svg = node.querySelector('svg').getBoundingClientRect()
      return { width: box.width, height: box.height, iconWidth: svg.width, iconHeight: svg.height }
    })
    assert.deepEqual(expand, { width: 32, height: 32, iconWidth: 16, iconHeight: 16 })
  })

  it('keeps a development Session across reload and opens it without area setup', async () => {
    await page.locator('[data-app-tab="notes"]').first().click()
    await page.waitForTimeout(400)
    await dismissAppOnboarding()
    await page.waitForSelector('[data-notes-page]', { timeout: 30_000 })
    await page.locator('[data-app-menu]').click()
    await page.waitForTimeout(300)
    await page.getByRole('menuitem', { name: /开发此应用|Develop this application/u }).click()
    await page.waitForSelector('[data-develop-dialog]', { timeout: 15_000 })
    await page.locator('[data-develop-submit]').click()
    await page.waitForSelector('[data-develop-created]', { timeout: 90_000 })
    const sessionId = (await page.locator('[data-develop-dialog] code').last().innerText()).trim()
    // The development Session works in the application's own source root, not
    // the repository root: that directory is the write boundary and the
    // identity. No registration record exists.
    const workspacePath = join(ROOT, 'tmp', 'browser', 'home', 'storages', 'workspace.json')
    const workspace = JSON.parse(readFileSync(workspacePath, 'utf8'))
    const devWorkspace = Object.values(workspace.tables.workspaces).find(entry => entry.sessionIds.includes(sessionId))
    assert.ok(devWorkspace !== undefined, 'the development Session has a Workspace')
    assert.equal(devWorkspace.path, join(ROOT, 'apps', 'notes'))
    await page.locator('[data-develop-done]').click()
    await page.waitForTimeout(300)

    // A reload used to clear the binding because the source-Workspace Session
    // is absent from the area Workspace's session list.
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 })
    await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => undefined)
    await dismissOverlays()
    await openApplications()
    // The Session is still listed for this application after a reload: the
    // Workspace directory is the identity, not a browser-only mapping.
    await page.locator('[data-app-menu]').click()
    await page.waitForTimeout(300)
    await page.getByRole('menuitem', { name: /开发此应用|Develop this application/u }).click()
    await page.waitForSelector(`[data-develop-existing-session="${sessionId}"]`, { timeout: 15_000 })
    // Unbind it from the dialog: the listing mark and the browser mapping go.
    await page.locator(`[data-develop-archive="${sessionId}"]`).click()
    await page.waitForSelector(`[data-develop-existing-session="${sessionId}"]`, { state: 'detached', timeout: 30_000 })
    assert.equal(await page.locator(`[data-develop-existing-session="${sessionId}"]`).count(), 0, 'the forgotten Session leaves the dialog list')
  })

  it('captures the visible application page as a real browser image', async () => {
    const cancel = page.locator('[data-develop-cancel]')
    if (await cancel.count() > 0) await cancel.first().click()
    await openApplications()
    await page.waitForTimeout(600)
    await page.locator('[data-app-tab="notes"]').first().click()
    await page.waitForTimeout(400)
    await dismissAppOnboarding()
    await page.waitForSelector('[data-notes-page]', { timeout: 30_000 })
    // The production bundle embeds html-to-image; inject the same library build
    // to prove the real view host is capturable (WebP or its PNG fallback).
    const library = join(dirname(createRequire(join(ROOT, 'packages/client/applications/package.json')).resolve('html-to-image')), '..', 'dist', 'html-to-image.js')
    await page.addScriptTag({ path: library })
    const shot = await page.evaluate(async () => {
      const host = document.querySelector('[data-app-view-host]')
      if (!(host instanceof HTMLElement)) return null
      const rect = host.getBoundingClientRect()
      const pixelRatio = Math.min(2, 1600 / Math.max(rect.width, rect.height))
      const canvas = await window.htmlToImage.toCanvas(host, {
        pixelRatio,
        cacheBust: true,
        backgroundColor: getComputedStyle(host).backgroundColor || '#ffffff',
      })
      const webp = canvas.toDataURL('image/webp', 0.9)
      return {
        width: canvas.width,
        height: canvas.height,
        data: webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png'),
      }
    })
    assert.ok(shot !== null, 'the page host is visible')
    assert.ok(shot.width > 0 && shot.height > 0, 'the capture has pixels')
    assert.match(shot.data, /^data:image\/(webp|png);base64,/u)
    assert.ok(shot.data.length > 1_000, 'the capture is a non-trivial image')
  })

  it('keeps the status reachable and blocks the covered surface when the dock overlays the page', async () => {
    // Open the dock where it sits beside the page (wide), then shrink the area
    // under 1040: the dock becomes the overlay, hides the app header and must
    // carry the status control itself.
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.evaluate(() => {
      const key = 'dsh.applications.preferences.v1'
      const raw = localStorage.getItem(key)
      const value = raw === null ? { navOrder: [] } : JSON.parse(raw)
      localStorage.setItem(key, JSON.stringify({ ...value, lastAppId: 'home', dockExpanded: true, dockWidth: 420 }))
    })
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 })
    await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => undefined)
    await openApplications()
    await page.waitForSelector('[data-app-dock-strip]', { timeout: 30_000 })
    await page.waitForTimeout(400)
    await page.setViewportSize({ width: 1000, height: 900 })
    await page.waitForTimeout(600)
    const before = await page.evaluate(() => ({
      dockStatus: document.querySelector('[data-app-dock-status]') !== null,
      surfaceInert: document.querySelector('[data-app-surface]')?.hasAttribute('inert') ?? false,
      appHeaderHidden: (() => {
        const header = document.querySelector('[data-app-header]')
        return header === null ? false : header.getBoundingClientRect().width === 0
      })(),
    }))
    assert.equal(before.dockStatus, true)
    assert.equal(before.surfaceInert, true)
    assert.equal(before.appHeaderHidden, true)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    const after = await page.evaluate(() => ({
      strip: document.querySelector('[data-app-dock-strip]') !== null,
      surfaceInert: document.querySelector('[data-app-surface]')?.hasAttribute('inert') ?? false,
      focusExpand: document.activeElement?.hasAttribute('data-sidebar-right-expand') ?? false,
    }))
    assert.equal(after.strip, false)
    assert.equal(after.surfaceInert, false)
    assert.equal(after.focusExpand, true)
    // Closing an overlay dock must be stable, not a one-frame state that a
    // late preference write or re-render can undo.
    await page.waitForTimeout(1200)
    const stable = await page.evaluate(() => {
      const tabs = document.querySelector('[data-app-tabs]')
      const box = tabs?.getBoundingClientRect()
      return {
        strip: document.querySelector('[data-app-dock-strip]') !== null,
        tabsVisible: box === undefined ? false : box.width > 0 && box.height > 0,
      }
    })
    assert.equal(stable.strip, false)
    assert.equal(stable.tabsVisible, true)
  })

  it('reported no page errors or console errors', () => {
    assert.deepEqual(failures, [])
  })
})
