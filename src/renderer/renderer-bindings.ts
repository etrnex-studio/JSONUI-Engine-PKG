/** Bedrock JSON UI 两趟属性绑定求值：支持零拷贝原型链作用域、property_bag 与跨控件 view 绑定。 */
import { isForbiddenKey, isRecord } from '../document/jsonc'
import type { PreviewStateData } from '../pack/preview-state'
import { evalCondition, evalExpression, pyTruthy } from '../templates'
import type { JsonUiRecord } from '../types'

const PROP_RE = /#[\w.]+/g
const TRANSIENT_VISIBLE_RE =
  /(tooltip|hover|popup|overlay|modal|toast|gamepad|touch|stack_splitting|item_lock|bundle_.*visible|progressive_select)/i

export type BindingScopeStore = WeakMap<JsonUiRecord, JsonUiRecord>

function propsInExpr(expr: string): string[] {
  return expr.match(PROP_RE) ?? []
}

function hasKey(scope: JsonUiRecord, key: string): boolean {
  return key in scope
}

function evalSourceValue(
  source: string,
  scope: JsonUiRecord
): { readonly ok: boolean; readonly val: unknown } {
  if (hasKey(scope, source)) return { ok: true, val: scope[source] }
  if (source.startsWith('(')) {
    const refs = propsInExpr(source)
    if (refs.every((p) => hasKey(scope, p))) {
      return { ok: true, val: evalExpression(source, scope) }
    }
  }
  return { ok: false, val: undefined }
}

function applyPassOneEntry(binding: JsonUiRecord, scope: JsonUiRecord): void {
  const source = binding['binding_name']
  const override = binding['binding_name_override']
  const name =
    typeof override === 'string' && override ? override : typeof source === 'string' ? source : ''
  if (!name || isForbiddenKey(name) || typeof source !== 'string') return
  const res = evalSourceValue(source, scope)
  if (res.ok) {
    scope[name] = res.val
  } else if (
    name === '#visible' &&
    !hasKey(scope, '#visible') &&
    TRANSIENT_VISIBLE_RE.test(source)
  ) {
    scope['#visible'] = false
  }
}

const baseProtoCache = new WeakMap<JsonUiRecord, JsonUiRecord>()

function baseBindingsProto(bindings: JsonUiRecord): JsonUiRecord {
  let proto = baseProtoCache.get(bindings)
  if (!proto) {
    proto = Object.create(null) as JsonUiRecord
    for (const [k, v] of Object.entries(bindings)) {
      if (!isForbiddenKey(k)) proto[k] = v
    }
    baseProtoCache.set(bindings, proto)
  }
  return proto
}

function copyBagEntries(bag: JsonUiRecord, proto: JsonUiRecord, scope: JsonUiRecord): void {
  for (const [k, v] of Object.entries(bag)) {
    if (!isForbiddenKey(k) && !hasKey(proto, k)) scope[k] = v
  }
}

function buildPassOneScope(control: JsonUiRecord, state: PreviewStateData): JsonUiRecord {
  const proto = baseBindingsProto(state.bindings)
  const bag = isRecord(control['property_bag']) ? control['property_bag'] : null
  const bindings = Array.isArray(control['bindings']) ? control['bindings'] : null
  if (!bag && (!bindings || bindings.length === 0)) return proto
  const scope = Object.create(proto) as JsonUiRecord
  if (bag) copyBagEntries(bag, proto, scope)
  for (const item of bindings ?? []) {
    if (isRecord(item) && item['binding_type'] !== 'view') applyPassOneEntry(item, scope)
  }
  return scope
}

export function evalControlBindings(
  control: JsonUiRecord,
  state: PreviewStateData,
  store?: BindingScopeStore
): JsonUiRecord {
  const existing = store?.get(control)
  if (existing) return existing
  const scope = buildPassOneScope(control, state)
  store?.set(control, scope)
  return scope
}

function applyViewBinding(
  binding: JsonUiRecord,
  ownScope: JsonUiRecord,
  lookup: {
    readonly siblings: ReadonlyMap<string, JsonUiRecord>
    readonly ancestors: ReadonlyMap<string, JsonUiRecord>
  }
): boolean {
  const source = binding['source_property_name']
  const target = binding['target_property_name']
  if (
    typeof source !== 'string' ||
    !source ||
    typeof target !== 'string' ||
    !target ||
    isForbiddenKey(target)
  ) {
    return false
  }
  const srcName =
    typeof binding['source_control_name'] === 'string' ? binding['source_control_name'] : ''
  let srcScope = ownScope
  if (srcName) {
    const siblingOnly = binding['resolve_sibling_scope'] === true
    const found =
      lookup.siblings.get(srcName) ?? (siblingOnly ? undefined : lookup.ancestors.get(srcName))
    if (!found) return false
    srcScope = Object.assign(Object.create(ownScope) as JsonUiRecord, found)
  }
  const res = evalSourceValue(source, srcScope)
  if (!res.ok) return false
  const prev = ownScope[target]
  ownScope[target] = res.val
  return prev !== res.val
}

