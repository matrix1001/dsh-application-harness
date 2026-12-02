/**
 * Getting past the shell's first-boot layers, shared by the browser lanes.
 *
 * Both the smoke lane and the accessibility scan need the same sequence — close
 * the preview note, open the applications area, pick the seeded workspace, and
 * answer the app area's first-run card — and a second copy would drift the
 * moment the shell changes. Every helper takes the page so a lane that owns
 * several pages can reuse them.
 * @module tests/browser/shell
 */

/**
 * Close first-boot overlays. A fresh isolated home shows the platform's preview
 * note and may open the workspace picker; both mount a modal mask that would
 * otherwise intercept every click.
 * @param {import('playwright').Page} page - the page under test.
 */
export async function dismissOverlays(page) {
  // The preview note mounts after the shell; wait for it rather than racing it.
  const cont = page.locator('button[aria-label="继续"], button[aria-label="Continue"], button').filter({ hasText: /^(继续|Continue)$/u })
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if ((await cont.count()) > 0) { await cont.first().click().catch(() => undefined); break }
    await page.waitForTimeout(250)
  }
  await page.keyboard.press('Escape').catch(() => undefined)
  await page.waitForTimeout(300)
}

/** Allow or postpone the app-area's first-run capability card before clicking a tab. */
export async function dismissAppOnboarding(page) {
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

/**
 * Close the account gate a keyless home shows once the preview note is
 * acknowledged.
 *
 * The gate is a client-side modal (`account.loginVisible`), not a credential
 * check: it carries a 关闭 button and Escape closes it, but until it is gone its
 * mask swallows every pointer event over the shell. When a credential is
 * configured the gate never mounts, so callers that cannot have just triggered
 * it pass a zero timeout and pay only one DOM check.
 * @param {import('playwright').Page} page - the page under test.
 * @param {number} waitMs - how long to wait for the gate to mount.
 */
export async function closeAccountGate(page, waitMs = 0) {
  const gate = page.locator('[role="presentation"]').filter({ hasText: /开始使用|Get started/u })
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline && await gate.count() === 0) await page.waitForTimeout(100)
  for (let attempt = 0; attempt < 4 && await gate.count() > 0; attempt += 1) {
    const close = gate.last().locator('button[aria-label="关闭"], button[aria-label="Close"]')
    if (await close.count() > 0) await close.first().click().catch(() => undefined)
    else await page.keyboard.press('Escape').catch(() => undefined)
    await page.waitForTimeout(300)
  }
}

/** Open the applications area once; later calls are a no-op while the rail is up. */
export async function openApplications(page) {
  if (await page.locator('[data-app-tabs]').first().isVisible().catch(() => false)) {
    await closeAccountGate(page)
    return
  }
  await dismissOverlays(page)
  // Acknowledging the preview note is what raises the gate, so wait for it here.
  await closeAccountGate(page, 3_000)
  const entry = page.locator('button[aria-label="应用"], button[aria-label="Applications"]')
  if (await entry.count()) await entry.first().click()
  // A fresh home may still ask which workspace to use; pick the seeded one.
  const picker = page.locator('button[aria-label="选择工作区"], button[aria-label="Choose workspace"]')
  if (await picker.count()) await picker.first().click().catch(() => undefined)
  const seeded = page.getByText('browser', { exact: true })
  if (await seeded.count()) await seeded.first().click().catch(() => undefined)
  await page.waitForSelector('[data-app-tabs]', { timeout: 60_000 })
  await dismissAppOnboarding(page)
}

/** Open the full management page from the header's app panel. */
export async function openManagement(page) {
  if (await page.locator('[data-manage-page]').count() === 0) {
    await page.locator('[data-app-all]').click()
    await page.waitForSelector('[data-app-apps-panel]', { timeout: 10_000 })
    await page.locator('[data-app-manage-list]').click()
  }
  await page.waitForSelector('[data-manage-page]', { timeout: 15_000 })
}
