/** Bedrock JSON UI 控件尺寸度量：支持 %sm 兄弟最大、%x/%y 自轴依赖与网格/栈面板内容度量。 */
import { isRecord } from '../document/jsonc'
import type { JsonUiRecord } from '../types'
import { evalAxis, toControlKind, type AxisInput } from './layout-math'
import { evalControlBindings, isControlHidden } from './renderer-bindings'
import { resolveControlText, resolveLabelFontScale, type LayoutContext } from './renderer-labels'

const MAX_GRID_ITEMS = 200
const AXIS_ZERO = { content: 0, contentMax: 0, selfW: 0, selfH: 0, siblingMax: 0, defaultValue: 0 }

export function axisPx(
  value: unknown,
  parent: number,
  extra?: Partial<Omit<AxisInput, 'value' | 'parent'>>
): number {
  return evalAxis({ ...AXIS_ZERO, ...extra, value, parent })
}

const hasUnit = (value: unknown, unit: string): boolean =>
  typeof value === 'string' && value.includes(unit)

export function sizePairOf(control: JsonUiRecord): readonly [unknown, unknown] {
  const raw = control['size']
  if (Array.isArray(raw) && raw.length === 2) return [raw[0], raw[1]]
  if (
    control['type'] === 'grid' &&
    (control['grid_rescaling_type'] ?? 'none') === 'none' &&
    isRecord(control['_grid_item'])
  ) {
    return ['default', 'default']
  }
  return control['type'] === 'label' ? ['default', 'default'] : ['100%', '100%']
}

function skippedStateNames(control: JsonUiRecord): Set<string> {
  const def = control['default_control']
  const set = new Set<string>()
  for (const key of ['hover_control', 'pressed_control', 'locked_control']) {
    const v = control[key]
    if (typeof v === 'string' && v && v !== def) set.add(v)
  }
  return set
}

export function directChildren(control: JsonUiRecord): Array<readonly [string, JsonUiRecord]> {
  const out: Array<readonly [string, JsonUiRecord]> = []
  const skip = skippedStateNames(control)
  const list = Array.isArray(control['controls']) ? control['controls'] : []
  for (const item of list) {
    if (!isRecord(item)) continue
    for (const [name, child] of Object.entries(item)) {
      if (isRecord(child) && !skip.has(name)) out.push([name, child])
    }
  }
  return out
}

function clampGridAxis(raw: unknown, fallback = 1): number {
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.max(1, Math.min(MAX_GRID_ITEMS, Math.trunc(n)))
}

export function resolveGridDims(
  control: JsonUiRecord,
  parentSize: readonly [number, number],
  ctx: LayoutContext
): readonly [number, number, number] {
  const dimBind = control['grid_dimension_binding']
  const rawDims =
    typeof dimBind === 'string' && Object.hasOwn(ctx.state.bindings, dimBind)
      ? ctx.state.bindings[dimBind]
      : control['grid_dimensions']
  if (control['grid_rescaling_type'] === 'horizontal' && isRecord(control['_grid_item'])) {
    const [cw] = measureControl(control['_grid_item'] as JsonUiRecord, { parentSize }, ctx)
    const avail = axisPx(sizePairOf(control)[0], parentSize[0])
    const cols = cw > 0 && Number.isFinite(avail) ? clampGridAxis(Math.floor(avail / cw), 1) : 1
    const props = evalControlBindings(control, ctx.state, ctx.bindingScopes)
    const rawMax = Number(props['#maximum_grid_items'] ?? control['maximum_grid_items'] ?? cols)
    const count = Number.isFinite(rawMax)
      ? Math.max(0, Math.min(MAX_GRID_ITEMS, Math.trunc(rawMax)))
      : cols
    return [cols, Math.max(1, Math.ceil(count / cols)), count]
  }
  const arr = Array.isArray(rawDims) && rawDims.length === 2 ? rawDims : [1, 1]
  const cols = clampGridAxis(arr[0], 1)
  const rows = clampGridAxis(arr[1], 1)
  return [cols, rows, Math.min(cols * rows, MAX_GRID_ITEMS)]
}

