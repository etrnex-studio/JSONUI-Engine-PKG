/** JSON UI 文本标签采集、布局上下文类型与无头字库绘制衔接。 */
import type { FontMetricsStore } from '../pack/font-metrics'
import type { PreviewStateData } from '../pack/preview-state'
import type { TextureStore } from '../pack/textures'
import type {
  AnchorName,
  ControlKind,
  JsonUiRecord,
  SceneDiagnostic,
  SceneDrawOp,
  SceneLabelDraw,
  SceneNodeBox
} from '../types'
import { paintHeadlessLabel } from './font-raster'
import { resolveColor, stripFormattingCodes } from './layout-math'
import type { Raster, RectBox } from './raster'
import { evalControlBindings, type BindingScopeStore } from './renderer-bindings'

type MeasureCache = WeakMap<JsonUiRecord, Map<string, readonly [number, number]>>

export interface LayoutOp {
  readonly control: JsonUiRecord
  readonly path: string
  readonly parentPath: string | null
  readonly name: string
  readonly type: ControlKind
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly clip: RectBox | null
  readonly layer: number
  readonly anchorFrom: AnchorName
  readonly anchorTo: AnchorName
  readonly offset: readonly [number, number]
  readonly inheritedFrom: string
}

export interface LayoutContext {
  readonly textures: TextureStore
  readonly fonts: FontMetricsStore
  readonly state: PreviewStateData
  readonly lang: Record<string, string>
  readonly diagnostics: SceneDiagnostic[]
  readonly ops: LayoutOp[]
  readonly measureCache: MeasureCache
  readonly bindingScopes: BindingScopeStore
  readonly isolatePath?: string
}

const FONT_SIZE_MULTIPLIER: Readonly<Record<string, number>> = {
  small: 0.5,
  normal: 1,
  large: 2,
  extra_large: 4
}

export function resolveControlText(
  control: JsonUiRecord,
  ctx: LayoutContext,
  preserveFormatting = false
): string | null {
  const raw = control['text']
  if (raw === undefined || raw === null || raw === '#null') return null
  let text = String(raw)
  if (text.startsWith('#')) {
    const scope = evalControlBindings(control, ctx.state, ctx.bindingScopes)
    const bound = scope[text]
    text = bound !== undefined ? String(bound) : ''
  }
  const localized = Object.hasOwn(ctx.lang, text) ? ctx.lang[text] : undefined
  if (control['localize'] !== false && localized !== undefined) text = localized
  return preserveFormatting ? text : stripFormattingCodes(text)
}

export function resolveLabelFontScale(control: JsonUiRecord): number {
  const sizeKey = typeof control['font_size'] === 'string' ? control['font_size'] : 'normal'
  return (Number(control['font_scale_factor'] ?? 1) || 1) * (FONT_SIZE_MULTIPLIER[sizeKey] ?? 1)
}

function resolveLabelColor(
  op: LayoutOp,
  scope: JsonUiRecord,
  diagnostics: SceneDiagnostic[]
): readonly [number, number, number, number] {
  const baseColor = resolveColor(scope['#color'] ?? op.control['color'], op.path, diagnostics)
  const alpha = Number(scope['#alpha'] ?? op.control['alpha'] ?? 1)
  const clampedA = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1
  return [baseColor[0], baseColor[1], baseColor[2], Math.round(baseColor[3] * clampedA)]
}

function buildLabelDraw(op: LayoutOp, ctx: LayoutContext): SceneLabelDraw | null {
  const text = resolveControlText(op.control, ctx, true)
  if (!text) return null
  const scope = evalControlBindings(op.control, ctx.state, ctx.bindingScopes)
  const color = resolveLabelColor(op, scope, ctx.diagnostics)
  const rawAlign = op.control['text_alignment']
  const align = rawAlign === 'center' || rawAlign === 'right' ? rawAlign : 'left'
  const fontScale = resolveLabelFontScale(op.control)
  const fontType = String(op.control['font_type'] || 'default')
  const resolvedFontType = ctx.fonts.resolveEffectiveFontType(text, fontType)
  return {
    nodePath: op.path,
    text,
    x: op.x,
    y: op.y,
    w: op.w,
    h: op.h,
    color,
    align,
    shadow: Boolean(op.control['shadow']),
    fontScale,
    fontType,
    resolvedFontType,
    linePadding: Number(op.control['line_padding'] ?? 0) || 0,
    clip: op.clip,
    layer: op.layer
  }
}

export function appendLabelOp(
  canvas: Raster | null,
  target: {
    readonly op: LayoutOp
    readonly clip: RectBox | null
    readonly labels: SceneLabelDraw[]
    readonly drawOps: SceneDrawOp[]
    readonly includeHeadlessLabels: boolean
    readonly scale: number
  },
  ctx: LayoutContext
): void {
  const label = buildLabelDraw(target.op, ctx)
  if (!label) return
  target.drawOps.push({ kind: 'label', labelIndex: target.labels.length })
  target.labels.push(label)
  if (canvas && target.includeHeadlessLabels) {
    paintHeadlessLabel(canvas, ctx.textures.stack, {
      label,
      scale: target.scale,
      clip: target.clip
    })
  }
}

function extractOriginFields(c: JsonUiRecord): Partial<SceneNodeBox> {
  const str = (key: string): string | undefined =>
    typeof c[key] === 'string' && c[key] ? String(c[key]) : undefined
  const sourceRef = str('_origRef')
  const sourceFile = str('_origFile')
  const sourcePath = str('_origPath')
  const templateFile = str('_templateFile')
  return {
    ...(sourceRef ? { sourceRef } : {}),
    ...(sourceFile ? { sourceFile, sourceWritable: Boolean(c['_origWritable']) } : {}),
    ...(sourcePath ? { sourcePath } : {}),
    ...(templateFile ? { templateFile, templateWritable: Boolean(c['_templateWritable']) } : {})
  }
}

export function toSceneNode(op: LayoutOp, index: number): SceneNodeBox {
  const c = op.control
  const tex = typeof c['texture'] === 'string' ? c['texture'] : undefined
  const txt = typeof c['text'] === 'string' ? c['text'] : undefined
  return {
    id: `${op.path}#${index}`,
    path: op.path,
    parentPath: op.parentPath,
    name: op.name,
    type: op.type,
    rect: [op.x, op.y, op.w, op.h],
    clip: op.clip,
    layer: op.layer,
    anchorFrom: op.anchorFrom,
    anchorTo: op.anchorTo,
    offset: op.offset,
    visible: true,
    inheritedFrom: op.inheritedFrom,
    ...extractOriginFields(c),
    ...(tex ? { texture: tex } : {}),
    ...(txt ? { text: txt } : {})
  }
}