function applyControlViewBindings(
  ctrl: JsonUiRecord,
  ownScope: JsonUiRecord,
  lookup: {
    readonly siblings: ReadonlyMap<string, JsonUiRecord>
    readonly ancestors: ReadonlyMap<string, JsonUiRecord>
  }
): boolean {
  const bindings = Array.isArray(ctrl['bindings']) ? ctrl['bindings'] : []
  let changed = false
  for (const item of bindings) {
    if (!isRecord(item) || item['binding_type'] !== 'view') continue
    if (applyViewBinding(item, ownScope, lookup)) changed = true
  }
  return changed
}

function runViewBindingRound(
  entries: ReadonlyArray<{ readonly ctrl: JsonUiRecord; readonly scope: JsonUiRecord }>,
  lookup: {
    readonly siblings: ReadonlyMap<string, JsonUiRecord>
    readonly ancestors: ReadonlyMap<string, JsonUiRecord>
  }
): boolean {
  let changed = false
  for (const entry of entries) {
    if (applyControlViewBindings(entry.ctrl, entry.scope, lookup)) changed = true
  }
  return changed
}

/** 对同一父级下全部子节点执行 Pass 1（局部+全局）与 Pass 2（跨控件 view 绑定不动点求解）。 */
export function resolveSiblingBindings(
  kids: ReadonlyArray<readonly [string, JsonUiRecord]>,
  opts: {
    readonly state: PreviewStateData
    readonly ancestors: ReadonlyMap<string, JsonUiRecord>
    readonly store: BindingScopeStore
  }
): Map<string, JsonUiRecord> {
  const siblings = new Map<string, JsonUiRecord>()
  const entries: Array<{ readonly ctrl: JsonUiRecord; readonly scope: JsonUiRecord }> = []
  let hasAnyViewBinding = false
  for (const [name, ctrl] of kids) {
    const scope = buildPassOneScope(ctrl, opts.state)
    entries.push({ ctrl, scope })
    siblings.set(name, scope)
    if (!hasAnyViewBinding && Array.isArray(ctrl['bindings'])) {
      hasAnyViewBinding = ctrl['bindings'].some((b) => isRecord(b) && b['binding_type'] === 'view')
    }
  }
  if (hasAnyViewBinding) {
    for (let round = 0; round < 3; round += 1) {
      if (!runViewBindingRound(entries, { siblings, ancestors: opts.ancestors })) break
    }
  }
  for (const entry of entries) opts.store.set(entry.ctrl, entry.scope)
  return siblings
}

function evalVisibleBinding(item: JsonUiRecord, scope: JsonUiRecord, current: boolean): boolean {
  const source = item['source_property_name']
  if (item['target_property_name'] !== '#visible' || typeof source !== 'string' || !source) {
    return current
  }
  if (item['binding_type'] === 'view' && hasKey(scope, '#visible')) {
    return pyTruthy(scope['#visible'])
  }
  return propsInExpr(source).every((name) => hasKey(scope, name))
    ? evalCondition(source, scope)
    : current
}

function applyVisibleBindings(
  bindings: unknown[] | null,
  scope: JsonUiRecord,
  initial: boolean
): boolean {
  let visible = initial
  if (!bindings) return visible
  for (const item of bindings) {
    if (isRecord(item)) visible = evalVisibleBinding(item, scope, visible)
  }
  return visible
}

export function isControlHidden(
  control: JsonUiRecord,
  state: PreviewStateData,
  store?: BindingScopeStore
): boolean {
  if (control['ignored'] === true) return true
  const bindings = Array.isArray(control['bindings']) ? control['bindings'] : null
  const hasDynamic = Boolean(bindings || isRecord(control['property_bag']) || store?.has(control))
  if (!hasDynamic) return !pyTruthy(control['visible'] ?? true)
  const scope = evalControlBindings(control, state, store)
  const initial = pyTruthy(scope['#visible'] ?? control['visible'] ?? true)
  return !applyVisibleBindings(bindings, scope, initial)
}
