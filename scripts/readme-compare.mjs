#!/usr/bin/env node
/**
 * Generate the README's “ordinary plugin vs application” comparison.
 *
 * The hero figure tells one concrete page/dock story. This figure is structural:
 * what a plugin is compared with what an application is, which callers reach it,
 * and where the shared platform checks sit. It deliberately does not repeat the
 * hero's UI or the README's capabilities table.
 *
 * Usage:
 *   node scripts/readme-compare.mjs           # write docs/assets/readme/difference.svg
 *   node scripts/readme-compare.mjs --check   # fail when the committed file drifted
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUTPUT = join(ROOT, 'docs/assets/readme/difference.svg')
const W = 1200
const H = 600

const C = {
  ink: '#1f2329', ink2: '#4e5969', ink3: '#86909c',
  border: '#e5e6eb', soft: '#eef0f2', tint: '#f7f8fa', panel: '#ffffff',
  accent: '#4d6bfe', accentSoft: '#eef2ff', accentInk: '#3151c6',
  appBorder: '#c9d7ff', appTint: '#f7f9ff',
}

const esc = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const measure = (text, size) => [...text].reduce((sum, char) => sum + (/[\u3000-\u9fff\uff00-\uffef]/u.test(char) ? size : size * 0.60), 0)
const wrap = (text, size, maxWidth) => {
  const lines = []
  let line = ''
  for (const char of text) {
    if (measure(line + char, size) > maxWidth && line !== '') {
      lines.push(line)
      line = char
    } else {
      line += char
    }
  }
  if (line !== '') lines.push(line)
  return lines
}

const parts = []
const push = (value) => parts.push(value)
const text = (x, y, value, { size = 14, weight = 400, fill = C.ink, anchor = 'start' } = {}) =>
  push(`<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}"${anchor === 'start' ? '' : ` text-anchor="${anchor}"`}>${esc(value)}</text>`)
const rect = (x, y, w, h, { r = 0, fill = 'none', stroke, sw = 1, dashed = false } = {}) =>
  push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"${stroke === undefined ? '' : ` stroke="${stroke}" stroke-width="${sw}"${dashed ? ' stroke-dasharray="5 4"' : ''}`}/>`)
const line = (x1, y1, x2, y2, { stroke = C.border, sw = 1 } = {}) =>
  push(`<path d="M${x1} ${y1}L${x2} ${y2}" stroke="${stroke}" stroke-width="${sw}"/>`)
const arrow = (x1, y1, x2, y2) =>
  push(`<path d="M${x1} ${y1}V${y2}" fill="none" stroke="${C.accent}" stroke-width="2" marker-end="url(#cmp-arrow)"/>`)

/** One caller chip. */
function caller(x, kind, label, { muted = false } = {}) {
  const y = 200
  rect(x, y, 130, 44, { r: 11, fill: C.panel, stroke: muted ? C.ink3 : C.border, dashed: muted })
  const cx = x + 22
  const cy = y + 22
  if (kind === 'human') {
    push(`<g transform="translate(${cx} ${cy})" fill="none" stroke="${muted ? C.ink3 : C.ink}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="0" cy="-5" r="4.5"/><path d="M-8 11C-7 4-3 1 0 1C3 1 7 4 8 11"/></g>`)
  } else if (kind === 'ai') {
    push(`<circle cx="${cx}" cy="${cy}" r="10" fill="${C.accentSoft}"/>`)
    text(cx, cy + 4, '@', { size: 13, weight: 600, fill: C.accent, anchor: 'middle' })
  } else {
    push(`<g transform="translate(${cx - 9} ${cy - 9})" fill="none" stroke="${muted ? C.ink3 : C.ink}" stroke-width="1.6" stroke-linejoin="round"><rect width="7" height="7" rx="2"/><rect x="11" width="7" height="7" rx="2"/><rect y="11" width="7" height="7" rx="2"/><rect x="11" y="11" width="7" height="7" rx="2"/></g>`)
  }
  text(x + 42, y + 28, label, { size: 14, fill: muted ? C.ink3 : C.ink })
}

/** One capability chip inside a box. */
function chip(x, y, w, label, { accent = false } = {}) {
  rect(x, y, w, 34, { r: 8, fill: accent ? C.accentSoft : C.tint, stroke: accent ? C.appBorder : C.soft })
  text(x + w / 2, y + 23, label, { size: 13, fill: accent ? C.accentInk : C.ink2, anchor: 'middle' })
}

// ---------------------------------------------------------------- canvas
push(`<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="cmp-title cmp-desc" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif">`)
push(`<title id="cmp-title">普通插件 vs Application Harness</title>`)
push(`<desc id="cmp-desc">左边是普通插件：只有工具、面板或流程，人和会话 AI 接入，其他应用通常不接入；右边是 Application Harness：人通过页面、会话 AI 和其他应用通过公开操作共享同一个应用的数据、页面和后台任务，平台统一处理权限、确认和调用历史。</desc>`)
push(`<defs>
  <marker id="cmp-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
    <path d="M0 0L10 5L0 10Z" fill="${C.accent}"/>
  </marker>
</defs>`)
rect(0, 0, W, H, { fill: '#ffffff' })

