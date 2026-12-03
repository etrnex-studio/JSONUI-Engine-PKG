/** Bedrock JSON UI 离线布局求解器：按锚点与容器规则排布控件，输出 2x RGBA 像素与节点框。 */
import { isRecord } from '../document/jsonc'
import type { FontMetricsStore } from '../pack/font-metrics'
import type { PreviewStateData } from '../pack/preview-state'
import type { TextureStore } from '../pack/textures'
import type { UiIndex } from '../templates'
import type { JsonUiRecord, RenderSceneResult, SceneDiagnostic } from '../types'
import { ANCHOR_FACTORS, resolveAnchor, toControlKind } from './layout-math'
import { Raster, type RectBox } from './raster'
import { evalControlBindings, isControlHidden, resolveSiblingBindings } from './renderer-bindings'
import {
  axisPx,
  directChildren,
  measureControl,
  resolveGridDims,
  sizePairOf
} from './renderer-measure'
import { toSceneNode, type LayoutContext } from './renderer-labels'
import { paintLayoutOps, RENDER_SCALE } from './renderer-paint'

const MAX_CONTROLS = 10000

function offsetPairOf(control: JsonUiRecord): readonly [unknown, unknown] {
  const raw = control['offset']
  if (Array.isArray(raw) && raw.length === 2) return [raw[0], raw[1]]
  return [0, 0]
}

interface LayoutStep {
  readonly control: JsonUiRecord
  readonly name: string
  readonly path: string
  readonly parentPath: string | null
  readonly box: RectBox
  readonly clip: RectBox | null
  readonly depthLayer: number
  readonly ancestors: ReadonlyMap<string, JsonUiRecord>
  readonly forcedSize?: readonly [number, number]
  readonly siblings?: readonly JsonUiRecord[]
}

interface ParentFrame {
  readonly control: JsonUiRecord
  readonly path: string
  readonly box: RectBox
  readonly clip: RectBox | null
  readonly layer: number
  readonly ancestors: ReadonlyMap<string, JsonUiRecord>
}

function isOnIsolateChain(nodePath: string, isolatePath: string): boolean {
  return nodePath === isolatePath || isolatePath.startsWith(`${nodePath}/`)
}

function isInsideIsolateSubtree(nodePath: string, isolatePath: string): boolean {
  return nodePath === isolatePath || nodePath.startsWith(`${isolatePath}/`)
}

function shouldSkipControl(control: JsonUiRecord, path: string, ctx: LayoutContext): boolean {
  if (ctx.isolatePath && isOnIsolateChain(path, ctx.isolatePath)) return false
  return isControlHidden(control, ctx.state, ctx.bindingScopes)
}

function resolveChildClip(step: LayoutStep, box: RectBox, ctx: LayoutContext): RectBox | null {
  if (ctx.isolatePath && ctx.isolatePath.startsWith(`${step.path}/`)) return step.clip
  return nextClipRect(step.control, box, step.clip)
}

function layoutNode(step: LayoutStep, ctx: LayoutContext): void {
  if (ctx.ops.length >= MAX_CONTROLS) return
  const { control, path } = step
  if (shouldSkipControl(control, path, ctx)) return
  const [bx, by, pw, ph] = step.box
  const [w, h] =
    step.forcedSize ??
    measureControl(control, { parentSize: [pw, ph], siblings: step.siblings }, ctx)
  const anchorFrom = resolveAnchor(control['anchor_from'], path, ctx.diagnostics)
  const anchorTo = resolveAnchor(control['anchor_to'], path, ctx.diagnostics)
  const [oxRaw, oyRaw] = offsetPairOf(control)
  const ox = axisPx(oxRaw, pw, { selfW: w, selfH: h })
  const oy = axisPx(oyRaw, ph, { selfW: w, selfH: h })
  const af = ANCHOR_FACTORS[anchorFrom]
  const at = ANCHOR_FACTORS[anchorTo]
  const px = bx + pw * af[0] - w * at[0] + ox
  const py = by + ph * af[1] - h * at[1] + oy
  const layer = step.depthLayer + (Number(control['layer'] ?? 0) || 0)
  ctx.ops.push({
    control,
    path,
    parentPath: step.parentPath,
    name: step.name,
    type: toControlKind(control['type']),
    x: px,
    y: py,
    w,
    h,
    clip: step.clip,
    layer,
    anchorFrom,
    anchorTo,
    offset: [ox, oy],
    inheritedFrom: String(control['_inheritedFrom'] ?? '')
  })
  const hasGrid = control['type'] === 'grid' && isRecord(control['_grid_item'])
  const kids = directChildren(control)
  if (!hasGrid && kids.length === 0) return
  const nextClip = resolveChildClip(step, [px, py, px + w, py + h], ctx)
  const nextAncestors = new Map(step.ancestors)
  nextAncestors.set(step.name, evalControlBindings(control, ctx.state, ctx.bindingScopes))
  layoutChildren(
    { control, path, box: [px, py, w, h], clip: nextClip, layer, ancestors: nextAncestors },
    kids,
    ctx
  )
}

