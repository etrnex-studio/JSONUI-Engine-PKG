/** 模板来源元数据、继承链合并与数组 modifications 辅助。 */
import { isForbiddenKey, isRecord, splitControlKey } from '../document/jsonc'
import type { JsonUiRecord } from '../types'

const MAX_CLONE_DEPTH = 64
const MAX_ARRAY_LEN = 2048

export interface NodeOrigin {
  readonly ref: string
  readonly file: string | null
  readonly path: string
  readonly writable: boolean
}

export function qualifyBase(rawBase: string, namespace: string): string | null {
  const trimmed = rawBase.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('$')) return trimmed
  const normalized = trimmed.replace(':', '.')
  return !normalized.includes('.') ? `${namespace}.${normalized}` : normalized
}

export function cloneValue<T>(value: T, depth = 0): T {
  if (depth >= MAX_CLONE_DEPTH) return value
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ARRAY_LEN).map((item) => cloneValue(item, depth + 1)) as T
  }
  if (!isRecord(value)) return value
  const out: JsonUiRecord = {}
  for (const [k, v] of Object.entries(value)) {
    if (!isForbiddenKey(k)) out[k] = cloneValue(v, depth + 1)
  }
  return out as T
}

function qualifyKeyAndValue(
  rawKey: string,
  rawVal: unknown,
  ctx: { readonly namespace: string; readonly depth: number }
): readonly [string, unknown] {
  const [name, base] = splitControlKey(rawKey)
  const qBase = qualifyBase(base, ctx.namespace)
  const key = qBase ? `${name}@${qBase}` : rawKey
  const val =
    key === 'grid_item_template' && typeof rawVal === 'string'
      ? (qualifyBase(rawVal, ctx.namespace) ?? rawVal)
      : rawVal
  return [key, qualifyValue(val, ctx.namespace, ctx.depth)]
}

function qualifyControlArray(
  list: unknown[],
  namespace: string,
  opts: { readonly origin: NodeOrigin | null; readonly depth: number }
): unknown[] {
  if (opts.depth >= MAX_CLONE_DEPTH) return []
  return list.slice(0, MAX_ARRAY_LEN).map((entry) => {
    if (!isRecord(entry)) return qualifyValue(entry, namespace, opts.depth + 1)
    const out: JsonUiRecord = {}
    for (const [rawKey, rawVal] of Object.entries(entry)) {
      if (isForbiddenKey(rawKey)) continue
      const [name, base] = splitControlKey(rawKey)
      const qBase = qualifyBase(base, namespace)
      const key = qBase ? `${name}@${qBase}` : rawKey
      const childOrigin = opts.origin
        ? { ...opts.origin, path: `${opts.origin.path}/${name}` }
        : null
      out[key] = isRecord(rawVal)
        ? qualifyControlObject(rawVal, namespace, { origin: childOrigin, depth: opts.depth + 1 })
        : qualifyValue(rawVal, namespace, opts.depth + 1)
    }
    return out
  })
}

function qualifyValue(node: unknown, namespace: string, depth = 0): unknown {
  if (depth >= MAX_CLONE_DEPTH) return node
  if (Array.isArray(node)) {
    return node.slice(0, MAX_ARRAY_LEN).map((item) => qualifyValue(item, namespace, depth + 1))
  }
  if (!isRecord(node)) return cloneValue(node, depth)
  const out: JsonUiRecord = {}
  for (const [rawKey, rawVal] of Object.entries(node)) {
    if (isForbiddenKey(rawKey)) continue
    const [key, val] = qualifyKeyAndValue(rawKey, rawVal, { namespace, depth: depth + 1 })
    out[key] = val
  }
  return out
}