export interface MeasureSpec {
  readonly parentSize: readonly [number, number]
  readonly siblings?: readonly JsonUiRecord[]
}

function siblingMaxOf(
  control: JsonUiRecord,
  spec: MeasureSpec,
  ctx: LayoutContext
): readonly [number, number] {
  const [sx, sy] = sizePairOf(control)
  if (!spec.siblings || (!hasUnit(sx, '%sm') && !hasUnit(sy, '%sm'))) return [0, 0]
  let maxX = 0
  let maxY = 0
  for (const sib of spec.siblings) {
    if (sib === control || isControlHidden(sib, ctx.state, ctx.bindingScopes)) continue
    const [ssx, ssy] = sizePairOf(sib)
    if (hasUnit(ssx, '%sm') && hasUnit(ssy, '%sm')) continue
    const [w, h] = measureControl(sib, { parentSize: spec.parentSize }, ctx)
    if (!hasUnit(ssx, '%sm')) maxX = Math.max(maxX, w)
    if (!hasUnit(ssy, '%sm')) maxY = Math.max(maxY, h)
  }
  return [maxX, maxY]
}

function needsContentMeasure(control: JsonUiRecord): boolean {
  const [sx, sy] = sizePairOf(control)
  return (
    hasUnit(sx, '%c') ||
    hasUnit(sy, '%c') ||
    (control['type'] === 'stack_panel' && (sx === 'default' || sy === 'default'))
  )
}

function measureContent(
  control: JsonUiRecord,
  parentSize: readonly [number, number],
  ctx: LayoutContext
): readonly [number, number, number, number] {
  if (control['type'] === 'grid' && isRecord(control['_grid_item'])) {
    const [cols, rows] = resolveGridDims(control, parentSize, ctx)
    const [cw, ch] = measureControl(control['_grid_item'] as JsonUiRecord, { parentSize }, ctx)
    return [cw * cols, ch * rows, cw, ch]
  }
  if (!needsContentMeasure(control)) return [0, 0, 0, 0]
  let cw = 0
  let ch = 0
  let maxW = 0
  let maxH = 0
  const vertical = control['type'] === 'stack_panel' && control['orientation'] === 'vertical'
  const horizontal = control['type'] === 'stack_panel' && !vertical
  for (const [, child] of directChildren(control)) {
    if (isControlHidden(child, ctx.state, ctx.bindingScopes)) continue
    const [w, h] = measureControl(child, { parentSize }, ctx)
    maxW = Math.max(maxW, w)
    maxH = Math.max(maxH, h)
    cw = horizontal ? cw + w : Math.max(cw, w)
    ch = vertical ? ch + h : Math.max(ch, h)
  }
  return [cw, ch, maxW, maxH]
}

function measureLabelDefault(
  control: JsonUiRecord,
  maxWidth: number,
  ctx: LayoutContext
): readonly [number, number] {
  const text = resolveControlText(control, ctx, true)
  if (text === null) return [0, 0]
  const measured = ctx.fonts.measureLabel({
    text,
    fontType: String(control['font_type'] || 'default'),
    fontScale: resolveLabelFontScale(control),
    maxWidth,
    linePadding: Number(control['line_padding'] ?? 0) || 0
  })
  return [measured.width, measured.height]
}

function defaultSizeOf(
  control: JsonUiRecord,
  dims: { readonly parent: readonly [number, number]; readonly content: readonly [number, number] },
  ctx: LayoutContext
): readonly [number, number] {
  const kind = toControlKind(control['type'])
  if (kind === 'label') return measureLabelDefault(control, 0, ctx)
  if (kind === 'grid') return dims.content
  if (kind === 'stack_panel') {
    const vertical = control['orientation'] === 'vertical'
    return [
      vertical ? dims.parent[0] : dims.content[0],
      vertical ? dims.content[1] : dims.parent[1]
    ]
  }
  return dims.parent
}

