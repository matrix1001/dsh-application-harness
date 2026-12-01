#!/usr/bin/env node
/**
 * Generate the README's permission-and-connection figure.
 *
 * The old README used a management-page screenshot: it showed the switches but
 * not what they mean. This figure states the model instead — declaration,
 * grants/policies, the call-time check, the result and the history — and names
 * the two entrances (platform capabilities and public operations).
 *
 * Usage:
 *   node scripts/readme-permissions.mjs           # write docs/assets/readme/permissions.svg
 *   node scripts/readme-permissions.mjs --check   # fail when the committed file drifted
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUTPUT = join(ROOT, 'docs/assets/readme/permissions.svg')
const W = 1200
const H = 560

const C = {
  ink: '#1f2329', ink2: '#4e5969', ink3: '#86909c',
  border: '#e5e6eb', soft: '#eef0f2', tint: '#f7f8fa', panel: '#ffffff',
  accent: '#4d6bfe', accentSoft: '#eef2ff', accentInk: '#3151c6',
  appBorder: '#c9d7ff', appTint: '#f7f9ff',
}

const esc = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const parts = []
const push = (value) => parts.push(value)
const text = (x, y, value, { size = 14, weight = 400, fill = C.ink, anchor = 'start' } = {}) =>
  push(`<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}"${anchor === 'start' ? '' : ` text-anchor="${anchor}"`}>${esc(value)}</text>`)
const rect = (x, y, w, h, { r = 0, fill = 'none', stroke, sw = 1 } = {}) =>
  push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"${stroke === undefined ? '' : ` stroke="${stroke}" stroke-width="${sw}"`}/>`)
const arrow = (x1, y1, x2, y2) =>
  push(`<path d="M${x1} ${y1}L${x2} ${y2}" fill="none" stroke="${C.accent}" stroke-width="2" marker-end="url(#perm-arrow)"/>`)

const steps = [
  {
    n: '1', title: '应用声明',
    lines: ['能力：模型 / 网络 / 进程', '存储；开放操作：对谁开放'],
  },
  {
    n: '2', title: '用户设置',
    lines: ['平台能力：长期授权', '每条操作：默认策略', '用户可覆盖'],
  },
  {
    n: '3', title: '调用时检查',
    lines: ['身份 / 声明 / 授权', '需要时确认'],
  },
  {
    n: '4', title: '结果',
    lines: ['允许 / 确认 / 拒绝', '拒绝也写入历史'],
  },
  {
    n: '5', title: '调用历史',
    lines: ['谁调用了什么', '结果与失败原因', '历史可能不完整'],
  },
]

const lanes = [
  {
    x: 40, w: 550, fill: '#fbfcfd', stroke: C.border,
    title: '平台能力', sub: '模型 · 网络 · 进程 · 存储',
    note: '声明 + 用户授权；缺一项就拒绝。', noteColor: C.ink3,
  },
  {
    x: 610, w: 550, fill: C.appTint, stroke: C.appBorder,
    title: '公开操作', sub: '会话 AI · 其他应用',
    note: '开放策略 + 用户覆盖；需要时逐次确认。', noteColor: C.ink3,
  },
]

// ---------------------------------------------------------------- canvas
push(`<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-labelledby="perm-title perm-desc" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', sans-serif">`)
push(`<title id="perm-title">权限与连接：一次调用要过什么</title>`)
push(`<desc id="perm-desc">应用先声明能力和开放操作，用户再给长期授权和操作策略；每次调用检查身份、声明和授权，需要时确认，结果写入基本调用历史。平台能力和公开操作是两条入口。</desc>`)
push(`<defs>
  <marker id="perm-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
    <path d="M0 0L10 5L0 10Z" fill="${C.accent}"/>
  </marker>
</defs>`)
rect(0, 0, W, H, { fill: '#ffffff' })

text(40, 40, '权限与连接', { size: 12, weight: 600, fill: C.accent })
text(40, 72, '一次调用要过什么', { size: 26, weight: 600 })
text(40, 100, '声明、授权、调用时检查和历史是四件不同的事。', { size: 14, fill: C.ink2 })

// ---------------------------------------------------------------- five steps
steps.forEach((step, index) => {
  const x = 40 + index * 230
  rect(x, 140, 200, 190, { r: 12, fill: C.panel, stroke: C.border })
  push(`<circle cx="${x + 22}" cy="${168}" r="11" fill="${C.accentSoft}"/>`)
  text(x + 22, 173, step.n, { size: 12, weight: 600, fill: C.accent, anchor: 'middle' })
  text(x + 42, 174, step.title, { size: 17, weight: 600 })
  step.lines.forEach((line, lineIndex) => text(x + 20, 212 + lineIndex * 26, line, { size: 13, fill: C.ink2 }))
  if (index < steps.length - 1) arrow(x + 204, 235, x + 226, 235)
})

// ---------------------------------------------------------------- two entrances
for (const lane of lanes) {
  rect(lane.x, 360, lane.w, 100, { r: 12, fill: lane.fill, stroke: lane.stroke })
  text(lane.x + 30, 394, lane.title, { size: 17, weight: 600 })
  text(lane.x + 30, 420, lane.sub, { size: 14, fill: C.ink2 })
  text(lane.x + 30, 444, lane.note, { size: 13, fill: lane.noteColor })
}

text(600, 520, '应用不能自己授权；页面上下文和业务参数都不能绕过检查。', { size: 14, fill: C.ink2, anchor: 'middle' })

push(`</svg>`)

export function renderPermissions() {
  return `${parts.join('\n')}\n`
}

/** The committed permission figure path. */
export function permissionsPath() {
  return OUTPUT
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const svg = renderPermissions()
  if (process.argv.includes('--check')) {
    const committed = readFileSync(OUTPUT, 'utf8')
    if (committed.replaceAll('\r\n', '\n') !== svg) {
      console.error('docs/assets/readme/permissions.svg is out of date — run: node scripts/readme-permissions.mjs')
      process.exitCode = 1
    } else {
      console.log('docs/assets/readme/permissions.svg is up to date')
    }
  } else {
    writeFileSync(OUTPUT, svg)
    console.log(`wrote ${OUTPUT}`)
  }
}
