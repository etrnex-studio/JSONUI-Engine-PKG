/** 宽松 JSONC 解析与 Span 定位工具，支持按位置局部改写并保留注释、键序与缩进。 */
import type { JsonUiRecord } from '../types'

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export const isForbiddenKey = (key: string): boolean => FORBIDDEN_KEYS.has(key)

export const isRecord = (v: unknown): v is JsonUiRecord =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

export const splitControlKey = (key: string): readonly [string, string] => {
  const at = key.indexOf('@')
  return at < 0 ? [key, ''] : [key.slice(0, at), key.slice(at + 1)]
}

/** 跳过字符串字面量，返回闭合引号后的下标。 */
function stringEnd(text: string, start: number): number {
  let i = start + 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\\') i += 2
    else if (ch === '"') return i + 1
    else i += 1
  }
  return text.length
}

/** 跳过单行或多行注释，返回注释结束后的下标。 */
function commentEnd(text: string, start: number): number {
  const next = text[start + 1]
  if (next === '/') {
    const end = text.indexOf('\n', start + 2)
    return end < 0 ? text.length : end + 1
  }
  if (next === '*') {
    const end = text.indexOf('*/', start + 2)
    return end < 0 ? text.length : end + 2
  }
  return start
}

function safeReviver(key: string, value: unknown): unknown {
  return FORBIDDEN_KEYS.has(key) ? undefined : value
}

/** 解析带注释和尾随逗号的 JSONC 文本，并剔除原型污染键。 */
export function parseJsonc(raw: string): unknown {
  const clean = raw.replace(/^\uFEFF/, '')
  try {
    return JSON.parse(clean, safeReviver)
  } catch {
    const noComments = clean.replace(
      /"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g,
      (token) => (token.startsWith('"') ? token : '')
    )
    const strict = noComments.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, (token) =>
      token.startsWith('"') ? token : ''
    )
    return JSON.parse(strict, safeReviver)
  }
}

export function skipTrivia(text: string, from: number): number {
  let i = from
  while (i < text.length) {
    const ch = text[i] ?? ''
    if (/\s/.test(ch)) i += 1
    else if (ch === '/' && commentEnd(text, i) > i) i = commentEnd(text, i)
    else break
  }
  return i
}

export function blockEnd(text: string, start: number): number {
  let depth = 0
  let i = start
  while (i < text.length) {
    const ch = text[i]
    if (ch === '"') i = stringEnd(text, i)
    else if (ch === '/' && commentEnd(text, i) > i) i = commentEnd(text, i)
    else {
      if (ch === '[' || ch === '{') depth += 1
      if (ch === ']' || ch === '}') depth -= 1
      i += 1
      if (depth === 0) return i
    }
  }
  return text.length
}

function isScalarDelimiter(ch: string): boolean {
  return ch === ',' || ch === '}' || ch === ']' || ch === '/' || /\s/.test(ch)
}

function valueEnd(text: string, start: number): number {
  const ch = text[start]
  if (ch === '[' || ch === '{') return blockEnd(text, start)
  if (ch === '"') return stringEnd(text, start)
  let i = start
  while (i < text.length) {
    const cur = text[i] ?? ''
    if (isScalarDelimiter(cur)) break
    i += 1
  }
  return i
}

export function lineIndent(text: string, at: number): string {
  const lineStart = text.lastIndexOf('\n', Math.max(0, at - 1)) + 1
  let end = lineStart
  while (end < text.length && (text[end] === ' ' || text[end] === '\t')) end += 1
  return text.slice(lineStart, end)
}

export interface ObjectPropertySpan {
  readonly key: string
  readonly keyStart: number
  readonly keyEnd: number
  readonly valueStart: number
  readonly valueEnd: number
}

function parseKeyToken(text: string, start: number, end: number): string | null {
  if (end <= start + 1 || text[end - 1] !== '"') return null
  try {
    const parsed = JSON.parse(text.slice(start, end)) as unknown
    return typeof parsed === 'string' ? parsed : null
  } catch {
    return null
  }
}

/** 列出从 objStart（'{'）开始的直接属性区间。 */
export function scanObjectProperties(text: string, objStart: number): ObjectPropertySpan[] {
  const end = blockEnd(text, objStart)
  const props: ObjectPropertySpan[] = []
  let i = skipTrivia(text, objStart + 1)
  while (i < end - 1) {
    if (text[i] === ',') {
      i = skipTrivia(text, i + 1)
      continue
    }
    if (text[i] !== '"') break
    const kEnd = stringEnd(text, i)
    const key = parseKeyToken(text, i, kEnd)
    if (key === null) break
    const colon = skipTrivia(text, kEnd)
    if (text[colon] !== ':') break
    const vStart = skipTrivia(text, colon + 1)
    const vEnd = valueEnd(text, vStart)
    props.push({ key, keyStart: i, keyEnd: kEnd, valueStart: vStart, valueEnd: vEnd })
    i = skipTrivia(text, vEnd)
  }
  return props
}

