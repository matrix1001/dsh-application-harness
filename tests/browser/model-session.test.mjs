#!/usr/bin/env node
/**
 * The real-model lane: a development Session asks a real model to write through
 * the application tool, the human answers the confirmation the product actually
 * shows, and the call lands in the notes app.
 *
 * This is the one chain unit/component tests cannot prove: the platform model
 * call, the scoped `applications` tool, the forced confirmation and the
 * approval card are all real. It needs a model key, so it is a separate
 * opt-in command (`pnpm run test:browser:model`) and skips without
 * `DSH_E2E_MODEL_KEY`/`DEEPSEEK_API_KEY`. Nothing here is asserted from a
 * stand-in: a missing key skips instead of passing.
 *
 * Usage: DSH_E2E_MODEL_KEY=... pnpm run test:browser:model
 * @module tests/browser/model-session
 */

import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { chromium } from 'playwright'
import { resolveChrome } from '../../scripts/playwright-chrome.mjs'
import { BROWSER_LOCALE, startInstance } from './harness.mjs'

const KEY = (process.env.DSH_E2E_MODEL_KEY || process.env.DEEPSEEK_API_KEY || '').trim()
const MARKER = 'browser-model-e2e'

let instance
let browser
let page

/** Close first-boot overlays that intercept the pointer. */
async function dismissOverlays() {
  const cont = page.locator('button').filter({ hasText: /^(继续|Continue)$/u })
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if ((await cont.count()) > 0) { await cont.first().click().catch(() => undefined); break }
    await page.waitForTimeout(250)
  }
  await page.keyboard.press('Escape').catch(() => undefined)
  await page.waitForTimeout(300)
}

/** Open the applications area, choosing the seeded workspace on first use. */
async function openApplications() {
  if (await page.locator('[data-app-tabs]').first().isVisible().catch(() => false)) return
  await dismissOverlays()
  const entry = page.locator('button[aria-label="应用"], button[aria-label="Applications"]')
  if (await entry.count()) await entry.first().click()
  const picker = page.locator('button[aria-label="选择工作区"], button[aria-label="Choose workspace"]')
  if (await picker.count()) await picker.first().click().catch(() => undefined)
  const seeded = page.getByText('browser', { exact: true })
  if (await seeded.count()) await seeded.first().click().catch(() => undefined)
  await page.waitForSelector('[data-app-tabs]', { timeout: 60_000 })
}

/** Answer/postpone the app-area capability card. */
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

/** Allow the capability cards the app area shows when a model route exists. */
async function clearConsentDialogs() {
  for (let attempt = 0; attempt < 6 && await page.locator('[data-modal-backdrop]').count() > 0; attempt += 1) {
    const allow = page.getByRole('button', { name: /^允许( \d+ 项能力)?$/u })
    if (await allow.count()) await allow.first().click({ force: true }).catch(() => undefined)
    await page.waitForTimeout(800)
  }
}

/** Type one message into the open conversation and send it. */
async function say(text) {
  const editor = page.locator('[contenteditable="true"]').first()
  await editor.click()
  await page.keyboard.type(text, { delay: 1 })
  await page.keyboard.press('Enter')
}

/** Wait until the whole page text contains one fixed phrase. */
async function waitForPhrase(phrase, timeout) {
  await page.waitForFunction(
    (value) => document.body.innerText.includes(value),
    phrase,
    { timeout },
  )
}

