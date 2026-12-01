import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ApplicationRuntime } from '@matrix1001/dsh-application-harness-runtime'
import { AppStore } from '@matrix1001/dsh-application-harness-store'
import * as HomePlugin from '../src/index.ts'

const grant = {
  caller: { kind: 'app' as const, appId: 'home' },
  capabilities: ['capability:storage'],
  grantedAt: '2026-01-01T00:00:00.000Z',
}

async function ready(runtime: ApplicationRuntime): Promise<void> {
  for (let index = 0; index < 50; index += 1) {
    if (runtime.list().find(entry => entry.declaration.id === 'home')?.status() === 'available') return
    await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
  }
  throw new Error('home did not become available')
}

describe('home plugin entry', () => {
  it('mounts the row with the platform model port and serves the overview', async () => {
    const ctx = new Context()
    const runtime = new ApplicationRuntime()
    const store = new AppStore(ctx)
    ctx.reflect.provide('applications', runtime)
    await runtime.grant(grant)
    await HomePlugin.apply(ctx)
    await ready(runtime)
    const outcome = await runtime.call({ kind: 'human' }, 'home', 'overview', {})
    expect(outcome.status).toBe('success')
    const cleared = await runtime.call({ kind: 'human' }, 'home', 'clearChanges', {})
    expect(cleared.status).toBe('success')
    store.close()
    await ctx.fiber.dispose()
  })

  it('fails to mount without the application store service', async () => {
    const ctx = new Context()
    const runtime = new ApplicationRuntime()
    ctx.reflect.provide('applications', runtime)
    await expect(HomePlugin.apply(ctx)).rejects.toThrow(/application store/i)
    await ctx.fiber.dispose()
  })
})
