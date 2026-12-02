#!/usr/bin/env node
/**
 * The data lane: is an import that was previewed against an older snapshot
 * refused once another client writes?
 *
 * Import and restore plan a short-lived, one-shot token: the commit must present
 * it, and the base it was previewed against must not have moved. Until now those
 * refusals were only proven by unit tests against the bridge, which is exactly
 * the kind of branch a browser can reach — and a user can reach it by opening a
 * second window, writing a note there, and confirming the import in the first.
 *
 * The second window is a real client, not a stand-in: same isolated instance,
 * same store, another page. Nothing here writes the store behind the UI's back,
 * so a pass means the refusal a user would hit is the one that fired.
 *
 * Usage: node tests/browser/data-import.test.mjs
 * @module tests/browser/data-import
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'
import { chromium } from 'playwright'
import { resolveChrome } from '../../scripts/playwright-chrome.mjs'
import { BROWSER_LOCALE, startInstance } from './harness.mjs'
import { dismissAppOnboarding, openApplications, openManagement } from './shell.mjs'

let instance
let browser
let page
/** The exported transfer document, reused as the import file. */
let exported = ''

before(async () => {
  instance = await startInstance()
  const executablePath = await resolveChrome()
  browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
  page = await browser.newPage({ locale: BROWSER_LOCALE, acceptDownloads: true })
  await page.goto(instance.url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => undefined)
  await openApplications(page)
  // An empty application exports `apps: {}`, which the import refuses: the
  // transfer document must name the namespace it would merge into.
  await createNote(page, '# seed for the export')
})

after(async () => {
  await browser?.close()
  await instance?.stop()
})

/** Open the notes application's data section on the management page. */
async function openNotesData() {
  if (await page.locator('[data-manage-page]').count() === 0) await openManagement(page)
  await page.locator('[data-manage-row="notes"]').click()
  await page.locator('[data-manage-tab="data"]').click()
  await page.waitForSelector('[data-manage-data]', { timeout: 20_000 })
}

/** Write one note through the UI, so the store really moves. */
async function createNote(target, text) {
  await target.locator('[data-app-tab="notes"]').first().click()
  await target.waitForTimeout(500)
  await target.waitForSelector('[data-notes-page]', { timeout: 30_000 })
  await dismissAppOnboarding(target)
  const before = await target.locator('[data-notes-note]').count()
  await target.locator('[data-notes-new]').first().click()
  const source = target.locator('[data-notes-source]').first()
  // The editor mounts after the create call resolves; typing into the old node
  // leaves the draft clean and the save button disabled (seen on a slow CI
  // runner). Wait for the field, then for save to enable, retyping if the first
  // fill landed before the editor took the value.
  await source.waitFor({ state: 'visible', timeout: 20_000 })
  const save = target.locator('[data-notes-save]').first()
  for (let attempt = 0; attempt < 3 && !(await save.isEnabled().catch(() => false)); attempt += 1) {
    await source.fill(text)
    await target.waitForTimeout(400)
  }
  await save.click()
  await target.waitForFunction(
    (count) => document.querySelectorAll('[data-notes-note]').length > count,
    before,
    { timeout: 20_000 },
  )
}

/** Write one note from a second client, so the store moves under the preview. */
async function writeFromSecondClient() {
  const other = await browser.newPage({ locale: BROWSER_LOCALE })
  try {
    await other.goto(instance.url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await other.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => undefined)
    await openApplications(other)
    await createNote(other, `# import race ${String(Date.now())}`)
  } finally {
    await other.close()
  }
}

describe('import against a moved base', () => {
  it('exports the notes data as a transfer document', async () => {
    await openNotesData()
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 20_000 }),
      page.locator('[data-manage-data-export]').click(),
    ])
    const path = await download.path()
    exported = readFileSync(path, 'utf8')
    assert.match(exported, /"apps"/u)
  })

  it('previews that file without touching the data', async () => {
    await page.locator('[data-manage-data-file]').setInputFiles({
      name: 'application-harness-notes.json',
      mimeType: 'application/json',
      buffer: Buffer.from(exported),
    })
    await page.waitForSelector('[data-manage-data-preview]', { timeout: 30_000 })
    assert.equal(await page.locator('[data-manage-data-preview]').getAttribute('data-import-phase'), 'preview')
  })

  it('refuses the commit once another client has written', async () => {
    await writeFromSecondClient()
    await page.locator('[data-manage-data-confirm]').click()
    await page.locator('[data-data-confirm-yes]').click()
    await page.waitForSelector('[data-manage-data-error]', { timeout: 20_000 })
    const error = page.locator('[data-manage-data-error]')
    // The visible line is a localized summary; the host's reason is behind the
    // diagnostics disclosure, which is where the "preview again" refusal lives.
    await error.locator('summary').click()
    const detail = await error.innerText()
    // The refusal is the conservative one: the preview no longer describes the
    // data it would merge into, so the plan is spent and must be re-read.
    assert.match(detail, /preview/iu)
    assert.equal(await page.locator('[data-manage-data-result]').count(), 0)
  })

  it('commits once the preview has been re-read', async () => {
    // The refusal path re-previews by itself; the second confirm uses that token.
    await page.waitForSelector('[data-manage-data-preview]', { timeout: 20_000 })
    await page.locator('[data-manage-data-confirm]').click()
    await page.locator('[data-data-confirm-yes]').click()
    await page.waitForSelector('[data-manage-data-result]', { timeout: 30_000 })
    assert.equal(await page.locator('[data-manage-data-reload-failed]').count(), 0)
  })

  it('restores the snapshot the import wrote', async () => {
    // The committed import leaves a `.before-import-*` sibling; restoring it is
    // the other half of this section and a separate preview/commit path.
    await page.waitForSelector('[data-manage-data-backup]', { timeout: 20_000 })
    await page.locator('[data-manage-data-restore]').first().click()
    await page.waitForSelector('[data-manage-data-restore-preview]', { timeout: 20_000 })
    await page.locator('[data-manage-data-restore-confirm]').click()
    await page.locator('[data-data-confirm-yes]').click()
    await page.waitForSelector('[data-manage-data-restore-result]', { timeout: 30_000 })
    assert.equal(await page.locator('[data-manage-data-restore-reload-failed]').count(), 0)
  })
})
