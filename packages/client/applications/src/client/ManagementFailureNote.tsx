/** One local action failure: localized headline, raw wire detail behind a disclosure. */
import type { ReactNode } from 'react'
import css from './ApplicationsArea.module.css'

export interface FailureNoteProps {
  readonly title: string
  readonly detail: string
  readonly detailLabel: string
  readonly action?: ReactNode
  readonly [dataAttr: `data-${string}`]: unknown
}

export function FailureNote({ title, detail, detailLabel, action, ...rest }: FailureNoteProps): ReactNode {
  return (
    <div className={css.failureNote} role="alert" {...rest}>
      <span className={css.failureNoteTitle}>{title}</span>
      {action}
      {detail !== title && <details className={css.failureNoteDetail}>
        <summary>{detailLabel}</summary>
        <span>{detail}</span>
      </details>}
    </div>
  )
}
