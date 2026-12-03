/** 布局求解上下文、文本解析与场景节点转换（不依赖绘制与光栅层）。 */
import type { AnchorName, ControlKind, JsonUiRecord, SceneDiagnostic, SceneNodeBox } from '../core'
import type { FontMetricsStore, PreviewStateData, TextureStore } from '../pack'
import type { RectBox } from '../raster'
import { evalControlBindings, type BindingScopeStore } from './bindings'
import { stripFormattingCodes } from './layout-math'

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
