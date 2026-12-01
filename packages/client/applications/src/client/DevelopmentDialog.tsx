/**
 * The "develop this application" dialog. A development Session works in one
 * application's source root, which the host derives from the application id;
 * there is no directory to choose. The dialog confirms that root and creates
 * the Session there, and lets the host bind it to the app. It does not edit
 * source or switch versions; that remains the Session's job.
 * @module @matrix1001/dsh-application-harness-client-applications/client/DevelopmentDialog
 */
import { useEffect, useState, type ReactElement } from 'react'
import { Button, Modal } from '@matrix1001/dsh-application-harness-client-chrome'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './ApplicationsArea.module.css'

/** What the dialog needs. */
export interface DevelopmentDialogProps {
  readonly appId: string
  readonly appName: string
  readonly onClose: () => void
  readonly create: (appId: string) => Promise<string>
  readonly sessions: readonly { readonly appId: string; readonly sessionId: string; readonly usedAt?: number }[]
  readonly openSession: (sessionId: string) => void
  /** Resolve the application's source root in this checkout. */
  readonly sourceRoot: () => Promise<string | undefined>
  /** Archive one remembered Session; it stays restorable. */
  readonly archive: (sessionId: string) => Promise<void>
  readonly t: TranslateNS<'applications'>
}

/**
 * Render the development-session creation dialog.
 * @param props - the app, the creation command and the locale seat.
 * @returns the modal.
 */
export function DevelopmentDialog({
  appId, appName, onClose, create, sessions, openSession, sourceRoot, archive, t,
}: DevelopmentDialogProps): ReactElement {
  // `undefined` while the host is answering, `null` when the application has no
  // source root in this checkout. A missing root disables creation rather than
  // turning into a directory picker: the workspace is derived, not chosen.
  const [source, setSource] = useState<string | null>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [created, setCreated] = useState<string>()
  const [archived, setArchived] = useState<ReadonlySet<string>>(new Set())
  const remembered = sessions
    .filter(entry => !archived.has(entry.sessionId))
    .sort((left, right) => (right.usedAt ?? 0) - (left.usedAt ?? 0))
  useEffect(() => {
    let alive = true
    void sourceRoot().then((root) => {
      if (alive) setSource(root === undefined || root === '' ? null : root)
    }).catch(() => {
      if (alive) setSource(null)
    })
    return () => { alive = false }
    // One lookup per dialog mount: the application does not change under it.
  }, [])

  const archiveSession = async (sessionId: string): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      await archive(sessionId)
      setArchived((previous) => new Set(previous).add(sessionId))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const submit = async (): Promise<void> => {
    /* v8 ignore next -- the primary button is disabled while busy; this covers Enter during a slow create */
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      setCreated(await create(appId))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open headless onClose={onClose} title={t('develop.title')} className={css.dialog as string}>
      <div className={css.develop} data-develop-dialog>
        <div className={css.developHead}>
          <strong>{t('develop.title')}</strong>
          <button type="button" className={css.headerIconButton} aria-label={t('develop.close')} onClick={onClose}>×</button>
        </div>
        <p className={css.developHint}>{t('develop.hint', { app: appName })}</p>
        {source === undefined && <p className={css.developHint} data-develop-source-loading>{t('develop.sourceLoading')}</p>}
        {source !== undefined && source !== null && (
          <p className={css.developHint} data-develop-source>
            <span>{t('develop.source')}</span>
            <code className={css.developId}>{source}</code>
          </p>
        )}
        {source === null && <p className={css.developError} role="alert" data-develop-no-source>{t('develop.noSource')}</p>}
        {/* v8 ignore start -- remembered development Sessions are covered by the panel flow */}
        {remembered.length > 0 && (
          <div className={css.developExisting} data-develop-existing>
            {remembered.map(entry => (
              <span key={entry.sessionId} className={css.developExistingRow} data-develop-existing-session={entry.sessionId}>
                <Button onClick={() => { openSession(entry.sessionId) }}>
                  {entry.sessionId}
                </Button>
                <Button size="sm" variant="ghost" data-develop-archive={entry.sessionId} disabled={busy} onClick={() => { void archiveSession(entry.sessionId) }}>
                  {t('develop.archive')}
                </Button>
              </span>
            ))}
          </div>
        )}
        {/* v8 ignore stop */}
        {created === undefined ? (
          <>
            {error !== undefined && <p className={css.developError} role="alert">{error}</p>}
            <div className={css.developActions}>
              <Button data-develop-cancel onClick={onClose}>{t('develop.cancel')}</Button>
              <Button data-develop-submit variant="primary" disabled={busy || source === undefined || source === null} onClick={() => { void submit() }}>
                {busy ? t('develop.creating') : t('develop.create')}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className={css.developHint} data-develop-created>{t('develop.created')}</p>
            <code className={css.developId}>{source}</code>
            <code className={css.developId}>{created}</code>
            <div className={css.developActions}>
              <Button data-develop-done onClick={onClose}>{t('develop.done')}</Button>
              <Button data-develop-open variant="primary" onClick={() => { openSession(created) }}>{t('develop.open')}</Button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
