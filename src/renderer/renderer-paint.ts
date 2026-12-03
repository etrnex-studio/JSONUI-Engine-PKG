/** JSON UI 绘制管线：2x 图像贴图合成、clip_ratio 裁剪、image fill 诊断与矢量文字采集。 */
import { MAX_TILES } from '../pack/texture-layout'
import type { JsonUiRecord, SceneDiagnostic, SceneDrawOp, SceneLabelDraw } from '../types'
import { resolveColor } from './layout-math'
import { MAX_RASTER_DIM, MAX_RASTER_PIXELS, roundEven, type Raster, type RectBox } from './raster'
import { evalControlBindings } from './renderer-bindings'
import { appendLabelOp, type LayoutContext, type LayoutOp } from './renderer-labels'
import { buildGradientDrawOp, paintNativeWidgetOp } from './renderer-widgets'

export const RENDER_SCALE = 2

function asNumPair(raw: unknown): readonly [number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 2) return null
  const a = Number(raw[0])
  const b = Number(raw[1])
  return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null
}

function asTiledScale(raw: unknown): readonly [number, number] | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return [raw, raw]
  const pair = asNumPair(raw)
  return pair && pair[0] > 0 && pair[1] > 0 ? pair : null
}

function checkImageFill(
  op: LayoutOp,
  tex: {
    readonly path: string
    readonly border: number | readonly number[] | null
    readonly tiled: boolean | 'x' | 'y'
  },
  ctx: LayoutContext
): void {
  if (op.control['fill'] !== undefined || op.control['keep_ratio'] === false || tex.tiled) return
  if (ctx.textures.hasNineSlice(tex.path, tex.border)) return
  const entry = ctx.textures.get(tex.path)
  if (!entry || op.w <= 0 || op.h <= 0) return
  const srcRatio = entry.raster.width / entry.raster.height
  const dstRatio = op.w / op.h
  if (Math.abs(srcRatio - dstRatio) / Math.max(srcRatio, dstRatio) > 0.08) {
    ctx.diagnostics.push({
      severity: 'warning',
      code: 'image_missing_fill',
      nodePath: op.path,
      message: `image '${op.name}' 尺寸比例与纹理不一致且未设 fill: true 或 nineslice_size，客户端将按比例留白`
    })
  }
}

function intersectClip(a: RectBox | null, b: RectBox): RectBox {
  if (!a) return b
  return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]
}

function clipForRatio(
  rect: readonly [number, number, number, number],
  control: JsonUiRecord,
  snap = true
): RectBox | null {
  const ratio = Number(control['clip_ratio'] ?? 0)
  if (!Number.isFinite(ratio) || ratio <= 0) return null
  const clamped = Math.min(1, ratio)
  const [dx, dy, w, h] = rect
  const fit = (v: number): number => (snap ? roundEven(v) : v)
  const dir = String(control['clip_direction'] ?? 'left')
  if (dir === 'right') return [dx, dy, dx + fit(w * (1 - clamped)), dy + h]
  if (dir === 'left') return [dx + fit(w * clamped), dy, dx + w, dy + h]
  if (dir === 'up') return [dx, dy + fit(h * clamped), dx + w, dy + h]
  if (dir === 'down') return [dx, dy, dx + w, dy + fit(h * (1 - clamped))]
  return null
}

function resolveTintAndAlpha(
  op: LayoutOp,
  scope: JsonUiRecord,
  diagnostics: SceneDiagnostic[]
): { readonly tint: readonly [number, number, number, number] | null; readonly alpha: number } {
  const colorRaw = scope['#color'] ?? op.control['color']
  const tint = colorRaw !== undefined ? resolveColor(colorRaw, op.path, diagnostics) : null
  const rawAlpha = Number(scope['#alpha'] ?? op.control['alpha'] ?? 1)
  return { tint, alpha: Number.isFinite(rawAlpha) ? rawAlpha : 1 }
}

