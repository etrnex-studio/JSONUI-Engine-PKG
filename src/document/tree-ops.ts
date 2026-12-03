/** JSON UI 文档树类型推断、节点定位、modifications 读写与基类画布规则。 */
import { toControlKind } from '../renderer/layout-math'
import { isBaseScreenRefName } from '../templates/template-origin'
import type { ControlKind, JsonUiRecord } from '../types'
import {
  blockEnd,
  formatIndentedJson,
  isForbiddenKey,
  isRecord,
  lineIndent,
  parseJsonc,
  patchObjectProperty,
  scanArrayElements,
  scanObjectProperties,
  skipTrivia,
  splitControlKey
} from './jsonc'

export function isBaseScreenExtends(extendsRef: string): boolean {
  return isBaseScreenRefName(extendsRef)
}

export function rootObjStartOf(text: string): number {
  const rootObj = skipTrivia(text, text.startsWith('\uFEFF') ? 1 : 0)
  if (text[rootObj] !== '{') throw new Error('JSON UI 文档根节点必须是对象')
  return rootObj
}

export function nextBaseScreenKey(key: string, inherit: boolean): string {
  const [name, ext] = splitControlKey(key)
  if (inherit) return isBaseScreenExtends(ext) ? key : `${name}@common.base_screen`
  return isBaseScreenExtends(ext) ? name : key
}

const EXTENDS_KIND_RULES: ReadonlyArray<readonly [RegExp, ControlKind]> = [
  [/(?:^|\.)(?:base_screen|screen)$/, 'screen'],
  [/stack_panel/, 'stack_panel'],
  [/input_panel/, 'input_panel'],
  [/edit_box/, 'edit_box'],
  [/slider/, 'slider'],
  [/toggle/, 'toggle'],
  [/button/, 'button'],
  [/scrolling_panel|scroll_view/, 'scroll_view'],
  [/selection_wheel/, 'selection_wheel'],
  [/(?:^|\.)grid$/, 'grid']
]

export function inferControlKind(control: JsonUiRecord, extendsRef: string): ControlKind {
  if (control['type'] !== undefined) return toControlKind(control['type'])
  const lower = extendsRef.trim().toLowerCase()
  if (!lower) return 'panel'
  const matched = EXTENDS_KIND_RULES.find(([re]) => re.test(lower))
  return matched ? matched[1] : 'panel'
}

function collectModChildEntries(mods: unknown, out: JsonUiRecord[]): void {
  if (!Array.isArray(mods)) return
  for (const mod of mods) {
    if (!isRecord(mod) || mod['array_name'] !== 'controls' || !Array.isArray(mod['value'])) {
      continue
    }
    for (const item of mod['value']) {
      if (isRecord(item)) out.push(item)
    }
  }
}

export function collectOwnChildEntries(control: JsonUiRecord): JsonUiRecord[] {
  const out: JsonUiRecord[] = []
  if (Array.isArray(control['controls'])) {
    for (const item of control['controls']) {
      if (isRecord(item)) out.push(item)
    }
  }
  collectModChildEntries(control['modifications'], out)
  return out
}

function appendToJsonArray(text: string, arrStart: number, entry: unknown): string {
  const arrEnd = blockEnd(text, arrStart)
  const items = scanArrayElements(text, arrStart)
  const baseIndent = lineIndent(text, arrStart)
  const itemIndent = items[0] ? lineIndent(text, items[0].start) : `${baseIndent}  `
  const formatted = `${itemIndent}${formatIndentedJson(entry, itemIndent)}`
  const last = items.at(-1)
  if (!last) {
    return `${text.slice(0, arrStart + 1)}\n${formatted}\n${baseIndent}${text.slice(arrEnd - 1)}`
  }
  const after = skipTrivia(text, last.end)
  const hasComma = text[after] === ','
  const insertAt = hasComma ? after + 1 : last.end
  return `${text.slice(0, insertAt)}${hasComma ? '' : ','}\n${formatted}${text.slice(insertAt)}`
}

function appendControlViaModifications(
  text: string,
  parentObjStart: number,
  entry: JsonUiRecord
): string {
  const modsProp = scanObjectProperties(text, parentObjStart).find((p) => p.key === 'modifications')
  const newMod = { array_name: 'controls', operation: 'insert_back', value: [entry] }
  if (!modsProp || text[modsProp.valueStart] !== '[') {
    return patchObjectProperty({
      text,
      objStart: parentObjStart,
      key: 'modifications',
      value: [newMod]
    })
  }
  for (const elem of scanArrayElements(text, modsProp.valueStart)) {
    if (text[elem.start] !== '{') continue
    const parsed = parseJsonc(text.slice(elem.start, elem.end))
    if (
      isRecord(parsed) &&
      parsed['array_name'] === 'controls' &&
      parsed['operation'] === 'insert_back' &&
      Array.isArray(parsed['value'])
    ) {
      const valProp = scanObjectProperties(text, elem.start).find((p) => p.key === 'value')
      if (valProp && text[valProp.valueStart] === '[') {
        return appendToJsonArray(text, valProp.valueStart, entry)
      }
    }
  }
  return appendToJsonArray(text, modsProp.valueStart, newMod)
}

