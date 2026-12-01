/**
 * Freshness guard for the development build's `--skip-typecheck` path.
 *
 * The client/host bundles are built from `lib/types` (emitted JavaScript), not
 * directly from `src`. Skipping typecheck is only safe when that emit is newer
 * than the sources; otherwise a browser can load stale JavaScript while the
 * CSS is new. This module names the stale packages so the build can fail with
 * an actionable message.
 * @module scripts/build-dev-freshness
 */

import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'

const SOURCE = /\.(?:ts|tsx|mts|cts)$/u
const EMIT = /\.(?:js|mjs|cjs|d\.ts)$/u

/** Newest mtime under one directory, or 0 when it has no matching file. */
async function newest(directory, pattern) {
  let latest = 0
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      latest = Math.max(latest, await newest(path, pattern))
      continue
    }
    if (!pattern.test(entry.name)) continue
    const info = await stat(path)
    latest = Math.max(latest, info.mtimeMs)
  }
  return latest
}

/** Every package root that has both `src` and `lib/types` in this repository. */
async function packageRoots(root) {
  const roots = []
  const apps = join(root, 'apps')
  if (existsSync(apps)) {
    for (const app of await readdir(apps, { withFileTypes: true })) {
      if (!app.isDirectory()) continue
      for (const face of ['host', 'view']) {
        const candidate = join(apps, app.name, face)
        if (existsSync(join(candidate, 'src')) && existsSync(join(candidate, 'lib', 'types'))) roots.push(candidate)
      }
    }
  }
  const packages = join(root, 'packages')
  if (existsSync(packages)) {
    for (const group of await readdir(packages, { withFileTypes: true })) {
      if (!group.isDirectory()) continue
      const groupDir = join(packages, group.name)
      for (const pkg of await readdir(groupDir, { withFileTypes: true })) {
        if (!pkg.isDirectory()) continue
        const candidate = join(groupDir, pkg.name)
        if (existsSync(join(candidate, 'src')) && existsSync(join(candidate, 'lib', 'types'))) roots.push(candidate)
      }
    }
  }
  return roots
}

/**
 * Name every package whose source is newer than its emitted types.
 * @param {string} root - the repository root.
 * @returns {Promise<Array<{ packageRoot: string, source: number, emitted: number }>>} stale packages.
 */
export async function staleEmittedPackages(root) {
  const stale = []
  for (const packageRoot of await packageRoots(root)) {
    const source = await newest(join(packageRoot, 'src'), SOURCE)
    const emitted = await newest(join(packageRoot, 'lib', 'types'), EMIT)
    if (source > emitted) stale.push({ packageRoot, source, emitted })
  }
  return stale
}