function visibleIntersection(
  canvas: Raster,
  rect: readonly [number, number, number, number],
  clip: RectBox | null
): RectBox | null {
  const [dx, dy, dw, dh] = rect
  if (dw <= 0 || dh <= 0) return null
  const x0 = Math.max(0, dx, clip ? clip[0] : 0)
  const y0 = Math.max(0, dy, clip ? clip[1] : 0)
  const x1 = Math.min(canvas.width, dx + dw, clip ? clip[2] : canvas.width)
  const y1 = Math.min(canvas.height, dy + dh, clip ? clip[3] : canvas.height)
  return x0 < x1 && y0 < y1 ? [x0, y0, x1, y1] : null
}

function overlapsClip(rect: readonly [number, number, number, number], clip: RectBox): boolean {
  return (
    rect[0] + rect[2] > clip[0] &&
    rect[0] < clip[2] &&
    rect[1] + rect[3] > clip[1] &&
    rect[1] < clip[3]
  )
}

interface ImageDrawSpec {
  readonly op: LayoutOp
  readonly tex: string
  readonly border: number | readonly number[] | null
  readonly tiled: boolean | 'x' | 'y'
  readonly tiledScale: readonly [number, number] | null
  readonly uv: readonly [number, number] | null
  readonly uvSize: readonly [number, number] | null
  readonly tint: readonly [number, number, number, number] | null
  readonly alpha: number
}

function appendImageDrawOps(drawOps: SceneDrawOp[], spec: ImageDrawSpec, ctx: LayoutContext): void {
  const { op } = spec
  const resolved = ctx.textures.resolveLogicalPatches({
    texture: spec.tex,
    width: op.w,
    height: op.h,
    border: spec.border,
    tiled: spec.tiled,
    tiledScale: spec.tiledScale,
    fill: Boolean(op.control['fill']),
    keepRatio: op.control['keep_ratio'] !== false,
    uv: spec.uv,
    uvSize: spec.uvSize
  })
  if (!resolved) return
  if (spec.tiled && resolved.patches.length >= MAX_TILES) {
    ctx.diagnostics.push({
      severity: 'warning',
      code: 'tiled_patch_limit',
      nodePath: op.path,
      message: `平铺纹理 '${op.name}' 超过 ${MAX_TILES} 块上限，已截断绘制`
    })
  }
  const selfClip = intersectClip(op.clip, [op.x, op.y, op.x + op.w, op.y + op.h])
  const logicalRatio = clipForRatio([op.x, op.y, op.w, op.h], op.control, false)
  const logicalClip = logicalRatio ? intersectClip(selfClip, logicalRatio) : selfClip
  if (logicalClip[2] <= logicalClip[0] || logicalClip[3] <= logicalClip[1]) return
  for (const p of resolved.patches) {
    const dst: readonly [number, number, number, number] = [
      op.x + resolved.dx + p.dst[0],
      op.y + resolved.dy + p.dst[1],
      p.dst[2],
      p.dst[3]
    ]
    if (!overlapsClip(dst, logicalClip)) continue
    drawOps.push({
      kind: 'image',
      texture: spec.tex,
      src: p.src,
      dst,
      ...(p.flipX ? { flipX: true } : {}),
      ...(p.flipY ? { flipY: true } : {}),
      tint: spec.tint,
      alpha: spec.alpha,
      clip: logicalClip
    })
  }
}