describe('development session with a real model', { skip: KEY === '' ? 'set DSH_E2E_MODEL_KEY or DEEPSEEK_API_KEY' : false }, () => {
  before(async () => {
    process.env.DEEPSEEK_API_KEY = KEY
    instance = await startInstance()
    const executablePath = await resolveChrome()
    browser = await chromium.launch(executablePath === undefined ? {} : { executablePath })
    page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: BROWSER_LOCALE })
    await page.goto(instance.url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await page.waitForLoadState('networkidle', { timeout: 60_000 }).catch(() => undefined)
    await dismissOverlays()
    await openApplications()
    await clearConsentDialogs()
    await dismissAppOnboarding()
  })

  after(async () => {
    await browser?.close()
    await instance?.stop()
  })

  it('creates a development Session and lets the model write through the real approval card', async () => {
    await clearConsentDialogs()
    await page.locator('[data-app-tab="notes"]').first().click()
    await page.waitForTimeout(500)
    await clearConsentDialogs()
    await dismissAppOnboarding()
    await page.waitForSelector('[data-notes-page]', { timeout: 30_000 })
    await page.locator('[data-app-menu]').click()
    await page.waitForTimeout(300)
    await page.getByRole('menuitem', { name: /开发此应用|Develop this application/u }).click()
    await page.waitForSelector('[data-develop-dialog]', { timeout: 15_000 })
    await page.locator('[data-develop-submit]').click()
    await page.waitForSelector('[data-develop-created]', { timeout: 90_000 })
    await page.locator('[data-develop-open]').click()
    await page.waitForTimeout(1500)
    const done = page.getByRole('button', { name: /^(完成|Done)$/u })
    if (await done.count()) await done.first().click().catch(() => undefined)
    await page.waitForSelector('[contenteditable="true"]', { timeout: 30_000 })

    await say(`请调用 笔记 的 create 操作，创建正文为 "${MARKER}" 的笔记。如果平台要求确认就等待，不要绕过。`)
    const allow = page.getByRole('button', { name: /^(允许一次|Allow once)$/u })
    await allow.waitFor({ timeout: 120_000 })
    // Scope the assertion to the approval card itself: the dock tab already
    // says "开发会话", so a page-wide check would pass without the card.
    const card = await page.locator('[data-approval-key]').last().innerText()
    assert.ok(card.includes('开发会话') || card.includes('Development session'), 'the approval names the development Session')
    assert.ok(card.includes('数据目标') || card.includes('Data target'), 'the approval names the data target')
    await allow.click()
    // The notes page re-reads after the write; the created note is the proof
    // the call ran through the real approval instead of being refused.
    await page.waitForFunction(
      marker => [...document.querySelectorAll('[data-notes-note]')].some(node => node.textContent?.includes(marker)),
      MARKER,
      { timeout: 120_000 },
    )
  })

  it('refuses another application with the binding message', async () => {
    await say('调用 applications.call，appId=todo，operation=list，参数 {}，把返回的错误原样贴出来。')
    await waitForPhrase('this development session is bound to', 120_000)
  })

  it('answers the read-only binding question from the system prompt', async () => {
    await say('不要调用任何工具，只看系统提示回答：你绑定到哪个应用？宿主包和视图包通常在本工作区的哪个相对路径？写操作会写到哪里？各用一句话。')
    // The answer streams in token by token, and only the development-session
    // system prompt can produce the two paths (the question names none of
    // them) — so waiting for both is what "wait for the model's answer" means
    // here. A timeout prints what the page actually said instead of a bare
    // Playwright timeout, which is the difference between a diagnosable
    // failure and a mystery in the one lane that spends real model calls.
    try {
      await page.waitForFunction(
        facts => facts.every(fact => document.body.innerText.includes(fact)),
        ['apps/notes/host', '/application-harness'],
        { timeout: 120_000 },
      )
    } catch (error) {
      const tail = (await page.evaluate(() => document.body.innerText)).slice(-2000)
      assert.fail(`the answer never named both system-prompt paths; page tail:\n${tail}\n(cause: ${String(error.message ?? error)})`)
    }
    const text = await page.evaluate(() => document.body.innerText)
    assert.ok(text.includes('notes'), 'the answer names the bound application')
    assert.ok(text.includes('apps/notes/host'), 'the answer names the host package path')
    assert.ok(text.includes('/application-harness'), 'the answer names the write target')
  })
})
