/**
 * The in-page confirmation dialog: a call made from THIS page (page -> app ->
 * peer) that needs the human's consent. The platform owns the dialog, not the
 * application; answering here or in the management queue settles the same
 * question, and closing the page cancels it host-side.
 * @module @matrix1001/dsh-application-harness-client-applications/client/PageConfirmation
 */
import { useState, type ReactNode } from 'react'
import { Button, Modal } from '@matrix1001/dsh-application-harness-client-chrome'
import type { ConfirmationDecision, PendingConfirmation } from '@matrix1001/dsh-application-harness-host-bridge/client'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './ApplicationsArea.module.css'

/** The props of the page-bound confirmation dialog. */
export interface PageConfirmationProps {
  readonly request: PendingConfirmation
  readonly answer: (id: string, decision: ConfirmationDecision) => Promise<boolean>
  readonly cancel: (id: string) => Promise<boolean>
  readonly sentence: (request: PendingConfirmation) => string
  readonly t: TranslateNS<'applications'>
}

/**
 * Render one page-bound confirmation as a modal over the page.
 * @param props - the request and the shell's answer actions.
 * @returns the dialog element.
 */
export function PageConfirmation({ request, answer, cancel, sentence, t }: PageConfirmationProps): ReactNode {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()

  const decide = async (decision: ConfirmationDecision): Promise<void> => {
    setBusy(true)
    setError(undefined)
    const ok = await answer(request.id, decision)
    if (!ok) setError(t('confirm.failed'))
    setBusy(false)
  }
  const withdraw = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    const ok = await cancel(request.id)
    if (!ok) setError(t('confirm.failed'))
    setBusy(false)
  }

  return (
    <Modal
      open
      headless
      onClose={() => { if (!busy) void withdraw() }}
      title={t('confirm.pageTitle')}
      className={css.dialog as string}
    >
      <div className={css.pageConfirm} data-app-confirmation data-confirmation={request.id}>
        <h2 className={css.pageConfirmTitle}>{t('confirm.pageTitle')}</h2>
        <p className={css.pageConfirmBody} data-app-confirm-sentence>{sentence(request)}</p>
        {request.preview !== undefined && (
          <details className={css.pageConfirmDetail} data-app-confirm-detail>
            <summary>{t('confirm.technical')}</summary>
            <pre>{request.preview.args}</pre>
          </details>
        )}
        {error !== undefined && <p className={css.pageConfirmError} role="alert" data-app-confirm-error>{error}</p>}
        <div className={css.pageConfirmActions}>
          <Button type="button" size="sm" variant="primary" disabled={busy} data-app-confirm-allow onClick={() => { void decide('allowed-once') }}>
            {t('confirm.allowOnce')}
          </Button>
          <Button type="button" size="sm" disabled={busy} data-app-confirm-deny onClick={() => { void decide('denied') }}>
            {t('confirm.deny')}
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={busy} data-app-confirm-cancel onClick={() => { void withdraw() }}>
            {t('confirm.withdraw')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
