/** JSON UI 文本标签采集与无头字库光栅绘制衔接。 */
import type { JsonUiRecord, SceneDiagnostic, SceneDrawOp, SceneLabelDraw } from '../core'
import {
  evalControlBindings,
  resolveColor,
  resolveControlText,
  resolveLabelFontScale,
  type LayoutContext,
  type LayoutOp
} from '../layout'
import type { Raster, RectBox } from '../raster'
import { paintHeadlessLabel } from './font-raster'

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
