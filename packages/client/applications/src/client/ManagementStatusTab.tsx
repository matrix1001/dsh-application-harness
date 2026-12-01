/** The status section: identity facts, activation, and the declared object types. */
import { useState, type ReactNode } from 'react'
import { Button } from '@matrix1001/dsh-application-harness-client-chrome'
import type { ApplicationsKey } from './locales.ts'
import { RUNTIME_KEYS } from './model.ts'
import { reasonLabel } from './reason.ts'
import { FailureNote } from './ManagementFailureNote.tsx'
import type { ManagementInfoProps } from './ManagementInfoTypes.ts'
import css from './ApplicationsArea.module.css'
import listCss from './ApplicationsLists.module.css'

export function ManagementStatusTab({ app, t, setActivation }: ManagementInfoProps): ReactNode {
  const [activationBusy, setActivationBusy] = useState(false)
  const [activationError, setActivationError] = useState<string>()
  const rows: readonly { readonly key: ApplicationsKey; readonly value: string }[] = [
    { key: 'info.id', value: app.id },
    { key: 'info.version', value: app.version },
    { key: 'info.runtime', value: t(RUNTIME_KEYS[app.runtime]) },
    ...(app.health === undefined ? [] : [{ key: 'info.health' as const, value: t(app.health === 'ok' ? 'health.ok' : 'health.degraded') }]),
    { key: 'info.activation', value: t(app.activation === 'enabled' ? 'activation.enabled' : 'activation.disabled') },
    ...(app.reason === undefined ? [] : [{ key: 'info.reason' as const, value: reasonLabel(app.reason, t) }]),
  ]
  // A health-failed instance is stopped while the user's activation stays
  // enabled: an explicit enable is the recovery action, so that is what the
  // control offers (the platform itself never restarts it).
  const healthFailed = app.reason === 'platform.health-failed'
  const activationLabel = healthFailed && app.activation === 'enabled'
    ? t('activation.enable')
    : app.activation === 'enabled' ? t('activation.disable') : t('activation.enable')
  return (
    <>
      <dl className={css.infoRows}>
        {rows.map(row => (
          <div key={row.key} className={css.infoRow}>
            <dt>{t(row.key)}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
      <div className={css.infoActivation} data-manage-activation data-activation={app.activation}>
        <Button
          size="sm"
          variant={app.activation === 'enabled' && !healthFailed ? 'outline' : 'primary'}
          disabled={activationBusy}
          onClick={() => {
            setActivationBusy(true)
            setActivationError(undefined)
            // An explicit enable of a health-failed instance is its restart:
            // the runtime keeps the user setting and this command starts it.
            const next = healthFailed && app.activation === 'enabled'
              ? 'enabled'
              : app.activation === 'enabled' ? 'disabled' : 'enabled'
            void setActivation(app.id, next).then((ok) => {
              if (!ok) setActivationError(t('activation.failed'))
            }).finally(() => { setActivationBusy(false) })
          }}
        >
          {activationLabel}
        </Button>
      </div>
      {activationError === undefined ? null : <FailureNote title={t('info.activationFailed')} detail={activationError} detailLabel={t('manage.diagnostic')} data-manage-activation-error />}
      <p className={css.caption}>{app.description}</p>
      {app.objectTypes !== undefined && app.objectTypes.length > 0 && (
        <section data-manage-object-types>
          <p className={listCss.sectionTitle}>{t('info.objectTypes.title')}</p>
          <ul className={listCss.needList}>
            {app.objectTypes.map(objectType => (
              <li className={listCss.need} key={objectType.type} data-object-type={objectType.type}>
                <div className={listCss.needHead}><span className={listCss.needName}>{objectType.type}</span></div>
                {objectType.description !== undefined && <p className={listCss.needPurpose}>{objectType.description}</p>}
                <code>{objectType.resolveOperation}</code>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