/** 列出从 arrStart（'['）开始的直接元素区间。 */
export function scanArrayElements(
  text: string,
  arrStart: number
): Array<{ readonly start: number; readonly end: number }> {
  const end = blockEnd(text, arrStart)
  const items: Array<{ readonly start: number; readonly end: number }> = []
  let i = skipTrivia(text, arrStart + 1)
  while (i < end - 1) {
    if (text[i] === ',') {
      i = skipTrivia(text, i + 1)
      continue
    }
    const vEnd = valueEnd(text, i)
    if (vEnd <= i) break
    items.push({ start: i, end: vEnd })
    i = skipTrivia(text, vEnd)
  }
  return items
}

export function formatIndentedJson(value: unknown, indent: string): string {
  const raw = JSON.stringify(value, null, 2)
  return raw.replace(/\n/g, `\n${indent}`)
}

function ownLineCutIndex(text: string, start: number): number {
  const nl = text.lastIndexOf('\n', start - 1)
  if (nl < 0) return -1
  for (let i = nl + 1; i < start; i += 1) {
    if (text[i] !== ' ' && text[i] !== '\t') return -1
  }
  return nl > 0 && text[nl - 1] === '\r' ? nl - 1 : nl
}

function isRestOfLineBlank(text: string, from: number): boolean {
  let i = from
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\n') return true
    if (ch !== ' ' && ch !== '\t' && ch !== '\r') return false
    i += 1
  }
  return true
}

function removeWithTrailingComma(
  text: string,
  span: { readonly start: number; readonly commaAt: number; readonly lineCut: number }
): string {
  if (span.lineCut >= 0 && isRestOfLineBlank(text, span.commaAt + 1)) {
    return text.slice(0, span.lineCut) + text.slice(span.commaAt + 1)
  }
  let next = span.commaAt + 1
  while (next < text.length && (text[next] === ' ' || text[next] === '\t')) next += 1
  return text.slice(0, span.start) + text.slice(next)
}

/** 按 Span 移除属性或数组项及其相邻逗号，兼容多行与单行压缩 JSON。 */
export function removeSpanWithComma(text: string, start: number, end: number): string {
  const after = skipTrivia(text, end)
  const lineCut = ownLineCutIndex(text, start)
  if (text[after] === ',') return removeWithTrailingComma(text, { start, commaAt: after, lineCut })
  let before = start - 1
  while (before >= 0 && /\s/.test(text[before] ?? '')) before -= 1
  if (text[before] === ',') return text.slice(0, before) + text.slice(end)
  if (lineCut >= 0 && isRestOfLineBlank(text, end)) {
    return text.slice(0, lineCut) + text.slice(end)
  }
  return text.slice(0, start) + text.slice(end)
}

/** 按 Span 移除对象中的指定属性，若不存在则原样返回。 */
export function removeObjectProperty(options: {
  readonly text: string
  readonly objStart: number
  readonly key: string
}): string {
  const { text, objStart, key } = options
  const existing = scanObjectProperties(text, objStart).find((p) => p.key === key)
  if (!existing) return text
  return removeSpanWithComma(text, existing.keyStart, existing.valueEnd)
}

/** 在对象文本的给定位置按 Span 替换、插入或删除属性，保留其余注释与键序。 */
export function patchObjectProperty(options: {
  readonly text: string
  readonly objStart: number
  readonly key: string
  readonly value: unknown
}): string {
  const { text, objStart, key, value } = options
  if (value === undefined) return removeObjectProperty({ text, objStart, key })
  const props = scanObjectProperties(text, objStart)
  const existing = props.find((p) => p.key === key)
  if (existing) {
    const indent = lineIndent(text, existing.keyStart)
    const formatted = formatIndentedJson(value, indent)
    return text.slice(0, existing.valueStart) + formatted + text.slice(existing.valueEnd)
  }
  const objEnd = blockEnd(text, objStart)
  const baseIndent = lineIndent(text, objStart)
  const propIndent = props[0] ? lineIndent(text, props[0].keyStart) : `${baseIndent}  `
  const formatted = formatIndentedJson(value, propIndent)
  const entry = `${propIndent}${JSON.stringify(key)}: ${formatted}`
  const last = props.at(-1)
  if (!last) {
    return `${text.slice(0, objStart + 1)}\n${entry}\n${baseIndent}${text.slice(objEnd - 1)}`
  }
  const afterLast = skipTrivia(text, last.valueEnd)
  const hasComma = text[afterLast] === ','
  const insertAt = hasComma ? afterLast + 1 : last.valueEnd
  const prefix = hasComma ? '' : ','
  return `${text.slice(0, insertAt)}${prefix}\n${entry}${text.slice(insertAt)}`
}