function pasteImageRaster(
  canvas: Raster,
  spec: ImageDrawSpec & { readonly clip: RectBox | null },
  ctx: LayoutContext
): boolean {
  const { op } = spec
  const dx = roundEven(op.x * RENDER_SCALE)
  const dy = roundEven(op.y * RENDER_SCALE)
  const dw = roundEven(op.w * RENDER_SCALE)
  const dh = roundEven(op.h * RENDER_SCALE)
  const ratioBox = clipForRatio([dx, dy, dw, dh], op.control)
  const finalClip = ratioBox ? intersectClip(spec.clip, ratioBox) : spec.clip
  const visible = visibleIntersection(canvas, [dx, dy, dw, dh], finalClip)
  if (!visible) return false
  const oversized =
    dw > canvas.width ||
    dh > canvas.height ||
    dw > MAX_RASTER_DIM ||
    dh > MAX_RASTER_DIM ||
    dw * dh > MAX_RASTER_PIXELS
  const paintX = oversized ? visible[0] : dx
  const paintY = oversized ? visible[1] : dy
  const paintW = oversized ? visible[2] - visible[0] : dw
  const paintH = oversized ? visible[3] - visible[1] : dh
  const img = ctx.textures.renderImage({
    texture: spec.tex,
    width: paintW,
    height: paintH,
    border: spec.border,
    tiled: spec.tiled,
    tiledScale: spec.tiledScale,
    scale: RENDER_SCALE,
    fill: Boolean(op.control['fill']),
    keepRatio: op.control['keep_ratio'] !== false,
    uv: spec.uv,
    uvSize: spec.uvSize,
    mutable: false
  })
  if (!img) return false
  canvas.paste({
    source: img,
    dx: paintX,
    dy: paintY,
    blend: true,
    clip: finalClip,
    tint: spec.tint,
    alpha: spec.alpha
  })
  return true
}

function paintImageOp(
  canvas: Raster | null,
  target: { readonly op: LayoutOp; readonly clip: RectBox | null; readonly drawOps: SceneDrawOp[] },
  ctx: LayoutContext
): void {
  const { op, clip, drawOps } = target
  if (op.w <= 0 || op.h <= 0) return
  const scope = evalControlBindings(op.control, ctx.state, ctx.bindingScopes)
  const tex = scope['#texture'] ?? op.control['texture']
  if (typeof tex !== 'string' || !tex) return
  const border = (op.control['nineslice_size'] as number | readonly number[] | undefined) ?? null
  const tiled = (op.control['tiled'] as boolean | 'x' | 'y' | undefined) ?? false
  const tiledScale = asTiledScale(op.control['tiled_scale'])
  const uv = asNumPair(scope['#uv'] ?? op.control['uv'])
  const uvSize = asNumPair(scope['#uv_size'] ?? op.control['uv_size'])
  const { tint, alpha } = resolveTintAndAlpha(op, scope, ctx.diagnostics)
  checkImageFill(op, { path: tex, border, tiled }, ctx)
  const shared = { op, tex, border, tiled, tiledScale, uv, uvSize, tint, alpha }
  if (canvas && !pasteImageRaster(canvas, { ...shared, clip }, ctx)) return
  appendImageDrawOps(drawOps, shared, ctx)
}

export function paintLayoutOps(
  canvas: Raster | null,
  ctx: LayoutContext,
  includeHeadlessLabels = false
): { readonly labels: readonly SceneLabelDraw[]; readonly drawOps: readonly SceneDrawOp[] } {
  const labels: SceneLabelDraw[] = []
  const drawOps: SceneDrawOp[] = []
  const sorted = [...ctx.ops].sort((a, b) => a.layer - b.layer)
  for (const op of sorted) {
    const clip = op.clip
      ? ([
          roundEven(op.clip[0] * RENDER_SCALE),
          roundEven(op.clip[1] * RENDER_SCALE),
          roundEven(op.clip[2] * RENDER_SCALE),
          roundEven(op.clip[3] * RENDER_SCALE)
        ] as RectBox)
      : null
    if (op.type === 'image') paintImageOp(canvas, { op, clip, drawOps }, ctx)
    else if (op.type === 'label') {
      appendLabelOp(
        canvas,
        { op, clip, labels, drawOps, includeHeadlessLabels, scale: RENDER_SCALE },
        ctx
      )
    } else {
      if (canvas) paintNativeWidgetOp(canvas, op, { scale: RENDER_SCALE, clip, labels })
      const gradOp = buildGradientDrawOp(op)
      if (gradOp) drawOps.push(gradOp)
    }
  }
  return { labels, drawOps }
}
