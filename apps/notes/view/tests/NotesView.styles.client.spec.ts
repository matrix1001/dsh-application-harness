/**
 * The notes page's responsive geometry, read out of the stylesheet because
 * jsdom computes no layout. The queries resolve against the shell's content
 * column (the page root is not a container), so the markers are the shared
 * `@container` rules:
 *
 * - the full layout (≥1040px) is the 160px tag rail, the 320px list and the
 *   editor;
 * - the medium layout (720–1040px) is at most TWO panes: the list beside the
 *   editor, with the rail moved into the list-head tag filter (the editor is
 *   narrower than its own action row otherwise) and the "updated" timestamp
 *   dropped;
 * - the narrow layout (≤720px) is the single list/detail page.
 *
 * The regression this guards: keeping a third column at medium left the editor
 * narrower than its action row (measured 483px), so the delete control was
 * clipped at 1100–1300px windows.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'NotesView.module.css'),
  'utf8',
)

/** One `@container` query's source, from its marker to the next query or the end. */
function containerBlock(maxWidth: number): string {
  const marker = `@container (max-width: ${String(maxWidth)}px)`
  const start = source.indexOf(marker)
  expect(start, marker).toBeGreaterThanOrEqual(0)
  const next = source.indexOf('@container', start + marker.length)
  return source.slice(start, next === -1 ? undefined : next)
}

describe('the notes page container queries', () => {
  it('does not build its own query container', () => {
    // Containment on the page root would re-anchor its fixed overlays (confirm,
    // menu) to the page instead of the viewport; the shell owns the container.
    expect(source).not.toMatch(/container-type\s*:/u)
  })

  it('keeps two panes at medium and moves the rail into the list-head filter', () => {
    const medium = containerBlock(1040)
    expect(medium).toContain('grid-template-columns: 300px minmax(0, 1fr)')
    // The editor column may shrink; a fixed second column would overflow.
    expect(medium).toContain('minmax(0, 1fr)')
    expect(medium).toMatch(/\.rail\s*\{[^}]*display:\s*none/u)
    expect(medium).toMatch(/\.updated\s*\{[^}]*display:\s*none/u)
  })

  it('drops the remaining pane split in the narrow layout', () => {
    const narrow = containerBlock(720)
    // ≤720px is the single list/detail page; the first-note budget rules from
    // the narrow block are still in force.
    expect(narrow).toContain('.workspace { display: block; position: relative; }')
    expect(narrow).toContain('.listSub { display: none; }')
    expect(narrow).toContain('.hideNarrow { display: none; }')
  })

  it('hides the list-head tag filter only where the rail returns', () => {
    expect(source).toContain('@container (min-width: 1040px)')
    const wide = source.slice(source.indexOf('@container (min-width: 1040px)'))
    expect(wide).toMatch(/\.tagFilter\s*\{\s*display:\s*none/u)
  })
})
