// Development creation: the Workspace and Session are all that is created.
// Identity follows the working directory, so no host registration follows.
import { describe, expect, it, vi } from 'vitest'
import { createDevelopmentSession } from '../src/client/development.ts'

function faces(overrides: Partial<Parameters<typeof createDevelopmentSession>[0]> = {}): Parameters<typeof createDevelopmentSession>[0] {
  return {
    sessions: { create: vi.fn(async () => 's-dev'), retain: vi.fn() },
    workspaces: { create: vi.fn(async ({ path }) => ({ workspaceId: 'w-dev', path })), archiveSession: vi.fn(async () => {}) },
    ...overrides,
  } as never
}

describe('createDevelopmentSession', () => {
  it('creates a Workspace over the source root and a Session in it', async () => {
    const options = faces()
    await expect(createDevelopmentSession(options, 'notes', ' /src ')).resolves.toBe('s-dev')
    expect(options.workspaces!.create).toHaveBeenCalledWith({ path: '/src' })
    expect(options.sessions.create).toHaveBeenCalledWith({ workspaceId: 'w-dev', cwd: '/src', agentPreset: 'standard' })
  })

  it('rejects missing input and an unavailable workspace controller', async () => {
    await expect(createDevelopmentSession(faces(), 'notes', ' ')).rejects.toThrow(/path is empty/u)
    await expect(createDevelopmentSession(faces({ workspaces: undefined }), 'notes', '/src')).rejects.toThrow(/workspace controller/u)
    const broken = faces({ workspaces: { create: vi.fn(async () => { throw new Error('no dir') }) } })
    await expect(createDevelopmentSession(broken, 'notes', '/src')).rejects.toThrow(/no dir/u)
  })
})
