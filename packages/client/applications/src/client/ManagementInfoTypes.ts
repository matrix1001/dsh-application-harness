/** Shared types for the management detail's four section components. */
import type { AppInfo } from '@matrix1001/dsh-application-harness-host-bridge/client'
import type { ApplicationView } from './contract.ts'
import type { ManagementPageProps } from './ManagementPage.tsx'

/** The four section components the management page can render. */
export type InfoSection = 'status' | 'model' | 'data' | 'developer'

/** The props every section component receives from the page skeleton. */
export type ManagementInfoProps = ManagementPageProps & {
  readonly app: AppInfo
  readonly view: ApplicationView | undefined
  /** Whether this section's area is visible; the component stays mounted either way. */
  readonly active?: boolean
}
