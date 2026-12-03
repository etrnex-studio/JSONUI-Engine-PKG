/** 纯 2D 非贴图原生渲染：仅实现真实的 gradient_renderer 线性渐变，不为无法离线渲染的控件生成占位贴图。 */
import type { JsonUiRecord, SceneDrawOp, SceneLabelDraw } from '../types'
import { Raster, roundEven, type RectBox, type RgbaColor } from './raster'

export interface WidgetPaintOp {
  readonly control: JsonUiRecord
  readonly path: string
  readonly name: string
  readonly type: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly layer: number
  readonly clip: RectBox | null
}

function parseRgba(raw: unknown, fallback: RgbaColor, alphaMul: number): RgbaColor {
  if (!Array.isArray(raw) || raw.length < 3) return fallback
  const ch = [0, 1, 2].map((i) =>
    Math.max(0, Math.min(255, Math.round((Number(raw[i]) || 0) * 255)))
  )
  const rawA = raw.length >= 4 && Number.isFinite(Number(raw[3])) ? Number(raw[3]) : 1
  const a = Math.max(0, Math.min(255, Math.round(rawA * alphaMul * 255)))
  return [ch[0] ?? 0, ch[1] ?? 0, ch[2] ?? 0, a]
}

function renderGradientSlice(
  control: JsonUiRecord,
  fullRect: readonly [number, number, number, number],
  visRect: readonly [number, number, number, number]
): Raster {
  const [dx, dy, fullW, fullH] = fullRect
  const [vx, vy, vw, vh] = visRect
  const alphaRaw = Number(control['alpha'] ?? 1)
  const alphaMul = Number.isFinite(alphaRaw) ? Math.max(0, Math.min(1, alphaRaw)) : 1
  const c1 = parseRgba(control['color1'], [0, 0, 0, Math.round(180 * alphaMul)], alphaMul)
  const c2 = parseRgba(control['color2'], [0, 0, 0, 0], alphaMul)
  const horiz = control['gradient_direction'] === 'horizontal'
  const buf = new Raster(vw, vh)
  const denom = Math.max(1, (horiz ? fullW : fullH) - 1)
  for (let ly = 0; ly < vh; ly += 1) {
    const gy = vy + ly - dy
    for (let lx = 0; lx < vw; lx += 1) {
      const gx = vx + lx - dx
      const rawT = (horiz ? gx : gy) / denom
      const t = Math.max(0, Math.min(1, rawT))
      const at = (ly * vw + lx) * 4
      buf.data[at] = Math.round(c1[0] + (c2[0] - c1[0]) * t)
      buf.data[at + 1] = Math.round(c1[1] + (c2[1] - c1[1]) * t)
      buf.data[at + 2] = Math.round(c1[2] + (c2[2] - c1[2]) * t)
      buf.data[at + 3] = Math.round(c1[3] + (c2[3] - c1[3]) * t)
    }
  }
  return buf
}

export function buildGradientDrawOp(op: WidgetPaintOp): SceneDrawOp | null {
  if (op.type !== 'custom' || op.control['renderer'] !== 'gradient_renderer') return null
  if (op.w <= 0 || op.h <= 0) return null
  const alphaRaw = Number(op.control['alpha'] ?? 1)
  const alphaMul = Number.isFinite(alphaRaw) ? Math.max(0, Math.min(1, alphaRaw)) : 1
  return {
    kind: 'gradient',
    dst: [op.x, op.y, op.w, op.h],
    color1: parseRgba(op.control['color1'], [0, 0, 0, Math.round(180 * alphaMul)], alphaMul),
    color2: parseRgba(op.control['color2'], [0, 0, 0, 0], alphaMul),
    horizontal: op.control['gradient_direction'] === 'horizontal',
    clip: op.clip
  }
}

export function paintNativeWidgetOp(
  canvas: Raster,
  op: WidgetPaintOp,
  opts: { readonly scale: number; readonly clip: RectBox | null; readonly labels: SceneLabelDraw[] }
): void {
  if (op.type !== 'custom' || op.control['renderer'] !== 'gradient_renderer') return
  const dx = roundEven(op.x * opts.scale)
  const dy = roundEven(op.y * opts.scale)
  const w = roundEven(op.w * opts.scale)
  const h = roundEven(op.h * opts.scale)
  if (w <= 0 || h <= 0) return
  const x0 = Math.max(0, dx, opts.clip ? opts.clip[0] : 0)
  const y0 = Math.max(0, dy, opts.clip ? opts.clip[1] : 0)
  const x1 = Math.min(canvas.width, dx + w, opts.clip ? opts.clip[2] : canvas.width)
  const y1 = Math.min(canvas.height, dy + h, opts.clip ? opts.clip[3] : canvas.height)
  if (x0 >= x1 || y0 >= y1) return
  canvas.paste({
    source: renderGradientSlice(op.control, [dx, dy, w, h], [x0, y0, x1 - x0, y1 - y0]),
    dx: x0,
    dy: y0,
    blend: true,
    clip: opts.clip
  })
}
