/**
 * The application area's own settings: where its conversations live and
 * whether conversations may capture the visible page. Both are area-level
 * settings, not permissions of a single application.
 * @module @matrix1001/dsh-application-harness-client-applications/client/AreaSettings
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@matrix1001/dsh-application-harness-client-chrome'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './AreaSettings.module.css'

/** The settings value the host answers. */
export interface AreaSettingsValue {
  readonly conversationWorkspace: string
  readonly screenshot: 'allow' | 'forbid'
  readonly problem?: string
}

/** The host commands this page uses. */
export interface AreaSettingsRemote {
  load(): Promise<AreaSettingsValue>
  setConversationWorkspace(path: string | null): Promise<AreaSettingsValue>
  setScreenshotAllowed(allowed: boolean): Promise<AreaSettingsValue>
}

/** What the page needs. */
export interface AreaSettingsProps {
  readonly remote: AreaSettingsRemote
  readonly t: TranslateNS<'applications'>
}

/**
 * Render the area-level settings sections.
 * @param props - the host commands and the locale seat.
 * @returns the sections.
 */
export function AreaSettings({ remote, t }: AreaSettingsProps): ReactNode {
  const [settings, setSettings] = useState<AreaSettingsValue>()
  const [path, setPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => {
    let alive = true
    void remote.load().then((value) => {
      if (!alive) return
      setSettings(value)
      setPath(value.conversationWorkspace)
    }).catch((cause: unknown) => {
      if (alive) setError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => { alive = false }
  }, [remote])
  const apply = async (work: () => Promise<AreaSettingsValue>): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      const value = await work()
      setSettings(value)
      setPath(value.conversationWorkspace)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={css.sections} data-area-settings>
      {settings?.problem !== undefined && <p className={css.error} role="alert">{settings.problem}</p>}
      <section className={css.section} data-area-settings-conversation>
        <h3 className={css.title}>{t('manage.conversation')}</h3>
        <p className={css.desc}>{t('manage.conversationDesc')}</p>
        <div className={css.row}>
          <input
            className={css.input}
            value={path}
            data-area-conversation-path
            aria-label={t('manage.conversation')}
            onChange={(event) => { setPath(event.target.value) }}
          />
          <Button size="sm" variant="primary" disabled={busy || path.trim() === ''} data-area-conversation-save onClick={() => { void apply(() => remote.setConversationWorkspace(path.trim())) }}>
            {t('manage.save')}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} data-area-conversation-reset onClick={() => { void apply(() => remote.setConversationWorkspace(null)) }}>
            {t('manage.conversationReset')}
          </Button>
        </div>
        {error !== undefined && <p className={css.error} role="alert">{error}</p>}
      </section>
      <section className={css.section} data-area-settings-screenshot>
        <h3 className={css.title}>{t('manage.screenshot')}</h3>
        <p className={css.desc}>{t('manage.screenshotDesc')}</p>
        <label className={css.toggle}>
          <input
            type="checkbox"
            data-area-screenshot-toggle
            checked={settings?.screenshot === 'allow'}
            disabled={busy || settings === undefined}
            onChange={(event) => { void apply(() => remote.setScreenshotAllowed(event.target.checked)) }}
          />
          <span>{t('manage.screenshotAllow')}</span>
        </label>
        <p className={css.note}>{t('manage.screenshotScope')}</p>
      </section>
    </div>
  )
}