function clampMinMax(
  control: JsonUiRecord,
  size: readonly [number, number],
  parentSize: readonly [number, number]
): readonly [number, number] {
  let [w, h] = size
  const min = control['min_size']
  if (Array.isArray(min) && min.length === 2) {
    w = Math.max(
      w,
      axisPx(min[0], parentSize[0], { content: w, contentMax: w, selfW: w, selfH: h })
    )
    h = Math.max(
      h,
      axisPx(min[1], parentSize[1], { content: h, contentMax: h, selfW: w, selfH: h })
    )
  }
  const max = control['max_size']
  if (Array.isArray(max) && max.length === 2) {
    const mw = axisPx(max[0], parentSize[0], {
      content: w,
      contentMax: w,
      selfW: w,
      selfH: h,
      defaultValue: w
    })
    const mh = axisPx(max[1], parentSize[1], {
      content: h,
      contentMax: h,
      selfW: w,
      selfH: h,
      defaultValue: h
    })
    if (mw > 0) w = Math.min(w, mw)
    if (mh > 0) h = Math.min(h, mh)
  }
  return [w, h]
}

function cacheMeasure(
  ctx: LayoutContext,
  control: JsonUiRecord,
  entry: { readonly key: string; readonly value: readonly [number, number] }
): readonly [number, number] {
  let perControl = ctx.measureCache.get(control)
  if (!perControl) {
    perControl = new Map()
    ctx.measureCache.set(control, perControl)
  }
  perControl.set(entry.key, entry.value)
  return entry.value
}

function finalizeMeasuredSize(
  control: JsonUiRecord,
  dims: {
    readonly raw: readonly [number, number]
    readonly pair: readonly [unknown, unknown]
    readonly parentSize: readonly [number, number]
  },
  ctx: LayoutContext
): readonly [number, number] {
  const [w, rawH] = dims.raw
  let h = rawH
  const [sx, sy] = dims.pair
  const isLabel = toControlKind(control['type']) === 'label'
  if (isLabel && sy === 'default' && sx !== 'default' && w > 0) {
    h = measureLabelDefault(control, w, ctx)[1]
  }
  const clamped = clampMinMax(control, [w, h], dims.parentSize)
  if (isLabel && sy === 'default' && sx === 'default' && clamped[0] > 0 && clamped[0] < w - 0.1) {
    const wrappedH = measureLabelDefault(control, clamped[0], ctx)[1]
    return clampMinMax(control, [clamped[0], wrappedH], dims.parentSize)
  }
  return clamped
}

export function measureControl(
  control: JsonUiRecord,
  spec: MeasureSpec,
  ctx: LayoutContext
): readonly [number, number] {
  const [pw, ph] = spec.parentSize
  const [sx, sy] = sizePairOf(control)
  const cacheable = !hasUnit(sx, '%sm') && !hasUnit(sy, '%sm')
  const key = `${pw},${ph}`
  if (cacheable) {
    const hit = ctx.measureCache.get(control)?.get(key)
    if (hit) return hit
  }
  const [cw, ch, maxW, maxH] = measureContent(control, spec.parentSize, ctx)
  const [smW, smH] = siblingMaxOf(control, spec, ctx)
  const [defW, defH] = defaultSizeOf(control, { parent: [pw, ph], content: [cw, ch] }, ctx)
  const evalW = (selfW: number, selfH: number) =>
    axisPx(sx, pw, {
      content: cw,
      contentMax: maxW,
      selfW,
      selfH,
      siblingMax: smW,
      defaultValue: defW
    })
  const evalH = (selfW: number, selfH: number) =>
    axisPx(sy, ph, {
      content: ch,
      contentMax: maxH,
      selfW,
      selfH,
      siblingMax: smH,
      defaultValue: defH
    })
  let w = evalW(0, 0)
  let h = evalH(w, 0)
  if (hasUnit(sx, '%y')) w = evalW(w, h)
  if (hasUnit(sy, '%x')) h = evalH(w, h)
  const result = finalizeMeasuredSize(
    control,
    { raw: [w, h], pair: [sx, sy], parentSize: spec.parentSize },
    ctx
  )
  return cacheable ? cacheMeasure(ctx, control, { key, value: result }) : result
}
