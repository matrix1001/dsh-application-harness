#!/usr/bin/env node
/**
 * The browser lane's accessibility scan: which violations can be found without
 * a human?
 *
 * The repository already states what automation cannot prove (11 §3.9): 2× zoom
 * and a real screen reader stay manual. This lane covers the part that CAN be
 * decided mechanically — WCAG A/AA rules axe-core can evaluate against the
 * rendered DOM.
 *
 * Scope is the applications area, not the whole document: a page-wide scan
 * reported 21 platform-owned violations (sidebar, account settings, workspace
 * list) against one of ours, and freezing those would hide this repository's
 * own regressions behind upstream noise. The area has none left, so the lane
 * asserts zero — every future violation is ours.
 *
 * `axe-core` is injected as a script and run in the page (this repository uses
 * the plain `playwright` library, not `@playwright/test`, so `@axe-core/playwright`
 * is not on the path).
 *
 * Usage: node tests/browser/a11y.test.mjs
 * @module tests/browser/a11y
 */

import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { after, before, describe, it } from 'node:test'
import { chromium } from 'playwright'
import { resolveChrome } from '../../scripts/playwright-chrome.mjs'
import { BROWSER_LOCALE, startInstance } from './harness.mjs'
import { dismissAppOnboarding, openApplications, openManagement } from './shell.mjs'

const require = createRequire(import.meta.url)
const AXE_PATH = require.resolve('axe-core/axe.min.js')
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

/** One violation, reduced to what identifies it across runs. */
const keyOf = entry => `${entry.page} :: ${entry.rule} :: ${entry.target}`

let instance
let browser
let page

/** Every violation found so far, in document order per page. */
const found = []

/**
 * Scan the current page state and append its violations.
 * @param {string} label - the page label recorded with each violation.
 */
async function scan(label) {
  // axe is page-scoped and does not survive navigation, so it is injected per state.
  await page.addScriptTag({ path: AXE_PATH })
  const results = await page.evaluate(async (tags) => {
    // Scope: the platform shell is not this repository's to fix. Scanning the
    // whole document reported 21 platform-owned violations (sidebar, account
    // settings, workspace list) against a 22nd that is ours, so a page-wide
    // baseline would have frozen upstream bugs and hidden our own regressions.
    const area = document.querySelector('[data-applications-area]')
    if (area === null) return null
    const outcome = await globalThis.axe.run(area, { runOnly: { type: 'tag', values: tags } })
    return outcome.violations.map(violation => ({
      rule: violation.id,
      targets: violation.nodes.map(node => node.target.join(' ')),
      html: violation.nodes.map(node => node.html).join('\n'),
    }))
  }, TAGS)
  if (results === null) throw new Error(`the applications area is not mounted while scanning ${label}`)
  for (const violation of results) {
    for (const target of violation.targets) found.push({ page: label, rule: violation.rule, target, html: violation.html })
  }
}

before(async () => {
  instance = await startInstance()
  const executablePath = await resolveChrome()
  browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
  page = await browser.newPage({ locale: BROWSER_LOCALE })
  await page.goto(instance.url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => undefined)
  // Keyless is the state this lane is meant to scan: the shell closes the
  // account gate itself, and a real credential would change the app surfaces.
  await openApplications(page)
})

after(async () => {
  await browser?.close()
  await instance?.stop()
})

describe('accessibility scan', () => {
  it('scans the applications shell', async () => {
    await scan('applications-shell')
  })

  it('scans the management page', async () => {
    await openManagement(page)
    await scan('management')
    // Leaving the way a user does also drops the overlay that would otherwise
    // intercept the next tab click.
    await page.locator('[data-manage-return]').click()
    await page.waitForSelector('[data-manage-page]', { state: 'detached', timeout: 10_000 })
  })

  it('scans every deployed application page', async () => {
    // The area's first-run card can mount after the shell scan; a modal mask
    // would intercept every tab click below.
    await dismissAppOnboarding(page)
    const ids = await page.$$eval('[data-app-tab]', nodes => nodes.map(node => node.getAttribute('data-app-tab')))
    assert.ok(ids.length > 0, 'the applications rail shows no app tab')
    for (const id of ids) {
      await page.locator(`[data-app-tab="${id}"]`).first().click()
      await page.waitForTimeout(600)
      // A tab that first opens its app can raise the area's capability card,
      // which mounts a modal mask over the page that would otherwise be scanned.
      await dismissAppOnboarding(page)
      await scan(`app:${id}`)
    }
  })

  it('has no automatically detectable violations in the applications area', () => {
    assert.deepEqual(
      found.map(keyOf).sort().slice(0, 10),
      [],
      `${String(found.length)} accessibility violation(s) in the applications area; fix them rather than narrowing the scan`,
    )
  })
})
