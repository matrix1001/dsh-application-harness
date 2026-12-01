/** The developer section: declared connections, operations and the explicit debug form. */
import { useState, type ReactNode } from 'react'
import { GenericCallForm } from './GenericCallForm.tsx'
import { hasSettings } from './model.ts'
import type { ManagementInfoProps } from './ManagementInfoTypes.ts'
import css from './ApplicationsArea.module.css'
import listCss from './ApplicationsLists.module.css'

export function ManagementDeveloperTab({ app, view, viewProps, t }: ManagementInfoProps): ReactNode {
  const [debugOpen, setDebugOpen] = useState(false)
  const pageProps = viewProps(app.id)
  return (
    <>
      {app.connections !== undefined && app.connections.length > 0 && (
        <section data-manage-connections>
          <p className={listCss.sectionTitle}>{t('info.chains.title')}</p>
          <ul className={listCss.needList}>
            {app.connections.map(connection => (
              <li className={listCss.need} key={connection.kind === 'call' ? `call:${connection.target}` : `sub:${connection.publisher}:${connection.event}`} data-connection={connection.kind === 'call' ? connection.target : `${connection.publisher}#${connection.event}`}>
                <div className={listCss.needHead}>
                  <span className={listCss.needName}>{connection.kind === 'call' ? connection.target : `${connection.publisher}#${connection.event}`}</span>
                </div>
                <p className={listCss.needPurpose}>
                  {connection.kind === 'call'
                    ? t('info.chains.call', { ops: connection.ops === 'all' ? t('info.chains.all') : connection.ops.join(', '), state: connection.available ? t('info.chains.available') : t('info.chains.missing') })
                    : t('info.chains.subscription', { state: connection.available ? (connection.open ? t('info.chains.open') : t('info.chains.closed')) : t('info.chains.missing') })}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {app.needs.some(need => need.startsWith('capability:')) && (
        <section data-manage-connections>
          <p className={listCss.sectionTitle}>{t('info.connections.title')}</p>
          <p className={css.caption}>{t('info.connections.hint')}</p>
          <ul className={listCss.needList}>
            {app.needs.filter(need => need.startsWith('capability:')).map(need => (
              <li className={listCss.need} key={need} data-capability={need}>
                <div className={listCss.needHead}><span className={listCss.needName}>{need.slice('capability:'.length)}</span></div>
                <p className={listCss.needPurpose}>{t('info.connections.capability')}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className={listCss.sectionTitle}>{t('info.ops')}</p>
      <ul className={listCss.records} data-app-ops>
        {app.ops.map(op => (
          <li key={op.name} className={listCss.record}>
            <div className={listCss.recordHead}>
              <code className={listCss.code}>{op.name}</code>
              {op.exposure.ai !== undefined && <code className={listCss.code}>ai:{op.exposure.ai}</code>}
              {op.exposure.peers !== undefined && <code className={listCss.code}>peers:{op.exposure.peers}</code>}
            </div>
            <p className={listCss.recordMessage}>{op.description}</p>
          </li>
        ))}
      </ul>
      <div className={css.debug}>
        <button
          type="button"
          className={css.debugToggle}
          data-manage-debug-toggle
          aria-expanded={debugOpen}
          onClick={() => { setDebugOpen(open => !open) }}
        >
          {t('menu.debug')}
        </button>
        {debugOpen && (
          // Keyed by application: switching which application is managed must
          // not carry the previous one's arguments or result into this form.
          <GenericCallForm
            key={app.id}
            app={app}
            call={pageProps.call}
            cancel={pageProps.cancel}
            t={t}
          />
        )}
      </div>
      {view !== undefined && hasSettings(view) && (
        <p className={css.caption}>{t('info.settingsHint')}</p>
      )}
    </>
  )
}
