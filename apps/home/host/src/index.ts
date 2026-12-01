/**
 * The home row's Cordis face: one row, one application, one gated SQLite
 * namespace and one platform model port. The repository is built here, the
 * gated store's capability door is attached in the application's start hook, and
 * the declaration is handed to the runtime (`mountApplication`), which ties the
 * application's life to this row.
 * @module @matrix1001/dsh-application-harness-home
 */

import type { Context } from '@deepseek-ai/cordis'
import type { GatedStore } from '@matrix1001/dsh-application-harness-store'
import { mountApplication } from '@matrix1001/dsh-application-harness-runtime'
import { createPlatformModelPort } from '@matrix1001/dsh-application-harness-host-bridge'
import { HomeApp, homeDeclaration } from './app.ts'
import { HOME_NAMESPACE } from './model.ts'
import { HomeRepository } from './repository.ts'

/** The plugin name (the row id in a composition). */
export const name = 'home'

/** The home needs the application runtime: without it there is no registry to join. */
export const inject = ['applications', 'applicationStore']

/**
 * Mount the application.
 * @param ctx - the Cordis context (with the runtime injected).
 */
export async function apply(ctx: Context): Promise<void> {
  await mountApplication<GatedStore>(ctx, (store) => {
    const gated = store(HOME_NAMESPACE)
    const app = new HomeApp({
      repository: new HomeRepository(gated),
      model: createPlatformModelPort(ctx, 'home'),
      attach: access => { gated.attach(access) },
    })
    return homeDeclaration(app)
  })
}

export { HomeApp, homeDeclaration, HOME_CALLS, HOME_EVENT_PUBLISHER, HOME_EVENT_TYPE } from './app.ts'
export type { BriefingArgs, ClearChangesResult, HomeAppOptions } from './app.ts'
export {
  BRIEFING_SYSTEM_PROMPT, BRIEFING_TTL_MS, briefingSignature, buildBriefingPrompt, cardFailure, cardFailureKindOf,
  CHANGE_WINDOW_MS, clampText, clearDocument, deriveChanges, deriveWeekly, emptyDocument, hashText,
  HOME_APP_ID, HOME_DESCRIPTION, HOME_NAME, HOME_NAMESPACE, HOME_SCHEMA_VERSION, HOME_VERSION,
  isHomeDocument, localDate, MAX_BRIEFING_ATTENTION, MAX_BRIEFING_FOCUS, MAX_BRIEFING_NOTE, MAX_BRIEFING_READING,
  MAX_BRIEFING_REASON, MAX_BRIEFING_TITLE, MAX_CARD_FAILURE_CODE, MAX_CARD_FAILURE_MESSAGE, MAX_CHANGES_PER_APP,
  MAX_CHANGE_TITLE, migrateDocument, parseBriefing, PREVIEW_LIMIT,
} from './model.ts'
export type {
  Briefing, BriefingAttention, BriefingContent, BriefingInput, BriefingLanguage, BriefingRefItem, CardFailure,
  CardFailureKind, ChangeAppId, ChangeInboxSource, ChangeItem, ChangeKind, ChangeNoteSource, ChangeSources,
  ChangeTodoSource, Changes, HomeDocument, InboxCard, InboxPreview, NotePreview, NotesCard, Overview, SeenAt,
  TodoCard, TodoPreview, WeeklyStats,
} from './model.ts'
export { DOCUMENT_SCOPE, HomeRepository } from './repository.ts'
export type { HomeStorePort } from './repository.ts'
