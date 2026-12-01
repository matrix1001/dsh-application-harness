#!/usr/bin/env node
/**
 * Build one application for the daily HMR loop.
 *
 * The full workspace build rewrites every package's `lib`, which makes HMR's
 * mtime comparison mark every application stale. This script emits only the
 * named application: the host's TypeScript project (types and JS), the host
 * bundle tsdown produces from those types, and — when the package ships one —
 * the view's client bundle. Build it while `pnpm start` runs and the HMR watch
 * reloads just that application's row; view changes still need a page refresh.
 *
 * Usage:
 *   node scripts/build-app.mjs notes
 * @module scripts/build-app
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

/**
 * The commands one application build runs, in order.
 * @param {string} root - repository root.
 * @param {string} app - application id.
 * @returns {{ hostPackage: string, viewPackage: string | undefined, commands: string[][] }} the package names and argv lists.
 * @throws when the app id is invalid or the host package is missing.
 */
export function buildPlan(root, app) {
  if (!/^[a-z][a-z0-9-]*$/u.test(app)) throw new Error(`build-app: "${app}" is not a stable application id`)
  const hostDir = join(root, 'apps', app, 'host')
  const hostManifestPath = join(hostDir, 'package.json')
  if (!existsSync(hostManifestPath)) throw new Error(`build-app: ${app} has no host package at ${hostDir}`)
  const hostPackage = JSON.parse(readFileSync(hostManifestPath, 'utf8')).name
  const viewDir = join(root, 'apps', app, 'view')
  const viewManifestPath = join(viewDir, 'package.json')
  const viewPackage = existsSync(viewManifestPath) ? JSON.parse(readFileSync(viewManifestPath, 'utf8')).name : undefined
  const commands = [
    ['exec', 'tsc', '-b', join('apps', app, 'host')],
    ['exec', 'tsdown', '-F', hostPackage],
  ]
  if (viewPackage !== undefined) commands.push(['--filter', viewPackage, 'bundle'])
  return { hostPackage, viewPackage, commands }
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit' })
  if (result.error !== undefined) throw result.error
  return result.status ?? 1
}

function main() {
  // `pnpm run build:app -- notes` forwards the separator itself on pnpm 11.
  const args = process.argv.slice(2).filter(arg => arg !== '--')
  const app = args[0]
  if (app === undefined || app === '--help' || app === '-h') {
    console.log('usage: node scripts/build-app.mjs <app-id>')
    return app === undefined ? process.exitCode = 2 : undefined
  }
  const plan = buildPlan(ROOT, app)
  const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
  for (const args of plan.commands) {
    console.log(`build-app: pnpm ${args.join(' ')}`)
    const status = run(pnpm, args)
    if (status !== 0) {
      console.error(`build-app: ${app} build failed (exit ${String(status)})`)
      process.exitCode = status
      return
    }
  }
  console.log(`build-app: ${app} built${plan.viewPackage === undefined ? '' : ' (host + view)'}`)
  console.log('build-app: HMR reloads the application row; refresh the page to load a new view bundle.')
  console.log('build-app: framework, bundle wiring and platform changes still need a host restart.')
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
