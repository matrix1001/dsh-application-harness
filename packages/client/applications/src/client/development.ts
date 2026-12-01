/**
 * Create one application development Session in the application's source root.
 * The caller derives the path from the host; it is not a human choice. The
 * working directory is the identity, so no registration follows.
 * @module @matrix1001/dsh-application-harness-client-applications/client/development
 */
import type { AppConversationSessions, AppConversationWorkspaces } from './app-conversation.ts'

/** What creating a development session needs. */
export interface DevelopmentOptions {
  readonly sessions: AppConversationSessions
  readonly workspaces: AppConversationWorkspaces | undefined
}

/**
 * Create a Workspace over the application's source root and a Session in it.
 * Identity follows the working directory, so nothing is registered.
 * @param options - Session/Workspace faces.
 * @param _appId - the application under development (the caller owns the focus).
 * @param path - the application source root, derived from the host.
 * @returns the created Session id.
 */
export async function createDevelopmentSession(
  { sessions, workspaces }: DevelopmentOptions,
  _appId: string,
  path: string,
): Promise<string> {
  const trimmed = path.trim()
  if (trimmed === '') throw new Error('development workspace path is empty')
  if (workspaces === undefined) throw new Error('workspace controller is unavailable')
  const workspace = await workspaces.create({ path: trimmed })
  return await sessions.create({ workspaceId: workspace.workspaceId, cwd: workspace.path, agentPreset: 'standard' })
}
