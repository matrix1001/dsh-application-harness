/** The model section: per-application selection, usage and rate limits. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@matrix1001/dsh-application-harness-client-chrome'
import type { ModelCatalog, ModelLimits, ModelUsageSummary } from '@matrix1001/dsh-application-harness-host-bridge/client'
import { FailureNote } from './ManagementFailureNote.tsx'
import type { ManagementInfoProps } from './ManagementInfoTypes.ts'
import css from './ApplicationsArea.module.css'
import listCss from './ApplicationsLists.module.css'

export function ManagementModelTab({ app, active, loadModelCatalog, loadModelUsage, loadModelLimits, setAppModel, setModelLimits, t }: ManagementInfoProps): ReactNode {
  const [modelProvider, setModelProvider] = useState(app.model?.provider ?? '')
  const [modelName, setModelName] = useState(app.model?.model ?? '')
  const [modelBusy, setModelBusy] = useState(false)
  const [modelError, setModelError] = useState<string>()
  const [catalog, setCatalog] = useState<ModelCatalog>()
  const [usage, setUsage] = useState<ModelUsageSummary>()
  const [limits, setLimits] = useState<ModelLimits>()
  const [limitsBusy, setLimitsBusy] = useState(false)
  const [limitsError, setLimitsError] = useState<string>()
  useEffect(() => {
    if (active === false) return undefined
    let cancelled = false
    void loadModelCatalog().then((value) => { if (!cancelled) setCatalog(value) }).catch(() => {})
    return () => { cancelled = true }
  }, [active, loadModelCatalog])
  useEffect(() => {
    if (active === false) return undefined
    let cancelled = false
    void loadModelUsage(app.id).then((value) => { if (!cancelled) setUsage(value) }).catch(() => {})
    return () => { cancelled = true }
  }, [active, app.id, loadModelUsage])
  useEffect(() => {
    if (active === false) return undefined
    let cancelled = false
    void loadModelLimits(app.id).then((value) => { if (!cancelled) setLimits(value) }).catch(() => {})
    return () => { cancelled = true }
  }, [active, app.id, loadModelLimits])
  const tokenTotal = usage === undefined || (usage.inputTokens === undefined && usage.outputTokens === undefined)
    ? undefined
    : (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)
  return (
    <section data-manage-model>
      <p className={listCss.sectionTitle}>{t('model.title')}</p>
      <p className={css.caption}>{t('model.hint')}</p>
      <div className={css.infoRow}>
        <span>{t('model.provider')}</span>
        {catalog !== undefined && catalog.providers.length > 0 ? (
          <select data-model-provider aria-label={t('model.provider')} value={modelProvider} onChange={(event) => {
            const provider = event.target.value
            setModelProvider(provider)
            setModelName(catalog.providers.find(entry => entry.id === provider)?.models[0]?.id ?? '')
          }}>
            <option value="">{t('model.followDefault')}</option>
            {catalog.providers.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
          </select>
        ) : (
          <input data-model-provider aria-label={t('model.provider')} value={modelProvider} onChange={(event) => { setModelProvider(event.target.value) }} />
        )}
      </div>
      <div className={css.infoRow}>
        <span>{t('model.name')}</span>
        {catalog !== undefined && catalog.providers.length > 0 ? (
          <select data-model-name aria-label={t('model.name')} value={modelName} onChange={(event) => { setModelName(event.target.value) }}>
            <option value="">{t('model.followDefault')}</option>
            {(catalog.providers.find(entry => entry.id === modelProvider)?.models ?? []).map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
          </select>
        ) : (
          <input data-model-name aria-label={t('model.name')} value={modelName} onChange={(event) => { setModelName(event.target.value) }} />
        )}
      </div>
      {modelError !== undefined && <FailureNote title={t('info.modelFailed')} detail={modelError} detailLabel={t('manage.diagnostic')} data-manage-model-error />}
      <div className={css.developActions}>
        <Button data-model-reset disabled={modelBusy} onClick={() => {
          setModelBusy(true)
          setModelError(undefined)
          void setAppModel(app.id, null).then((ok) => {
            if (!ok) { setModelError(t('model.saveFailed')); return }
            setModelProvider('')
            setModelName('')
          }).finally(() => { setModelBusy(false) })
        }}>{t('model.followDefault')}</Button>
        <Button data-model-save variant="primary" disabled={modelBusy} onClick={() => {
          setModelBusy(true)
          setModelError(undefined)
          void setAppModel(app.id, modelProvider.trim() === '' || modelName.trim() === '' ? null : { provider: modelProvider.trim(), model: modelName.trim() }).then((ok) => {
            if (!ok) setModelError(t('model.saveFailed'))
          }).finally(() => { setModelBusy(false) })
        }}>{t('model.save')}</Button>
      </div>
      {usage !== undefined && (
        <>
          <p className={css.caption} data-model-usage data-model-tokens={tokenTotal === undefined ? 'unknown' : String(tokenTotal)}>
            {t('model.usage', {
              calls: String(usage.calls),
              succeeded: String(usage.succeeded),
              failed: String(usage.failed),
              cancelled: String(usage.cancelled),
              duration: String(usage.totalDurationMs),
              tokens: tokenTotal === undefined ? t('model.unknown') : String(tokenTotal),
              missing: String(usage.usageMissing),
            })}
          </p>
          {(usage.lastModel !== undefined || usage.lastStatus !== undefined) && (
            <p
              className={css.caption}
              data-model-last
              data-model-last-model={usage.lastModel === undefined ? undefined : `${usage.lastModel.provider}/${usage.lastModel.model}`}
              data-model-last-status={usage.lastStatus}
            >
              {t('model.last', {
                model: usage.lastModel === undefined ? t('model.unknown') : `${usage.lastModel.provider}/${usage.lastModel.model}`,
                status: usage.lastStatus === undefined
                  ? t('model.unknown')
                  : t(usage.lastStatus === 'success' ? 'model.status.success' : usage.lastStatus === 'failed' ? 'model.status.failed' : 'model.status.cancelled'),
              })}
            </p>
          )}
        </>
      )}
      {limits !== undefined && (
        <div data-model-limits>
          <p className={listCss.sectionTitle}>{t('limits.title')}</p>
          <label className={css.infoRow}>
            <input type="checkbox" data-limits-background checked={limits.background} onChange={(event) => { setLimits({ ...limits, background: event.target.checked }) }} />
            <span>{t('limits.background')}</span>
          </label>
          <div className={css.infoRow}>
            <span>{t('limits.concurrent')}</span>
            <input type="number" min="1" aria-label={t('limits.concurrent')} data-limits-concurrent value={limits.maxConcurrent ?? ''} onChange={(event) => {
              const { maxConcurrent: _previous, ...rest } = limits
              setLimits(event.target.value === '' ? rest : { ...rest, maxConcurrent: Number(event.target.value) })
            }} />
          </div>
          <div className={css.infoRow}>
            <span>{t('limits.perMinute')}</span>
            <input type="number" min="1" aria-label={t('limits.perMinute')} data-limits-per-minute value={limits.maxCallsPerMinute ?? ''} onChange={(event) => {
              const { maxCallsPerMinute: _previous, ...rest } = limits
              setLimits(event.target.value === '' ? rest : { ...rest, maxCallsPerMinute: Number(event.target.value) })
            }} />
          </div>
          {limitsError !== undefined && <FailureNote title={t('info.limitsFailed')} detail={limitsError} detailLabel={t('manage.diagnostic')} data-manage-limits-error />}
          <div className={css.developActions}>
            <Button data-limits-save variant="primary" disabled={limitsBusy} onClick={() => {
              setLimitsBusy(true)
              setLimitsError(undefined)
              void setModelLimits(app.id, limits).then((ok) => { if (!ok) setLimitsError(t('limits.saveFailed')) }).finally(() => { setLimitsBusy(false) })
            }}>{t('limits.save')}</Button>
          </div>
        </div>
      )}
    </section>
  )
}