function qualifyModificationsArray(
  list: unknown[],
  namespace: string,
  opts: { readonly origin: NodeOrigin | null; readonly depth: number }
): unknown[] {
  if (opts.depth >= MAX_CLONE_DEPTH) return []
  return list.slice(0, MAX_ARRAY_LEN).map((entry) => {
    if (!isRecord(entry)) return qualifyValue(entry, namespace, opts.depth + 1)
    if (entry['array_name'] === 'controls' && Array.isArray(entry['value'])) {
      return {
        ...(qualifyValue(entry, namespace, opts.depth + 1) as JsonUiRecord),
        value: qualifyControlArray(entry['value'], namespace, {
          origin: opts.origin,
          depth: opts.depth + 1
        })
      }
    }
    return qualifyValue(entry, namespace, opts.depth + 1)
  })
}

export function qualifyControlObject(
  node: JsonUiRecord,
  namespace: string,
  opts: { readonly origin: NodeOrigin | null; readonly depth?: number }
): JsonUiRecord {
  const depth = opts.depth ?? 0
  if (depth >= MAX_CLONE_DEPTH) return {}
  const out: JsonUiRecord = {}
  const nextOpts = { origin: opts.origin, depth: depth + 1 }
  for (const [rawKey, rawVal] of Object.entries(node)) {
    if (isForbiddenKey(rawKey)) continue
    if (rawKey === 'controls' && Array.isArray(rawVal)) {
      out[rawKey] = qualifyControlArray(rawVal, namespace, nextOpts)
    } else if (rawKey === 'modifications' && Array.isArray(rawVal)) {
      out[rawKey] = qualifyModificationsArray(rawVal, namespace, nextOpts)
    } else {
      const [key, val] = qualifyKeyAndValue(rawKey, rawVal, { namespace, depth: depth + 1 })
      out[key] = val
    }
  }
  if (opts.origin) {
    out['_origRef'] = opts.origin.ref
    out['_origFile'] = opts.origin.file ?? ''
    out['_origPath'] = opts.origin.path
    out['_origWritable'] = opts.origin.writable
  }
  return out
}

export function mergeOriginOnResolve(
  baseDef: JsonUiRecord,
  overrides: JsonUiRecord | undefined,
  baseRef: string
): JsonUiRecord {
  if (!overrides) return baseDef
  const baseFile = String(baseDef['_origFile'] ?? '')
  const baseWritable = Boolean(baseDef['_origWritable'])
  const callerFile = String(overrides['_origFile'] ?? '')
  const callerWritable = Boolean(overrides['_origWritable'])
  const adoptBase = !callerWritable && baseWritable
  const out = mergeControlLayers(baseDef, cloneValue(overrides))
  out['_inheritedFrom'] = baseRef
  out['_templateFile'] = baseFile
  out['_templateWritable'] = baseWritable
  if (adoptBase) {
    out['_origRef'] = baseDef['_origRef']
    out['_origFile'] = baseFile
    out['_origPath'] = baseDef['_origPath']
    out['_origWritable'] = true
  } else if (callerFile) {
    out['_origRef'] = overrides['_origRef']
    out['_origFile'] = callerFile
    out['_origPath'] = overrides['_origPath']
    out['_origWritable'] = callerWritable
  }
  return out
}

function entryControlName(entry: unknown): string | null {
  if (!isRecord(entry)) return null
  const firstKey = Object.keys(entry)[0]
  return firstKey ? splitControlKey(firstKey)[0] : null
}

function applyIndexedMod(
  list: unknown[],
  op: string,
  target: { readonly idx: number; readonly vals: unknown[] }
): void {
  if (op === 'remove') list.splice(target.idx, 1)
  else if (op === 'replace') list.splice(target.idx, 1, ...target.vals)
  else if (op === 'insert_before') list.splice(target.idx, 0, ...target.vals)
  else if (op === 'insert_after') list.splice(target.idx + 1, 0, ...target.vals)
}