function nextClipRect(control: JsonUiRecord, box: RectBox, prev: RectBox | null): RectBox | null {
  if (!control['clips_children'] || box[2] <= box[0] || box[3] <= box[1]) return prev
  if (!prev) return box
  return [
    Math.max(prev[0], box[0]),
    Math.max(prev[1], box[1]),
    Math.min(prev[2], box[2]),
    Math.min(prev[3], box[3])
  ]
}

function layoutChildren(
  parent: ParentFrame,
  kids: Array<readonly [string, JsonUiRecord]>,
  ctx: LayoutContext
): void {
  const { control, path, box, clip, layer, ancestors } = parent
  if (kids.length > 0) {
    resolveSiblingBindings(kids, { state: ctx.state, ancestors, store: ctx.bindingScopes })
  }
  if (control['type'] === 'grid' && isRecord(control['_grid_item'])) {
    layoutGridChildren(parent, control['_grid_item'] as JsonUiRecord, ctx)
    return
  }
  if (control['type'] === 'stack_panel') {
    layoutStackChildren(parent, kids, ctx)
    return
  }
  const siblings = kids.map(([, c]) => c)
  for (const [name, child] of kids) {
    layoutNode(
      {
        control: child,
        name,
        path: `${path}/${name}`,
        parentPath: path,
        box,
        clip,
        depthLayer: layer,
        ancestors,
        siblings
      },
      ctx
    )
  }
}

function layoutGridChildren(parent: ParentFrame, item: JsonUiRecord, ctx: LayoutContext): void {
  const [px, py, w, h] = parent.box
  const [cols, rows, count] = resolveGridDims(parent.control, [w, h], ctx)
  const cellW = w / cols
  const cellH = h / rows
  for (let i = 0; i < count; i += 1) {
    const cellBox: RectBox = [
      px + (i % cols) * cellW,
      py + Math.floor(i / cols) * cellH,
      cellW,
      cellH
    ]
    layoutNode(
      {
        control: { ...item },
        name: `cell_${i}`,
        path: `${parent.path}/cell_${i}`,
        parentPath: parent.path,
        box: cellBox,
        clip: parent.clip,
        depthLayer: parent.layer,
        ancestors: parent.ancestors
      },
      ctx
    )
  }
}

function stackFillAlloc(
  kids: Array<readonly [string, JsonUiRecord]>,
  spec: { readonly size: readonly [number, number]; readonly vertical: boolean },
  ctx: LayoutContext
): number {
  const axis: 0 | 1 = spec.vertical ? 1 : 0
  let fixed = 0
  let fills = 0
  for (const [, child] of kids) {
    if (isControlHidden(child, ctx.state, ctx.bindingScopes)) continue
    if (sizePairOf(child)[axis] === 'fill') fills += 1
    else fixed += measureControl(child, { parentSize: spec.size }, ctx)[axis]
  }
  return fills > 0 ? Math.max(0, spec.size[axis] - fixed) / fills : 0
}

function stackChildFrame(
  parent: ParentFrame,
  child: {
    readonly control: JsonUiRecord
    readonly cursor: number
    readonly vertical: boolean
    readonly fillAlloc: number
  },
  ctx: LayoutContext
): { readonly box: RectBox; readonly size: readonly [number, number]; readonly advance: number } {
  const [px, py, w, h] = parent.box
  const measured = measureControl(child.control, { parentSize: [w, h] }, ctx)
  const isFill = sizePairOf(child.control)[child.vertical ? 1 : 0] === 'fill'
  const cw = !child.vertical && isFill ? child.fillAlloc : measured[0]
  const ch = child.vertical && isFill ? child.fillAlloc : measured[1]
  const box: RectBox = child.vertical
    ? [px, py + child.cursor, w, ch]
    : [px + child.cursor, py, cw, h]
  return { box, size: [cw, ch], advance: child.vertical ? ch : cw }
}

