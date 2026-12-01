/** The data section: store facts, backup/restore, import, export and compaction. */
import { useEffect, useState, type ReactNode } from 'react'
import { Button, Modal } from '@matrix1001/dsh-application-harness-client-chrome'
import type { AppDataBackup, AppDataImportPreview, AppDataImportResult, AppDataInfo, AppDataRestorePreview, AppDataRestoreResult } from '@matrix1001/dsh-application-harness-host-bridge/client'
import { formatBytes } from './format.ts'
import { FailureNote } from './ManagementFailureNote.tsx'
import type { ManagementInfoProps } from './ManagementInfoTypes.ts'
import css from './ApplicationsArea.module.css'
import listCss from './ApplicationsLists.module.css'

/** One idempotency key per committed import/restore. */
function newRequestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `req-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

/** Download one JSON answer without a server route. */
function downloadJson(fileName: string, json: string): void {
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  try {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = fileName
    anchor.click()
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function ManagementDataTab(props: ManagementInfoProps): ReactNode {
  const { app, t } = props
  const [data, setData] = useState<AppDataInfo>()
  const [dataError, setDataError] = useState<string>()
  const [compactBusy, setCompactBusy] = useState(false)
  const [compactError, setCompactError] = useState<string>()
  const [importText, setImportText] = useState<string>()
  const [importPreview, setImportPreview] = useState<AppDataImportPreview>()
  const [importResult, setImportResult] = useState<AppDataImportResult>()
  const [importPhase, setImportPhase] = useState<'idle' | 'reading' | 'preview' | 'committing'>('idle')
  const [importFileName, setImportFileName] = useState<string>()
  const [importRequestId, setImportRequestId] = useState<string>()
  const [dataConfirm, setDataConfirm] = useState<'restore' | 'import' | 'prune'>()
  const [pruned, setPruned] = useState<number>()
  const [restoreSource, setRestoreSource] = useState<AppDataBackup>()
  const [restorePreview, setRestorePreview] = useState<AppDataRestorePreview>()
  const [restoreResult, setRestoreResult] = useState<AppDataRestoreResult>()
  const [restoreBusy, setRestoreBusy] = useState(false)
  const [restoreError, setRestoreError] = useState<string>()
  useEffect(() => {
    if (props.active === false) return undefined
    let cancelled = false
    setData(undefined)
    setDataError(undefined)
    void props.loadDataInfo(app.id).then((value) => { if (!cancelled) setData(value) }).catch((cause: unknown) => {
      if (!cancelled) setDataError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => { cancelled = true }
  }, [app.id, props.active, props.loadDataInfo])
  const exportData = (): void => {
    void props.exportData(app.id).then((value) => { downloadJson(value.fileName, value.json) }).catch((cause: unknown) => {
      setDataError(cause instanceof Error ? cause.message : String(cause))
    })
  }
  const reloadData = (): void => {
    void props.loadDataInfo(app.id).then((value) => { setData(value) }).catch((cause: unknown) => {
      setDataError(cause instanceof Error ? cause.message : String(cause))
    })
  }
  const compactData = (): void => {
    if (props.compactData === undefined) return
    setCompactBusy(true)
    setCompactError(undefined)
    void props.compactData().then(() => {
      reloadData()
    }).catch((cause: unknown) => {
      setCompactError(cause instanceof Error ? cause.message : String(cause))
    }).finally(() => { setCompactBusy(false) })
  }
  /** Abandon the current file/preview (a stale in-flight read is ignored). */
  const resetImport = (): void => {
    setImportPhase('idle')
    setImportFileName(undefined)
    setImportText(undefined)
    setImportPreview(undefined)
    setImportRequestId(undefined)
  }

  const chooseImport = (file: File | undefined): void => {
    if (file === undefined) return
    setImportResult(undefined)
    setImportPreview(undefined)
    setImportText(undefined)
    setImportRequestId(undefined)
    setImportFileName(file.name)
    setImportPhase('reading')
    setDataError(undefined)
    void (async () => {
      try {
        const text = await file.text()
        setImportText(text)
        const preview = await props.previewDataImport(app.id, text)
        setImportPreview(preview)
        // The request id belongs to THIS preview/plan: a retry of the same
        // confirm reuses it, and a new file mints its own.
        setImportRequestId(newRequestId())
        setImportPhase('preview')
      } catch (cause: unknown) {
        setImportPhase('idle')
        setDataError(cause instanceof Error ? cause.message : String(cause))
      }
    })()
  }

  const cancelImport = (): void => {
    resetImport()
    setDataError(undefined)
  }

  /**
   * Commit the previewed import. The commit carries the preview's one-shot plan
   * and the request id minted with that preview: without them the host has no
   * baseline to compare, so a write that landed after the preview would be
   * silently overwritten (the import path used to drop both while restore
   * passed them). One confirm at a time — a second click while the commit runs
   * is ignored (and the control is disabled), so success, error and a fresh
   * preview can never describe the same action at once. A refusal spends the
   * plan, so the preview is re-read instead of retrying a dead token.
   */
  const confirmImport = (preview: AppDataImportPreview, text: string): void => {
    const planId = preview.planId
    const requestId = importRequestId ?? newRequestId()
    setImportPhase('committing')
    setDataError(undefined)
    void props.importData(app.id, planId, requestId).then((result) => {
      setImportResult(result)
      setImportPreview(undefined)
      setImportText(undefined)
      setImportRequestId(undefined)
      setImportFileName(undefined)
      setImportPhase('idle')
      reloadData()
    }).catch((cause: unknown) => {
      setDataError(cause instanceof Error ? cause.message : String(cause))
      // The plan was spent (or its base moved): show the CURRENT diff so the
      // user can compare and confirm again, rather than retry a stale token.
      void props.previewDataImport(app.id, text).then((preview) => {
        setImportPreview(preview)
        setImportRequestId(newRequestId())
        setImportPhase('preview')
      }).catch(() => {
        setImportPreview(undefined)
        setImportText(undefined)
        setImportRequestId(undefined)
        setImportPhase('idle')
      })
    })
  }
  const retryReload = (): void => {
    /* v8 ignore next -- the retry control renders only when the prop is set */
    if (props.reloadImportedData === undefined) return
    void props.reloadImportedData(app.id).then(() => {
      // The application is callable again and its cache now holds the imported
      // document; clear the failed-import/restore notice and re-read the data facts.
      setImportResult(undefined)
      setRestoreResult(undefined)
      setDataError(undefined)
      reloadData()
    }).catch((cause: unknown) => {
      setDataError(cause instanceof Error ? cause.message : String(cause))
    })
  }
  const startRestore = (backup: AppDataBackup): void => {
    setRestoreSource(backup)
    setRestorePreview(undefined)
    setRestoreResult(undefined)
    setRestoreError(undefined)
    setRestoreBusy(true)
    void props.restorePreview(app.id, backup.path).then((preview) => {
      setRestorePreview(preview)
    }).catch((cause: unknown) => {
      setRestoreError(cause instanceof Error ? cause.message : String(cause))
    }).finally(() => { setRestoreBusy(false) })
  }
  const confirmRestore = (): void => {
    /* v8 ignore next -- the confirm control renders only after a preview */
    if (restorePreview === undefined) return
    setRestoreBusy(true)
    setRestoreError(undefined)
    void props.restoreData(app.id, restorePreview.planId, newRequestId()).then((result) => {
      setRestoreResult(result)
      setRestorePreview(undefined)
      setRestoreSource(undefined)
      reloadData()
    }).catch((cause: unknown) => {
      setRestoreError(cause instanceof Error ? cause.message : String(cause))
    }).finally(() => { setRestoreBusy(false) })
  }
  const cancelRestore = (): void => {
    setRestoreSource(undefined)
    setRestorePreview(undefined)
    setRestoreError(undefined)
  }
  const pruneBackups = (): void => {
    /* v8 ignore next -- the prune control renders only when the prop is set */
    if (props.pruneBackups === undefined) return
    void props.pruneBackups(5).then((result) => {
      setPruned(result.removed)
      setDataError(undefined)
      reloadData()
    }).catch((cause: unknown) => {
      setDataError(cause instanceof Error ? cause.message : String(cause))
    })
  }
  const namespaceData = app.data === undefined || app.data.kind === 'unified'
  return (
    <>
      <p className={listCss.sectionTitle}>{t('info.data.title')}</p>
      {app.data !== undefined && (
        <dl className={css.infoRows} data-manage-data-declared>
          <div className={css.infoRow}><dt>{t('info.data.declaredKind')}</dt><dd><code>{app.data.kind}</code></dd></div>
          {(app.data.namespace !== undefined || app.data.path !== undefined) && (
            <div className={css.infoRow}><dt>{t('info.data.declaredLocation')}</dt><dd><code>{app.data.namespace ?? app.data.path}</code></dd></div>
          )}
          {app.data.schemaVersion !== undefined && (
            <div className={css.infoRow}><dt>{t('info.data.declaredSchema')}</dt><dd>{String(app.data.schemaVersion)}</dd></div>
          )}
        </dl>
      )}
      {dataError !== undefined && (
        <FailureNote
          title={t('info.data.failed')}
          detail={dataError}
          detailLabel={t('info.data.diagnostic')}
          data-manage-data-error
          action={<Button size="sm" variant="ghost" onClick={reloadData} data-manage-data-retry>{t('reads.retry')}</Button>}
        />
      )}
      {data === undefined ? (dataError === undefined ? <p className={css.caption} data-manage-data-loading>{t('info.data.loading')}</p> : null) : (
        <div data-manage-data>
          <p className={css.caption} data-manage-data-boundary>{t('info.data.boundary')}</p>
          <dl className={css.infoRows}>
            <div className={css.infoRow}><dt>{t('info.data.path')}</dt><dd><code>{data.path}</code></dd></div>
            <div className={css.infoRow}>
              <dt>{t('info.data.size')}</dt>
              <dd>
                {data.byteSize === undefined ? '—' : formatBytes(data.totalByteSize ?? data.byteSize)}
                {data.walByteSize !== undefined && ` (${t('info.data.sizeWal', { size: formatBytes(data.walByteSize) })})`}
              </dd>
            </div>
            <div className={css.infoRow}><dt>{t('info.data.schema')}</dt><dd>{String(data.schemaVersion)}</dd></div>
            <div className={css.infoRow}><dt>{t('info.data.documents')}</dt><dd>{String(data.documentCount)}</dd></div>
            <div className={css.infoRow}>
              <dt>{t('info.data.collections')}</dt>
              <dd>{Object.entries(data.collections).map(([name, count]) => `${name}: ${String(count)}`).join(', ') || t('info.data.empty')}</dd>
            </div>
          </dl>
          {props.compactData === undefined ? null : (
            <div className={css.developActions} data-manage-data-maintenance>
              <p className={css.caption}>{t('info.data.compactHint')}</p>
              <Button size="sm" variant="ghost" disabled={compactBusy} onClick={compactData} data-manage-data-compact>
                {compactBusy ? t('info.data.compacting') : t('info.data.compact')}
              </Button>
            </div>
          )}
          {compactError === undefined ? null : <FailureNote title={t('info.data.compactFailed')} detail={compactError} detailLabel={t('info.data.diagnostic')} data-manage-data-compact-error />}
          {namespaceData && (<>
          <div data-manage-data-backups>
            <p className={listCss.sectionTitle}>{t('info.data.backups')}</p>
            {data.backups.length === 0
              ? <p className={css.caption} data-manage-data-backups-empty>{t('info.data.backupsEmpty')}</p>
              : (
                  <ul className={css.dataList}>
                    {data.backups.map(backup => (
                      <li key={backup.path} className={css.dataItem} data-manage-data-backup={backup.path}>
                        <span>{new Date(backup.modifiedAt).toLocaleString()}</span>
                        <span>{formatBytes(backup.byteSize)}</span>
                        <code className={css.dataPath}>{backup.path}</code>
                        <Button
                          size="sm"
                          variant="ghost"
                          data-manage-data-restore={backup.path}
                          disabled={restoreBusy}
                          onClick={() => { startRestore(backup) }}
                        >
                          {t('info.data.restore')}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
            {data.backupCount > data.backups.length && (
              <p className={css.caption} data-manage-data-backup-more>
                {t('info.data.backupMore', { count: String(data.backupCount - data.backups.length) })}
              </p>
            )}
          </div>
          {restoreBusy && <p className={css.caption} data-manage-data-restore-loading>{t('info.data.restoring')}</p>}
          {restoreError !== undefined && <FailureNote title={t('info.data.restoreFailed')} detail={restoreError} detailLabel={t('info.data.diagnostic')} data-manage-data-restore-error />}
          {restorePreview !== undefined && restoreSource !== undefined && (
            <div className={css.dataRestore} data-manage-data-restore-preview>
              <p className={listCss.sectionTitle}>{t('info.data.restorePreview')}</p>
              <p className={css.caption} data-manage-data-restore-documents>
                {t('info.data.restoreDocuments', {
                  backupOnly: String(restorePreview.documents.backupOnly),
                  currentOnly: String(restorePreview.documents.currentOnly),
                  modified: String(restorePreview.documents.modified),
                  unchanged: String(restorePreview.documents.unchanged),
                })}
              </p>
              <p className={css.caption} data-manage-data-restore-collections>
                {t('info.data.restoreCollections', {
                  backupOnly: String(restorePreview.collections.backupOnly),
                  currentOnly: String(restorePreview.collections.currentOnly),
                  modified: String(restorePreview.collections.modified),
                  unchanged: String(restorePreview.collections.unchanged),
                })}
              </p>
              {restorePreview.conflicts.length > 0 && (
                <div data-manage-data-restore-conflicts>
                  <p className={listCss.sectionTitle}>{t('info.data.restoreConflicts')}</p>
                  <ul className={css.dataList}>
                    {restorePreview.conflicts.map(conflict => (
                      <li key={`${conflict.kind}:${conflict.name}:${conflict.key ?? ''}`} className={css.dataItem} data-manage-data-restore-conflict>
                        <span>{conflict.kind === 'document' ? t('info.data.restoreDocument') : t('info.data.restoreCollection')}</span>
                        <code className={css.dataPath}>{conflict.name}{conflict.key === undefined ? '' : ` / ${conflict.key}`}</code>
                      </li>
                    ))}
                  </ul>
                  {restorePreview.truncated && (
                    <p className={css.caption} data-manage-data-restore-truncated>{t('info.data.restoreTruncated', { count: String(restorePreview.conflictCount - restorePreview.conflicts.length) })}</p>
                  )}
                </div>
              )}
              {restorePreview.metaChanged.length > 0 && (
                <p className={css.caption} data-manage-data-restore-meta>{t('info.data.restoreMeta', { count: String(restorePreview.metaChanged.length) })}</p>
              )}
              <p className={css.caption} data-manage-data-restore-warning>{t('info.data.restoreWarning')}</p>
              <div className={css.actions}>
                <Button size="sm" data-manage-data-restore-confirm disabled={restoreBusy} onClick={() => { setDataConfirm('restore') }}>{t('info.data.restoreConfirm')}</Button>
                <Button size="sm" variant="ghost" data-manage-data-restore-cancel disabled={restoreBusy} onClick={cancelRestore}>{t('info.data.restoreCancel')}</Button>
              </div>
            </div>
          )}
          {restoreResult !== undefined && (
            <div data-manage-data-restore-result>
              <span role="status">{t('info.data.restored', { backup: restoreResult.backupPath })}</span>
              {restoreResult.reload === 'failed' && (
                <span role="alert" data-manage-data-restore-reload-failed>
                  {t('info.data.restoreReloadFailed', { reason: restoreResult.reloadError ?? '' })}
                  {props.reloadImportedData !== undefined && (
                    <button type="button" className={css.debugToggle} data-manage-data-restore-reload-retry onClick={retryReload}>{t('info.data.reloadRetry')}</button>
                  )}
                </span>
              )}
            </div>
          )}
          <div className={css.dataActions}>
            <button type="button" className={css.debugToggle} data-manage-data-export onClick={exportData}>{t('info.data.export')}</button>
            <input
              id={`data-import-${app.id}`} type="file" accept="application/json,.json"
              className={css.hiddenFile} data-manage-data-file
              disabled={importPhase === 'reading' || importPhase === 'committing'}
              onChange={(event) => { chooseImport(event.target.files?.[0]) }}
            />
            <label className={css.debugToggle} htmlFor={`data-import-${app.id}`} data-manage-data-import>{t('info.data.import')}</label>
            {importFileName !== undefined && (
              <span className={css.meta} data-manage-data-file-name>
                {t('info.data.importFile', { name: importFileName })}
              </span>
            )}
            {importPhase === 'reading' && (
              <span className={css.meta} role="status" data-manage-data-reading>{t('info.data.importReading')}</span>
            )}
            {importPreview !== undefined && (
              <span data-manage-data-preview data-import-phase={importPhase}>
                {t('info.data.preview', {
                  documents: String(importPreview.documents),
                  collections: String(importPreview.collections),
                  newDocuments: String(importPreview.newDocuments),
                  overwrittenDocuments: String(importPreview.overwrittenDocuments),
                  removedDocuments: String(importPreview.removedDocuments),
                  newCollectionItems: String(importPreview.newCollectionItems),
                  overwrittenCollectionItems: String(importPreview.overwrittenCollectionItems),
                  removedCollectionItems: String(importPreview.removedCollectionItems),
                })}
                <Button
                  size="sm"
                  data-manage-data-confirm
                  disabled={importPhase === 'committing'}
                  onClick={() => { setDataConfirm('import') }}
                >{importPhase === 'committing' ? t('info.data.importing') : t('info.data.confirm')}</Button>
                <Button
                  size="sm"
                  variant="ghost"
                  data-manage-data-cancel
                  disabled={importPhase === 'committing'}
                  onClick={cancelImport}
                >{t('info.data.importCancel')}</Button>
              </span>
            )}
            {importResult !== undefined && (
              <span role="status" data-manage-data-result>
                {t('info.data.imported', { backup: importResult.backupPath })}
                {importResult.reload === 'failed' && (
                  <span role="alert" data-manage-data-reload-failed>
                    {t('info.data.reloadFailed', { reason: importResult.reloadError ?? '' })}
                    {props.reloadImportedData !== undefined && (
                      <button type="button" className={css.debugToggle} data-manage-data-reload-retry onClick={retryReload}>{t('info.data.reloadRetry')}</button>
                    )}
                  </span>
                )}
              </span>
            )}
            {props.pruneBackups !== undefined && (
              <Button size="sm" variant="ghost" data-manage-data-prune onClick={() => { setDataConfirm('prune') }}>{t('info.data.prune')}</Button>
            )}
            {pruned !== undefined && (
              <span role="status" data-manage-data-pruned>{t('info.data.pruned', { count: String(pruned) })}</span>
            )}
          </div>

          {dataConfirm === undefined ? null : (
            <Modal
              open
              onClose={() => { setDataConfirm(undefined) }}
              title={dataConfirm === 'restore' ? t('info.data.restoreDialogTitle') : dataConfirm === 'import' ? t('info.data.importDialogTitle') : t('info.data.pruneDialogTitle')}
              closeLabel={t('info.data.dialogClose')}
              tone="warning"
              description={dataConfirm === 'restore'
                ? t('info.data.restoreDialogBody', { backup: restoreSource?.path ?? '' })
                : dataConfirm === 'import'
                  ? t('info.data.importDialogBody', { name: importFileName ?? '' })
                  : t('info.data.pruneDialogBody')}
              footer={(
                <>
                  <Button data-modal-autofocus data-data-confirm-no onClick={() => { setDataConfirm(undefined) }}>{t('info.data.dialogCancel')}</Button>
                  <Button
                    variant="primary"
                    data-data-confirm-yes
                    onClick={() => {
                      const kind = dataConfirm
                      setDataConfirm(undefined)
                      if (kind === 'restore') confirmRestore()
                      else if (kind === 'import' && importPreview !== undefined) confirmImport(importPreview, importText ?? '')
                      else if (kind === 'prune') pruneBackups()
                    }}
                  >{dataConfirm === 'restore' ? t('info.data.restoreYes') : dataConfirm === 'import' ? t('info.data.importYes') : t('info.data.pruneYes')}</Button>
                </>
              )}
            >
              <div data-data-confirm-dialog data-confirm-kind={dataConfirm}>
                {dataConfirm === 'restore' && restorePreview !== undefined && (
                  <>
                    <p>{t('info.data.restoreDocuments', {
                      backupOnly: String(restorePreview.documents.backupOnly),
                      currentOnly: String(restorePreview.documents.currentOnly),
                      modified: String(restorePreview.documents.modified),
                      unchanged: String(restorePreview.documents.unchanged),
                    })}</p>
                    <p>{t('info.data.restoreCollections', {
                      backupOnly: String(restorePreview.collections.backupOnly),
                      currentOnly: String(restorePreview.collections.currentOnly),
                      modified: String(restorePreview.collections.modified),
                      unchanged: String(restorePreview.collections.unchanged),
                    })}</p>
                  </>
                )}
                {dataConfirm === 'import' && importPreview !== undefined && (
                  <p>{t('info.data.preview', {
                    documents: String(importPreview.documents),
                    collections: String(importPreview.collections),
                    newDocuments: String(importPreview.newDocuments),
                    overwrittenDocuments: String(importPreview.overwrittenDocuments),
                    removedDocuments: String(importPreview.removedDocuments),
                    newCollectionItems: String(importPreview.newCollectionItems),
                    overwrittenCollectionItems: String(importPreview.overwrittenCollectionItems),
                    removedCollectionItems: String(importPreview.removedCollectionItems),
                  })}</p>
                )}
              </div>
            </Modal>
          )}
          </>)}
        </div>
      )}
    </>
  )
}
