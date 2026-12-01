/**
 * Durable application-area settings: the conversation Workspace directory and
 * the page-screenshot switch. One file, written whole through the shared
 * atomic versioned-JSON helper.
 *
 * A missing file means the defaults (the conversation directory is derived,
 * the screenshot switch allows). A file that exists but cannot be read or
 * parsed is reported; the caller then uses the default directory and disables
 * the screenshot capability (fail closed).
 * @module @matrix1001/dsh-application-harness-host-bridge/settings
 */

import { isAbsolute, sep } from 'node:path'
import { readVersionedJson, writeVersionedJson } from './platform-files.ts'

/** The schema version of the stored settings. */
export const SETTINGS_VERSION = 1

/** The persisted application-area settings. */
export interface AppSettings {
  /** Absolute conversation Workspace directory; absent means the derived default. */
  readonly conversationWorkspace?: string
  /** Whether application and development conversations may capture the visible page. */
  readonly screenshot: 'allow' | 'forbid'
}

/** The defaults a missing file means. */
export const SETTINGS_DEFAULTS: AppSettings = { screenshot: 'allow' }

/** File-backed settings table. */
export class SettingsFileStore {
  /**
   * @param path - the JSON file holding the settings.
   */
  constructor(private readonly path: string) {}

  /** Read the stored settings; a missing file answers the defaults, any other failure rejects. */
  async load(): Promise<AppSettings> {
    const settings = await readVersionedJson(this.path, SETTINGS_VERSION, 'application settings', settingsOfDocument)
    return settings ?? SETTINGS_DEFAULTS
  }

  /** Replace the settings atomically; a failed save rejects. */
  async save(settings: AppSettings): Promise<void> {
    await writeVersionedJson(this.path, SETTINGS_VERSION, {
      ...(settings.conversationWorkspace === undefined ? {} : { conversationWorkspace: settings.conversationWorkspace }),
      screenshot: settings.screenshot,
    })
  }
}

/**
 * Validate one stored settings document.
 * @param document - the parsed document.
 * @param absolute - the absolute-path predicate; injectable so the rule can be
 * asserted for both path dialects without faking a platform.
 * @returns the validated settings.
 */
export function settingsOfDocument(document: Record<string, unknown>, absolute: (path: string) => boolean = isAbsolute): AppSettings {
  const conversationWorkspace = document.conversationWorkspace
  if (conversationWorkspace !== undefined && (typeof conversationWorkspace !== 'string' || conversationWorkspace === '' || !absolute(conversationWorkspace))) {
    throw new Error('the application settings carry an invalid conversationWorkspace')
  }
  const screenshot = document.screenshot ?? 'allow'
  if (screenshot !== 'allow' && screenshot !== 'forbid') {
    throw new Error('the application settings carry an invalid screenshot policy')
  }
  return {
    ...(conversationWorkspace === undefined ? {} : { conversationWorkspace }),
    screenshot,
  }
}

/**
 * Whether `path` is `root` or lies below it on the host path dialect. The
 * separator is a seam so the rule itself can be asserted for both path
 * dialects without faking a platform; callers use the host's default.
 * @param path - the resolved candidate.
 * @param root - the resolved root.
 * @param separator - the path separator (the host's by default).
 * @returns whether the candidate is the root itself or inside it.
 */
export function withinDirectory(path: string, root: string, separator: string = sep): boolean {
  return path === root || path.startsWith(`${root}${separator}`)
}
