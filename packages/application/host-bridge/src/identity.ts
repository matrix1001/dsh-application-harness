/**
 * Session identity derived from the working directory. A conversation is an
 * application-area conversation while it works inside the configured area
 * directory, and a development conversation for one application while it works
 * inside that application's source root. Nothing is stored: classification is a
 * pure function of the live directory plus a validated source tree, so a
 * Worktree move suspends the capability and returning restores it.
 * @module @matrix1001/dsh-application-harness-host-bridge/identity
 */

import { readFileSync, realpathSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'

/** One classification result. */
export type SessionIdentity =
  | { readonly kind: 'ordinary' }
  | { readonly kind: 'conversation' }
  | { readonly kind: 'development'; readonly appId: string }

/** The facts classification needs, injected so the module stays testable. */
export interface IdentityInputs {
  /** The source checkout root, when this host runs from one. */
  readonly sourceRoot: () => string | undefined
  /** The configured application-area conversation directory (absolute). */
  readonly conversationRoot: () => string
  /** Whether an application id is registered right now. */
  readonly registered: (appId: string) => boolean
}

/** One cached app-root validation. */
export interface AppRootCacheEntry {
  /** The package.json mtime the answer came from. */
  readonly mtimeMs: number
  /** Whether the directory is a valid host package for the id. */
  readonly valid: boolean
}

const APP_ID = /^[a-z][a-z0-9-]*$/u

/** Whether `path` is `root` or lies below it. */
function within(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}${sep}`)
}

/** Resolve a directory, or undefined when it does not exist. */
function realDirectory(path: string): string | undefined {
  try {
    return statSync(path).isDirectory() ? realpathSync(path) : undefined
  } catch {
    return undefined
  }
}

/** Whether one app root holds a host package declaring this application id. */
function validAppRoot(appRoot: string, appId: string): boolean {
  const manifestPath = join(appRoot, 'host', 'package.json')
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { dsh?: { appRow?: { id?: unknown } } }
    return manifest?.dsh?.appRow?.id === appId
  } catch {
    return false
  }
}

/**
 * Classify one working directory.
 * @param cwd - an absolute working directory; may be stale.
 * @param inputs - the source root, area directory and registration lookup.
 * @param cache - per-app-root validation cache (mutated).
 * @returns the identity, always `ordinary` when anything cannot be proven.
 */
export function classifyDirectory(
  cwd: string,
  inputs: IdentityInputs,
  cache: Map<string, AppRootCacheEntry>,
): SessionIdentity {
  const resolved = realDirectory(cwd)
  if (resolved === undefined) return { kind: 'ordinary' }
  const area = realDirectory(inputs.conversationRoot())
  if (area !== undefined && within(resolved, area)) return { kind: 'conversation' }
  const root = inputs.sourceRoot()
  if (root === undefined) return { kind: 'ordinary' }
  const source = realDirectory(root)
  if (source === undefined || !within(resolved, source)) return { kind: 'ordinary' }
  const relative = resolved.slice(source.length).replace(/^[/\\]/u, '')
  const parts = relative.split(sep)
  if (parts[0] !== 'apps' || parts.length < 2 || !APP_ID.test(parts[1]!)) return { kind: 'ordinary' }
  const appId = parts[1]!
  if (!inputs.registered(appId)) return { kind: 'ordinary' }
  const canonical = realDirectory(join(source, 'apps', appId))
  /* v8 ignore next -- resolved already lies under <source>/apps/<id>; this is a race fence */
  if (canonical === undefined || !within(resolved, canonical)) return { kind: 'ordinary' }
  let mtimeMs: number
  try {
    mtimeMs = statSync(join(canonical, 'host', 'package.json')).mtimeMs
  } catch {
    /* v8 ignore next -- existsSync above already proved the file; this is a race fence */
    return { kind: 'ordinary' }
  }
  const cached = cache.get(canonical)
  if (cached !== undefined && cached.mtimeMs === mtimeMs) {
    return cached.valid ? { kind: 'development', appId } : { kind: 'ordinary' }
  }
  const valid = validAppRoot(canonical, appId)
  cache.set(canonical, { mtimeMs, valid })
  return valid ? { kind: 'development', appId } : { kind: 'ordinary' }
}
