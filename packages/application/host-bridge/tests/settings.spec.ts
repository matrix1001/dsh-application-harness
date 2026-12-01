// The application-area settings: defaults, persistence and the fail-closed
// read. The file is the only authority; the browser never edits it directly.
import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, posix, win32 } from 'node:path'
import { sourceCheckoutRoot } from '../src/index.ts'
import { settingsOfDocument, withinDirectory } from '../src/settings.ts'
import { host } from './harness.ts'

describe('path rules', () => {
  const winRoot = 'C:\\work\\harness'
  const posixRoot = '/work/harness'

  it('accepts an absolute conversation workspace in each path dialect', () => {
    expect(settingsOfDocument({ schemaVersion: 1, conversationWorkspace: winRoot, screenshot: 'allow' }, win32.isAbsolute))
      .toMatchObject({ conversationWorkspace: winRoot })
    expect(settingsOfDocument({ schemaVersion: 1, conversationWorkspace: posixRoot, screenshot: 'allow' }, posix.isAbsolute))
      .toMatchObject({ conversationWorkspace: posixRoot })
  })

  it('rejects a relative conversation workspace in each path dialect', () => {
    expect(() => settingsOfDocument({ schemaVersion: 1, conversationWorkspace: 'work\\harness', screenshot: 'allow' }, win32.isAbsolute))
      .toThrow(/conversationWorkspace/u)
    expect(() => settingsOfDocument({ schemaVersion: 1, conversationWorkspace: 'work/harness', screenshot: 'allow' }, posix.isAbsolute))
      .toThrow(/conversationWorkspace/u)
    expect(() => settingsOfDocument({ schemaVersion: 1, conversationWorkspace: 7 as unknown as string, screenshot: 'allow' }, win32.isAbsolute))
      .toThrow(/conversationWorkspace/u)
  })

  it('treats a root as containing a path only across a separator boundary', () => {
    expect(withinDirectory(`${winRoot}\\apps`, winRoot, win32.sep)).toBe(true)
    expect(withinDirectory(winRoot, winRoot, win32.sep)).toBe(true)
    expect(withinDirectory(`${winRoot}s`, winRoot, win32.sep)).toBe(false)
    expect(withinDirectory(`${winRoot}-backup\\apps`, winRoot, win32.sep)).toBe(false)
    expect(withinDirectory(`${posixRoot}/apps`, posixRoot, posix.sep)).toBe(true)
    expect(withinDirectory(posixRoot, posixRoot, posix.sep)).toBe(true)
    expect(withinDirectory(`${posixRoot}s`, posixRoot, posix.sep)).toBe(false)
    // The default separator is the host's, so this stays true on either OS.
    expect(withinDirectory(join(process.cwd(), 'inside'), process.cwd())).toBe(true)
  })
})