text(40, 40, '普通插件 vs APPLICATION HARNESS', { size: 12, weight: 600, fill: C.accent })
text(40, 72, '插件增加一个入口，应用是一个完整单元', { size: 26, weight: 600 })
text(40, 100, '左边：能力跟随会话或页面；右边：应用拥有自己的数据、页面和生命周期。', { size: 14, fill: C.ink2 })

// ---------------------------------------------------------------- left: plugin
rect(40, 120, 500, 440, { r: 18, fill: '#fbfcfd', stroke: C.border })
text(70, 158, '普通插件', { size: 22, weight: 600 })
text(70, 182, '为一个工具、面板或流程而生', { size: 13, fill: C.ink2 })

caller(70, 'human', '人')
caller(220, 'ai', '会话 AI')
caller(370, 'apps', '其他应用', { muted: true })
arrow(135, 244, 135, 296)
text(145, 272, '面板', { size: 12, fill: C.accent })
arrow(285, 244, 285, 296)
text(295, 272, '工具', { size: 12, fill: C.accent })
push(`<path d="M435 244V266" stroke="${C.ink3}" stroke-width="1.6" stroke-dasharray="5 4"/>`)
push(`<path d="M431 271l8 8M439 271l-8 8" stroke="${C.ink3}" stroke-width="1.6" stroke-linecap="round"/>`)
text(449, 276, '通常不接入', { size: 12, fill: C.ink3 })

rect(70, 300, 440, 120, { r: 12, fill: C.panel, stroke: C.border })
text(90, 328, '插件', { size: 18, weight: 600 })
chip(90, 346, 90, '工具')
chip(200, 346, 90, '面板')
chip(310, 346, 90, '流程')
for (const [index, copy] of ['状态跟随会话或页面；', '没有统一的数据、权限和生命周期。'].entries()) {
  text(70, 470 + index * 18, copy, { size: 13, fill: C.ink2 })
}

// ---------------------------------------------------------------- right: application
rect(660, 120, 500, 440, { r: 18, fill: C.appTint, stroke: C.appBorder })
text(690, 158, 'Application Harness', { size: 22, weight: 600 })
text(690, 182, '为一个应用及其使用者而生', { size: 13, fill: C.ink2 })

caller(690, 'human', '人')
caller(840, 'ai', '会话 AI')
caller(990, 'apps', '其他应用')

arrow(755, 244, 755, 296)
text(765, 272, '页面', { size: 12, fill: C.accent })
arrow(905, 244, 905, 296)
text(915, 272, '公开操作', { size: 12, fill: C.accent })
arrow(1055, 244, 1055, 296)
text(1065, 272, '公开操作', { size: 12, fill: C.accent })

rect(690, 300, 440, 150, { r: 12, fill: C.panel, stroke: C.appBorder })
text(710, 328, '应用', { size: 18, weight: 600 })
chip(710, 344, 190, '页面', { accent: true })
chip(920, 344, 190, '公开操作', { accent: true })
chip(710, 392, 190, '业务数据')
chip(920, 392, 190, '后台任务')

rect(690, 472, 440, 48, { r: 10, fill: C.accentSoft })
text(710, 501, '权限 · 确认 · 调用历史', { size: 12, fill: C.accentInk })
text(1110, 501, '存储 · 模型 · 网络 · 进程', { size: 12, fill: C.accentInk, anchor: 'end' })
for (const [index, copy] of ['三种使用者共享同一份业务能力；', '应用有自己的数据和生命周期。'].entries()) {
  text(690, 532 + index * 16, copy, { size: 13, fill: C.ink2 })
}

// ---------------------------------------------------------------- divider
push(`<circle cx="600" cy="340" r="22" fill="#ffffff" stroke="${C.border}"/>`)
text(600, 345, 'vs', { size: 13, weight: 600, fill: C.ink2, anchor: 'middle' })
line(600, 120, 600, 300, { stroke: C.soft })
line(600, 380, 600, 560, { stroke: C.soft })

push(`</svg>`)

export function renderDifference() {
  return `${parts.join('\n')}\n`
}

/** The committed comparison figure path. */
export function differencePath() {
  return OUTPUT
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const svg = renderDifference()
  if (process.argv.includes('--check')) {
    const committed = readFileSync(OUTPUT, 'utf8')
    if (committed.replaceAll('\r\n', '\n') !== svg) {
      console.error('docs/assets/readme/difference.svg is out of date — run: node scripts/readme-compare.mjs')
      process.exitCode = 1
    } else {
      console.log('docs/assets/readme/difference.svg is up to date')
    }
  } else {
    writeFileSync(OUTPUT, svg)
    console.log(`wrote ${OUTPUT}`)
  }
}