export function uniqueTopLevelName(doc: JsonUiRecord, preferred: string, fallback: string): string {
  const taken = new Set<string>()
  for (const k of Object.keys(doc)) {
    if (k !== 'namespace') taken.add(splitControlKey(k)[0])
  }
  if (!taken.has(preferred)) return preferred
  if (!taken.has(fallback)) return fallback
  let n = 1
  while (taken.has(`${fallback}_${n}`)) n += 1
  return `${fallback}_${n}`
}

export function documentHasTopLevelScreen(doc: JsonUiRecord): boolean {
  for (const [key, val] of Object.entries(doc)) {
    if (key === 'namespace' || !isRecord(val) || Object.hasOwn(val, 'anim_type')) continue
    const [, ext] = splitControlKey(key)
    if (inferControlKind(val, ext) === 'screen') return true
  }
  return false
}

function resolveSameFileContentName(
  rawRef: unknown,
  doc: JsonUiRecord,
  namespace: string
): string | null {
  if (typeof rawRef !== 'string' || !rawRef.trim()) return null
  const trimmed = rawRef.trim()
  let local = trimmed
  if (trimmed.includes('.')) {
    const dot = trimmed.indexOf('.')
    const refNs = trimmed.slice(0, dot)
    if (namespace && refNs !== namespace) return null
    local = trimmed.slice(dot + 1)
  }
  for (const [k, v] of Object.entries(doc)) {
    if (k !== 'namespace' && isRecord(v) && splitControlKey(k)[0] === local) return local
  }
  return null
}

export function baseScreenContentTarget(text: string, parent: LocatedNode): string | null {
  const [, parentExt] = splitControlKey(parent.key)
  if (!isBaseScreenExtends(parentExt)) return null
  const rawDoc = parseJsonc(text)
  const rawParent = parseJsonc(text.slice(parent.objStart, parent.objEnd))
  if (!isRecord(rawDoc) || !isRecord(rawParent)) return null
  const ns = typeof rawDoc['namespace'] === 'string' ? rawDoc['namespace'] : ''
  return resolveSameFileContentName(rawParent['$screen_content'], rawDoc, ns)
}

export function maybeWireRootPanel(text: string, objStart: number): string {
  const rawDoc = parseJsonc(text)
  if (!isRecord(rawDoc) || !resolveSameFileContentName('root_panel', rawDoc, '')) return text
  const ns = typeof rawDoc['namespace'] === 'string' ? rawDoc['namespace'] : ''
  return patchObjectProperty({
    text,
    objStart,
    key: '$screen_content',
    value: ns ? `${ns}.root_panel` : 'root_panel'
  })
}

export function sanitizeControlObject(obj: JsonUiRecord): JsonUiRecord {
  const out: JsonUiRecord = {}
  for (const [k, v] of Object.entries(obj)) {
    if (!isForbiddenKey(k)) out[k] = v
  }
  return out
}

export function nudgeControlOffset(obj: JsonUiRecord): JsonUiRecord {
  const copy = sanitizeControlObject(obj)
  if (Array.isArray(copy['offset']) && copy['offset'].length === 2) {
    const ox = Number(copy['offset'][0])
    const oy = Number(copy['offset'][1])
    if (Number.isFinite(ox) && Number.isFinite(oy)) copy['offset'] = [ox + 8, oy + 8]
  }
  return copy
}

function collectControlsArrayStarts(text: string, parentObjStart: number): number[] {
  const starts: number[] = []
  const props = scanObjectProperties(text, parentObjStart)
  const controlsProp = props.find((p) => p.key === 'controls')
  if (controlsProp && text[controlsProp.valueStart] === '[') starts.push(controlsProp.valueStart)
  const modsProp = props.find((p) => p.key === 'modifications')
  if (!modsProp || text[modsProp.valueStart] !== '[') return starts
  for (const elem of scanArrayElements(text, modsProp.valueStart)) {
    if (text[elem.start] !== '{') continue
    const parsed = parseJsonc(text.slice(elem.start, elem.end))
    if (!isRecord(parsed) || parsed['array_name'] !== 'controls') continue
    const valProp = scanObjectProperties(text, elem.start).find((p) => p.key === 'value')
    if (valProp && text[valProp.valueStart] === '[') starts.push(valProp.valueStart)
  }
  return starts
}

