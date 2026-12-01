/**
 * The shared timestamp formatting used by every surface that shows a run's
 * "who · when": the panel's page status line and the schema-ui default view's
 * per-op meta line both rendered a bare UTC stamp with no zone marker, so a
 * Shanghai user read 16:03 as 08:03 (frontend review F14).
 *
 * One implementation in chrome because both callers need exactly this, and a
 * second copy would drift. The functions are pure and take their locale/time
 * zone explicitly, so tests are deterministic while the live call passes
 * nothing and follows the runtime's own locale and zone.
 * @module
 */

/** The clock formatting options a caller may pin (tests) or leave to the runtime. */
export interface TimeFormatOptions {
  /** A BCP-47 locale tag; the runtime default when omitted. */
  locale?: string
  /** An IANA time zone; the runtime zone when omitted. */
  timeZone?: string
}

/**
 * One formatter per (style, locale, zone): constructing an `Intl.DateTimeFormat`
 * is the expensive part of formatting, and these run once per rendered row on
 * list surfaces — building one per call made a long list re-compile the locale
 * data on every cell (arch-review 2026-09-20, `intl-formatter-per-call-in-list-render`).
 * The cache is bounded by the callers' actual shapes (the runtime default plus
 * whatever a test pins), and `Intl.DateTimeFormat` is stateful only in its own
 * mutable-options quirk, which nothing here touches.
 */
const FORMATTERS = new Map<string, Intl.DateTimeFormat>()

/** The cached formatter for one style under the given locale/zone. */
type TimeStyle = 'local' | 'full' | 'time' | 'month-day' | 'year-month-day' | 'medium'

/** The explicit components for one style (dateStyle/timeStyle cannot combine with a zone name). */
const STYLE_PARTS: Record<TimeStyle, Intl.DateTimeFormatOptions> = {
  local: { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' },
  full: { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short' },
  time: { hour: '2-digit', minute: '2-digit' },
  'month-day': { month: 'short', day: 'numeric' },
  'year-month-day': { year: 'numeric', month: 'short', day: 'numeric' },
  medium: { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
}

function formatterFor(style: TimeStyle, options: TimeFormatOptions): Intl.DateTimeFormat {
  const key = `${style}\u0000${options.locale ?? ''}\u0000${options.timeZone ?? ''}`
  const cached = FORMATTERS.get(key)
  if (cached !== undefined) return cached
  const created = new Intl.DateTimeFormat(options.locale, {
    ...STYLE_PARTS[style],
    hourCycle: 'h23',
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
  })
  FORMATTERS.set(key, created)
  return created
}

/** The compact `YYYY-MM-DD HH:mm`-shaped stamp in the LOCAL zone (locale-ordered, 24h). */
export function formatLocalDateTime(ts: number, options: TimeFormatOptions = {}): string {
  return formatterFor('local', options).format(ts)
}

/**
 * The full stamp for a tooltip: date, time to the second, and the zone NAME —
 * so a user who needs the absolute instant can read it without guessing which
 * zone the compact line used.
 */
export function formatFullTimestamp(ts: number, options: TimeFormatOptions = {}): string {
  return formatterFor('full', options).format(ts)
}

/** The time of day only (`HH:mm`-shaped, locale-ordered). */
export function formatTimeOfDay(ts: number, options: TimeFormatOptions = {}): string {
  return formatterFor('time', options).format(ts)
}

/** The short month/day form used by list timestamps. */
export function formatMonthDay(ts: number, options: TimeFormatOptions = {}): string {
  return formatterFor('month-day', options).format(ts)
}

/** The year-qualified short date used by list timestamps. */
export function formatYearMonthDay(ts: number, options: TimeFormatOptions = {}): string {
  return formatterFor('year-month-day', options).format(ts)
}

/** The medium date + time form used by an editor's "updated at" line. */
export function formatMediumDateTime(ts: number, options: TimeFormatOptions = {}): string {
  return formatterFor('medium', options).format(ts)
}
