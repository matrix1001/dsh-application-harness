import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { staleEmittedPackages } from '../build-dev-freshness.mjs'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-build-freshness-'))
  const pkg = join(root, 'packages', 'client', 'demo')
  await mkdir(join(pkg, 'src'), { recursive: true })
  await mkdir(join(pkg, 'lib', 'types'), { recursive: true })
  const source = join(pkg, 'src', 'index.ts')
  const emitted = join(pkg, 'lib', 'types', 'index.js')
  await writeFile(source, 'export {}\n')
  await writeFile(emitted, 'export {}\n')
  return { root, pkg, source, emitted }
}

test('accepts a fresh emit and names a stale one', async () => {
  const { root, pkg, source, emitted } = await fixture()
  try {
    const now = Date.now() / 1000
    await utimes(source, now - 10, now - 10)
    await utimes(emitted, now, now)
    assert.deepEqual(await staleEmittedPackages(root), [])
    await utimes(source, now + 10, now + 10)
    const stale = await staleEmittedPackages(root)
    assert.equal(stale.length, 1)
    assert.equal(stale[0]?.packageRoot, pkg)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('covers an application face and ignores a package without an emit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-build-freshness-app-'))
  try {
    const view = join(root, 'apps', 'demo', 'view')
    await mkdir(join(view, 'src'), { recursive: true })
    await mkdir(join(view, 'lib', 'types'), { recursive: true })
    await writeFile(join(view, 'src', 'View.tsx'), 'export {}\n')
    await writeFile(join(view, 'lib', 'types', 'View.js'), 'export {}\n')
    const source = join(view, 'src', 'View.tsx')
    const emitted = join(view, 'lib', 'types', 'View.js')
    const now = Date.now() / 1000
    await utimes(source, now + 10, now + 10)
    await utimes(emitted, now, now)
    assert.deepEqual((await staleEmittedPackages(root)).map(entry => entry.packageRoot), [view])
    const bare = join(root, 'packages', 'client', 'bare')
    await mkdir(join(bare, 'src'), { recursive: true })
    await writeFile(join(bare, 'src', 'index.ts'), 'export {}\n')
    assert.deepEqual((await staleEmittedPackages(root)).map(entry => entry.packageRoot), [view])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