export interface LocatedNode {
  readonly key: string
  readonly keyStart: number
  readonly keyEnd: number
  readonly objStart: number
  readonly objEnd: number
  readonly arrayEntryStart: number | null
  readonly arrayEntryEnd: number | null
}

function locateChildInControls(
  text: string,
  parentObjStart: number,
  name: string
): LocatedNode | null {
  for (const arrStart of collectControlsArrayStarts(text, parentObjStart)) {
    for (const elem of scanArrayElements(text, arrStart)) {
      if (text[elem.start] !== '{') continue
      const match = scanObjectProperties(text, elem.start).find(
        (p) => splitControlKey(p.key)[0] === name
      )
      if (match && text[match.valueStart] === '{') {
        return {
          key: match.key,
          keyStart: match.keyStart,
          keyEnd: match.keyEnd,
          objStart: match.valueStart,
          objEnd: match.valueEnd,
          arrayEntryStart: elem.start,
          arrayEntryEnd: elem.end
        }
      }
    }
  }
  return null
}

export function locateByPath(text: string, targetPath: string): LocatedNode | null {
  const segments = targetPath.split('/').filter(Boolean)
  if (!segments.length) return null
  const rootObj = skipTrivia(text, text.startsWith('\uFEFF') ? 1 : 0)
  if (text[rootObj] !== '{') return null
  const first = scanObjectProperties(text, rootObj).find(
    (p) => splitControlKey(p.key)[0] === segments[0]
  )
  if (!first || text[first.valueStart] !== '{') return null
  let current: LocatedNode = {
    key: first.key,
    keyStart: first.keyStart,
    keyEnd: first.keyEnd,
    objStart: first.valueStart,
    objEnd: first.valueEnd,
    arrayEntryStart: null,
    arrayEntryEnd: null
  }
  for (const seg of segments.slice(1)) {
    const next = locateChildInControls(text, current.objStart, seg)
    if (!next) return null
    current = next
  }
  return current
}

export function uniqueChildName(parentObjText: string, base: string): string {
  const parsed = parseJsonc(parentObjText)
  const taken = new Set<string>()
  const entries = isRecord(parsed) ? collectOwnChildEntries(parsed) : []
  for (const item of entries) {
    for (const k of Object.keys(item)) taken.add(splitControlKey(k)[0])
  }
  if (!taken.has(base)) return base
  let n = 1
  while (taken.has(`${base}_${n}`)) n += 1
  return `${base}_${n}`
}

export function insertControlEntryAt(opts: {
  readonly text: string
  readonly parent: LocatedNode
  readonly entry: JsonUiRecord
  readonly index?: number
}): string {
  const { text, parent, entry, index } = opts
  const controlsProp = scanObjectProperties(text, parent.objStart).find((p) => p.key === 'controls')
  if (controlsProp && text[controlsProp.valueStart] === '[') {
    if (index === undefined) return appendToJsonArray(text, controlsProp.valueStart, entry)
    return insertIntoJsonArray({ text, arrStart: controlsProp.valueStart, entry, rawIndex: index })
  }
  const [, ext] = splitControlKey(parent.key)
  if (ext) return appendControlViaModifications(text, parent.objStart, entry)
  return patchObjectProperty({ text, objStart: parent.objStart, key: 'controls', value: [entry] })
}

function insertIntoJsonArray(opts: {
  readonly text: string
  readonly arrStart: number
  readonly entry: unknown
  readonly rawIndex: number
}): string {
  const { text, arrStart, entry, rawIndex } = opts
  const items = scanArrayElements(text, arrStart)
  const clamped = Math.max(0, Math.min(rawIndex, items.length))
  const target = items[clamped]
  if (!target) return appendToJsonArray(text, arrStart, entry)
  const itemIndent = lineIndent(text, target.start)
  const formatted = `${formatIndentedJson(entry, itemIndent)},\n${itemIndent}`
  return `${text.slice(0, target.start)}${formatted}${text.slice(target.start)}`
}

export function findChildIndexInParent(
  text: string,
  parentPath: string,
  childName: string
): number {
  const parent = locateByPath(text, parentPath)
  if (!parent) return -1
  const raw = parseJsonc(text.slice(parent.objStart, parent.objEnd))
  if (!isRecord(raw) || !Array.isArray(raw['controls'])) return -1
  return raw['controls'].findIndex(
    (item) => isRecord(item) && Object.keys(item).some((k) => splitControlKey(k)[0] === childName)
  )
}

export function appendControlEntry(text: string, parent: LocatedNode, entry: JsonUiRecord): string {
  return insertControlEntryAt({ text, parent, entry })
}