function applyOneMod(list: unknown[], mod: JsonUiRecord): void {
  const op = typeof mod['operation'] === 'string' ? mod['operation'] : ''
  const rawVals = Array.isArray(mod['value'])
    ? mod['value']
    : mod['value'] !== undefined
      ? [mod['value']]
      : []
  const room = Math.max(0, MAX_ARRAY_LEN - list.length)
  const vals = op === 'remove' ? [] : rawVals.slice(0, op === 'replace' ? room + 1 : room)
  if (op === 'insert_front') {
    list.unshift(...vals)
    return
  }
  if (op === 'insert_back') {
    list.push(...vals)
    return
  }
  const name =
    typeof mod['target_control'] === 'string'
      ? mod['target_control']
      : typeof mod['control_name'] === 'string'
        ? mod['control_name']
        : ''
  const idx = name ? list.findIndex((item) => entryControlName(item) === name) : -1
  if (idx >= 0) applyIndexedMod(list, op, { idx, vals })
}

export function applyArrayModifications(
  items: unknown[],
  modsRaw: unknown,
  arrayName: 'controls' | 'bindings'
): unknown[] {
  const baseList = items.slice(0, MAX_ARRAY_LEN)
  if (!Array.isArray(modsRaw) || modsRaw.length === 0) return baseList
  const list = [...baseList]
  for (const item of modsRaw.slice(0, MAX_ARRAY_LEN)) {
    if (isRecord(item) && item['array_name'] === arrayName) applyOneMod(list, item)
    if (list.length > MAX_ARRAY_LEN) list.length = MAX_ARRAY_LEN
  }
  return list
}

export function toVarList(raw: unknown): unknown[] {
  return Array.isArray(raw) ? raw : isRecord(raw) ? [raw] : []
}

function mergeSafeRecords(base: JsonUiRecord, top: JsonUiRecord): JsonUiRecord {
  const out: JsonUiRecord = {}
  for (const [k, v] of Object.entries(base)) {
    if (!isForbiddenKey(k)) out[k] = v
  }
  for (const [k, v] of Object.entries(top)) {
    if (!isForbiddenKey(k)) out[k] = v
  }
  return out
}

export function mergeControlLayers(base: JsonUiRecord, top: JsonUiRecord): JsonUiRecord {
  const out = mergeSafeRecords(base, top)
  if (isRecord(base['property_bag']) && isRecord(top['property_bag'])) {
    out['property_bag'] = mergeSafeRecords(base['property_bag'], top['property_bag'])
  }
  const baseVars = toVarList(base['variables'])
  const topVars = toVarList(top['variables'])
  if (baseVars.length > 0 && topVars.length > 0) {
    out['variables'] = [...baseVars, ...topVars].slice(0, MAX_ARRAY_LEN)
  }
  if (Array.isArray(base['modifications']) && Array.isArray(top['modifications'])) {
    out['modifications'] = [...base['modifications'], ...top['modifications']].slice(
      0,
      MAX_ARRAY_LEN
    )
  }
  return out
}

export function resolveTypeFromLookup(
  lookup: (
    ref: string
  ) => { readonly qualified: JsonUiRecord; readonly base: string | null } | undefined,
  startRef: string
): string | null {
  const seen = new Set<string>()
  let cur: string | null = startRef
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    const entry = lookup(cur)
    if (!entry) return null
    if (typeof entry.qualified['type'] === 'string' && entry.qualified['type']) {
      return entry.qualified['type']
    }
    cur = entry.base
  }
  return null
}

const KNOWN_BASE_SCREEN_REFS = new Set([
  'common.base_screen',
  'common.inventory_screen_common',
  'common.inventory_screen',
  'common.fullscreen_modal_screen'
])

export function isBaseScreenRefName(ref: string): boolean {
  const lower = ref.trim().toLowerCase()
  return (
    lower === 'base_screen' || lower.endsWith('.base_screen') || KNOWN_BASE_SCREEN_REFS.has(lower)
  )
}

export function inheritsBaseScreenFromLookup(
  lookup: (
    ref: string
  ) => { readonly qualified: JsonUiRecord; readonly base: string | null } | undefined,
  startRef: string
): boolean {
  const seen = new Set<string>()
  let cur: string | null = startRef
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    const entry = lookup(cur)
    const base = entry?.base ?? null
    if (!base) return false
    if (isBaseScreenRefName(base)) return true
    cur = base
  }
  return false
}