describe('application-area settings', () => {
  it('answers the defaults and persists each change across a remount', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'application-harness-area-settings-'))
    const settingsPath = join(dir, 'settings.json')
    const workspace = join(dir, 'conversation')
    try {
      const first = await host([], {}, { settingsPath })
      expect(await first.bridge.applicationSettings()).toMatchObject({ screenshot: 'allow' })
      await first.bridge.setScreenshotAllowed(false)
      expect(await first.bridge.applicationSettings()).toMatchObject({ screenshot: 'forbid' })
      await first.bridge.setScreenshotAllowed(true)
      expect(await first.bridge.applicationSettings()).toMatchObject({ screenshot: 'allow' })
      await first.bridge.setScreenshotAllowed(false)
      const saved = await first.bridge.setConversationWorkspace(workspace)
      expect(saved.conversationWorkspace).toBe(workspace)
      expect(statSync(workspace).isDirectory()).toBe(true)
      expect(await first.bridge.ensureConversationWorkspace()).toBe(workspace)
      await first.dispose()
      const second = await host([], {}, { settingsPath })
      expect(await second.bridge.applicationSettings()).toMatchObject({ screenshot: 'forbid', conversationWorkspace: workspace })
      await second.dispose()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('follows the launcher profile in the derived directory', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'application-harness-area-profile-'))
    try {
      const { bridge, ctx } = await host([], {}, { settingsPath: join(dir, 'settings.json') })
      ctx.provide('profileContext', { name: 'area-profile' } as never)
      const settings = await bridge.applicationSettings()
      expect(settings.conversationWorkspace).toContain('area-profile')
      const previous = process.env.DSH_PROFILE
      delete process.env.DSH_PROFILE
      const fallbackDefault = await host([], {}, { settingsPath: join(dir, 'default.json') })
      expect((await fallbackDefault.bridge.applicationSettings()).conversationWorkspace).toContain('application-harness')
      await fallbackDefault.dispose()
      process.env.DSH_PROFILE = ''
      const blank = await host([], {}, { settingsPath: join(dir, 'blank.json') })
      expect((await blank.bridge.applicationSettings()).conversationWorkspace).toContain('application-harness')
      await blank.dispose()
      process.env.DSH_PROFILE = 'env-profile'
      try {
        const fallback = await host([], {}, { settingsPath: join(dir, 'env.json') })
        expect((await fallback.bridge.applicationSettings()).conversationWorkspace).toContain('env-profile')
        await fallback.dispose()
      } finally {
        if (previous === undefined) delete process.env.DSH_PROFILE
        else process.env.DSH_PROFILE = previous
      }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('creates a missing directory and restores the derived default', async () => {
    const { bridge } = await host()
    const parent = mkdtempSync(join(tmpdir(), 'application-harness-area-create-'))
    const target = join(parent, 'nested', 'conversation')
    try {
      await expect(bridge.setConversationWorkspace(target)).resolves.toMatchObject({ conversationWorkspace: target })
      expect(existsSync(target)).toBe(true)
      await expect(bridge.setConversationWorkspace(parent)).resolves.toMatchObject({ conversationWorkspace: parent })
      const reset = await bridge.setConversationWorkspace(null)
      expect(reset.conversationWorkspace).not.toBe(target)
      expect(reset.conversationWorkspace.endsWith('application-harness')).toBe(true)
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it('refuses a relative, empty or source-checkout path', async () => {
    const { bridge } = await host()
    await expect(bridge.setConversationWorkspace('relative/path')).rejects.toThrow(/absolute/u)
    await expect(bridge.setConversationWorkspace('   ')).rejects.toThrow(/empty/u)
    const root = sourceCheckoutRoot(import.meta.url)
    if (root !== undefined) {
      await expect(bridge.setConversationWorkspace(join(root, 'tmp', 'conversation'))).rejects.toThrow(/source checkout/u)
      await expect(bridge.setConversationWorkspace(root)).rejects.toThrow(/source checkout/u)
    }
  })

  it('fail-closes screenshots when the settings file cannot be read', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'application-harness-area-corrupt-'))
    const path = join(dir, 'settings.json')
    try {
      writeFileSync(path, '{ not json')
      const { bridge } = await host([], {}, { settingsPath: path })
      const settings = await bridge.applicationSettings()
      expect(settings.screenshot).toBe('forbid')
      expect(settings.problem).toMatch(/could not be read/u)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('accepts a settings document that omits the screenshot policy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'application-harness-area-defaults-'))
    const path = join(dir, 'settings.json')
    try {
      writeFileSync(path, JSON.stringify({ schemaVersion: 1 }))
      const { bridge } = await host([], {}, { settingsPath: path })
      expect(await bridge.applicationSettings()).toMatchObject({ screenshot: 'allow' })
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('rejects a relative conversation directory stored on disk', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'application-harness-area-relative-'))
    const path = join(dir, 'settings.json')
    try {
      writeFileSync(path, JSON.stringify({ schemaVersion: 1, conversationWorkspace: 'relative/path' }))
      const { bridge } = await host([], {}, { settingsPath: path })
      const settings = await bridge.applicationSettings()
      expect(settings.screenshot).toBe('forbid')
      expect(settings.problem).toMatch(/could not be read/u)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('creates the missing default directory and reuses a configured one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'application-harness-area-ensure-'))
    const settingsPath = join(dir, 'settings.json')
    const previousHome = process.env.HOME
    process.env.HOME = dir
    try {
      const { bridge } = await host([], {}, { settingsPath })
      const ensured = await bridge.ensureConversationWorkspace()
      expect(existsSync(ensured)).toBe(true)
    } finally {
      if (previousHome === undefined) delete process.env.HOME
      else process.env.HOME = previousHome
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a configured path that is a file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'application-harness-area-file-'))
    const path = join(dir, 'settings.json')
    const file = join(dir, 'not-a-directory')
    writeFileSync(file, 'x')
    writeFileSync(path, JSON.stringify({ schemaVersion: 1, conversationWorkspace: file }))
    try {
      const { bridge } = await host([], {}, { settingsPath: path })
      await expect(bridge.ensureConversationWorkspace()).rejects.toThrow(/directory/u)
      await expect(bridge.setConversationWorkspace(file)).rejects.toThrow(/directory/u)
      const link = join(dir, 'link')
      symlinkSync(dir, link)
      await expect(bridge.setConversationWorkspace(link)).rejects.toThrow(/directory/u)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('rejects a stored value that is not a supported policy', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'application-harness-area-invalid-'))
    const path = join(dir, 'settings.json')
    try {
      writeFileSync(path, JSON.stringify({ schemaVersion: 1, screenshot: 'sometimes' }))
      const { bridge } = await host([], {}, { settingsPath: path })
      const settings = await bridge.applicationSettings()
      expect(settings.screenshot).toBe('forbid')
      expect(settings.problem).toMatch(/could not be read/u)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