function layoutStackChildren(
  parent: ParentFrame,
  kids: Array<readonly [string, JsonUiRecord]>,
  ctx: LayoutContext
): void {
  const [, , w, h] = parent.box
  const vertical = parent.control['orientation'] === 'vertical'
  const fillAlloc = stackFillAlloc(kids, { size: [w, h], vertical }, ctx)
  let cursor = 0
  for (const [name, control] of kids) {
    const childPath = `${parent.path}/${name}`
    const forceShow = Boolean(ctx.isolatePath && isOnIsolateChain(childPath, ctx.isolatePath))
    if (!forceShow && isControlHidden(control, ctx.state, ctx.bindingScopes)) continue
    const cell = stackChildFrame(parent, { control, cursor, vertical, fillAlloc }, ctx)
    layoutNode(
      {
        control,
        name,
        path: childPath,
        parentPath: parent.path,
        box: cell.box,
        clip: parent.clip,
        depthLayer: parent.layer,
        ancestors: parent.ancestors,
        forcedSize: cell.size
      },
      ctx
    )
    cursor += cell.advance
  }
}

function appendMissingTextureDiagnostics(
  textures: TextureStore,
  rootName: string,
  diagnostics: SceneDiagnostic[]
): void {
  for (const name of [...textures.missing].sort()) {
    diagnostics.push({
      severity: 'warning',
      code: 'missing_texture',
      nodePath: `/${rootName}`,
      message: `未找到纹理：${name}`
    })
  }
}

interface RenderResolvedOptions {
  readonly index: UiIndex
  readonly textures: TextureStore
  readonly fonts: FontMetricsStore
  readonly state: PreviewStateData
  readonly lang: Record<string, string>
  readonly namespace: string
  readonly ref: string
  readonly refs: readonly string[]
  readonly width: number
  readonly height: number
  readonly includeHeadlessLabels?: boolean
  readonly isolateNodePath?: string
  readonly skipRaster?: boolean
}

function layoutRootNode(
  root: JsonUiRecord | null,
  options: RenderResolvedOptions,
  ctx: LayoutContext
): void {
  if (!root) return
  const rootName = options.ref.split('.').at(-1) ?? 'root'
  layoutNode(
    {
      control: root,
      name: rootName,
      path: `/${rootName}`,
      parentPath: null,
      box: [0, 0, options.width, options.height],
      clip: null,
      depthLayer: 0,
      ancestors: new Map()
    },
    ctx
  )
}

export function renderResolvedScene(options: RenderResolvedOptions): RenderSceneResult {
  const started = performance.now()
  const diagnostics: SceneDiagnostic[] = []
  const root = options.index.resolve({
    ref: options.ref,
    env: options.state.variables,
    preserveHidden: Boolean(options.isolateNodePath)
  })
  const ctx: LayoutContext = {
    textures: options.textures,
    fonts: options.fonts,
    state: options.state,
    lang: options.lang,
    diagnostics,
    ops: [],
    measureCache: new WeakMap(),
    bindingScopes: new WeakMap(),
    ...(options.isolateNodePath ? { isolatePath: options.isolateNodePath } : {})
  }
  const rootName = options.ref.split('.').at(-1) ?? 'root'
  layoutRootNode(root, options, ctx)
  const isolatePath = options.isolateNodePath
  const paintOps = isolatePath
    ? ctx.ops.filter((op) => isInsideIsolateSubtree(op.path, isolatePath))
    : ctx.ops
  const canvas = options.skipRaster
    ? null
    : new Raster(options.width * RENDER_SCALE, options.height * RENDER_SCALE)
  const { labels, drawOps } = paintLayoutOps(
    canvas,
    { ...ctx, ops: paintOps },
    Boolean(options.includeHeadlessLabels)
  )
  appendMissingTextureDiagnostics(options.textures, rootName, diagnostics)
  const rgba = canvas
    ? new Uint8Array(canvas.data.buffer, canvas.data.byteOffset, canvas.data.byteLength)
    : new Uint8Array(0)
  return {
    rgba,
    width: options.width,
    height: options.height,
    scale: RENDER_SCALE,
    namespace: options.namespace,
    ref: options.ref,
    refs: options.refs,
    scenarios: options.state.scenarios,
    nodes: paintOps.map(toSceneNode),
    labels,
    drawOps,
    diagnostics,
    renderMs: Math.max(1, Math.round(performance.now() - started))
  }
}
