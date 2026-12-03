/** 贴图切片与填充布局计算：九宫格、平铺、UV 裁剪与 fill/keep_ratio 比例适配。 */
import { roundEven, type RectBox } from '../renderer/raster'

export interface ImagePatch {
  readonly src: RectBox
  readonly dst: RectBox
  readonly flipX?: boolean
  readonly flipY?: boolean
}

export interface PatchOptions {
  readonly sourceSize: readonly [number, number]
  readonly baseSize: readonly [number, number]
  readonly targetW: number
  readonly targetH: number
  readonly border: number | readonly number[] | null
  readonly tiled: boolean | 'x' | 'y'
  readonly tiledScale?: readonly [number, number] | null
  readonly scale: number
  readonly uv: readonly [number, number] | null
  readonly uvSize: readonly [number, number] | null
}

export const MAX_TILES = 20000

const isNonNegativeFinite = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0

function toBorderTuple(
  border: readonly number[]
): readonly [number, number, number, number] | null {
  if (border.length !== 2 && border.length !== 4) return null
  if (!border.every(isNonNegativeFinite) || !border.some((v) => v > 0)) return null
  const [b0 = 0, b1 = 0, b2 = b0, b3 = b1] = border
  return [b0, b1, b2, b3]
}

export function normalizeBorder(
  border: number | readonly number[] | null | undefined
): readonly [number, number, number, number] | null {
  if (typeof border === 'number') {
    return Number.isFinite(border) && border > 0 ? [border, border, border, border] : null
  }
  return Array.isArray(border) ? toBorderTuple(border) : null
}

function resolveTileAxis(
  active: boolean,
  rawLen: number,
  opts: { readonly scale: number; readonly targetLen: number }
): number {
  if (!active || !Number.isFinite(rawLen) || rawLen <= 0) return opts.targetLen
  return opts.scale > 1 ? Math.max(1, roundEven(rawLen)) : Math.max(0.5, rawLen)
}

function safePositive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback
}

function resolveTileStep(
  src: RectBox,
  base: readonly [number, number],
  o: PatchOptions
): readonly [number, number] {
  const scale = safePositive(o.scale, 1)
  const sx = o.tiledScale ? safePositive(o.tiledScale[0], 1) : 1
  const sy = o.tiledScale ? safePositive(o.tiledScale[1], 1) : 1
  const tw = resolveTileAxis(
    o.tiled === true || o.tiled === 'x',
    safePositive(base[0], src[2]) * sx * scale,
    { scale, targetLen: o.targetW }
  )
  const th = resolveTileAxis(
    o.tiled === true || o.tiled === 'y',
    safePositive(base[1], src[3]) * sy * scale,
    { scale, targetLen: o.targetH }
  )
  return [tw, th]
}

function buildTiledPatches(
  src: RectBox,
  base: readonly [number, number],
  o: PatchOptions
): ImagePatch[] {
  const [tw, th] = resolveTileStep(src, base, o)
  if (!Number.isFinite(tw) || !Number.isFinite(th) || tw <= 0 || th <= 0) return []
  const patches: ImagePatch[] = []
  for (let y = 0; y < o.targetH && patches.length < MAX_TILES; y += th) {
    for (let x = 0; x < o.targetW && patches.length < MAX_TILES; x += tw) {
      patches.push({ src, dst: [x, y, tw, th] })
    }
  }
  return patches
}

function shrinkNineSliceAxis(a: number, b: number, target: number): readonly [number, number] {
  const sum = a + b
  if (sum <= target || sum <= 0) return [a, b]
  const ratio = target / sum
  const sa = Math.max(0, Math.floor(a * ratio))
  const sb = Math.max(0, Math.min(target - sa, Math.floor(b * ratio)))
  return [sa, sb]
}

function nineSlicePairs(
  base: readonly [number, number],
  border: readonly [number, number, number, number],
  dst: { readonly targetW: number; readonly targetH: number; readonly scale: number }
): Array<readonly [RectBox, RectBox]> {
  const [bw, bh] = base
  const [left, top, right, bottom] = border
  const [dl, dr] = shrinkNineSliceAxis(
    roundEven(left * dst.scale),
    roundEven(right * dst.scale),
    dst.targetW
  )
  const [dt, db] = shrinkNineSliceAxis(
    roundEven(top * dst.scale),
    roundEven(bottom * dst.scale),
    dst.targetH
  )
  const mw = Math.max(0, dst.targetW - dl - dr)
  const mh = Math.max(0, dst.targetH - dt - db)
  const { targetW, targetH } = dst
  return [
    [
      [0, 0, left, top],
      [0, 0, dl, dt]
    ],
    [
      [bw - right, 0, bw, top],
      [targetW - dr, 0, targetW, dt]
    ],
    [
      [0, bh - bottom, left, bh],
      [0, targetH - db, dl, targetH]
    ],
    [
      [bw - right, bh - bottom, bw, bh],
      [targetW - dr, targetH - db, targetW, targetH]
    ],
    [
      [left, 0, bw - right, top],
      [dl, 0, dl + mw, dt]
    ],
    [
      [left, bh - bottom, bw - right, bh],
      [dl, targetH - db, dl + mw, targetH]
    ],
    [
      [0, top, left, bh - bottom],
      [0, dt, dl, dt + mh]
    ],
    [
      [bw - right, top, bw, bh - bottom],
      [targetW - dr, dt, targetW, dt + mh]
    ],
    [
      [left, top, bw - right, bh - bottom],
      [dl, dt, dl + mw, dt + mh]
    ]
  ]
}

function toSlicePatch(
  pair: readonly [RectBox, RectBox],
  ctx: {
    readonly ox: number
    readonly oy: number
    readonly iw: number
    readonly ih: number
    readonly sx: number
    readonly sy: number
  }
): ImagePatch[] {
  const [box, dst] = pair
  if (dst[2] <= dst[0] || dst[3] <= dst[1]) return []
  let a = Math.max(0, Math.min(ctx.iw, roundEven(box[0] * ctx.sx)))
  let b = Math.max(0, Math.min(ctx.ih, roundEven(box[1] * ctx.sy)))
  let c = Math.max(0, Math.min(ctx.iw, roundEven(box[2] * ctx.sx)))
  let d = Math.max(0, Math.min(ctx.ih, roundEven(box[3] * ctx.sy)))
  if (a === c) {
    a = Math.max(0, Math.min(a, ctx.iw - 1))
    c = a + 1
  }
  if (b === d) {
    b = Math.max(0, Math.min(b, ctx.ih - 1))
    d = b + 1
  }
  return [
    {
      src: [ctx.ox + Math.min(a, c), ctx.oy + Math.min(b, d), Math.abs(c - a), Math.abs(d - b)],
      dst: [dst[0], dst[1], dst[2] - dst[0], dst[3] - dst[1]],
      flipX: c < a,
      flipY: d < b
    }
  ]
}

function buildNineSlice(options: {
  readonly ox: number
  readonly oy: number
  readonly iw: number
  readonly ih: number
  readonly base: readonly [number, number]
  readonly border: readonly [number, number, number, number]
  readonly targetW: number
  readonly targetH: number
  readonly scale: number
}): ImagePatch[] {
  const { ox, oy, iw, ih, base, border, targetW, targetH, scale } = options
  const bw = safePositive(base[0], iw)
  const bh = safePositive(base[1], ih)
  const sx = iw / bw
  const sy = ih / bh
  const pairs = nineSlicePairs([bw, bh], border, { targetW, targetH, scale })
  return pairs.flatMap((pair) => toSlicePatch(pair, { ox, oy, iw, ih, sx, sy }))
}

function resolveUvSource(o: PatchOptions): {
  readonly ox: number
  readonly oy: number
  readonly iw: number
  readonly ih: number
  readonly base: readonly [number, number]
} {
  const [rawW, rawH] = o.sourceSize
  const safeBase: readonly [number, number] = [
    safePositive(o.baseSize[0], rawW),
    safePositive(o.baseSize[1], rawH)
  ]
  if (!o.uv && !o.uvSize) return { ox: 0, oy: 0, iw: rawW, ih: rawH, base: safeBase }
  const origin = o.uv ?? [0, 0]
  const extent = o.uvSize ?? [0, 0]
  const ox = Math.max(0, Math.min(rawW, roundEven(origin[0])))
  const oy = Math.max(0, Math.min(rawH, roundEven(origin[1])))
  const rawEx = extent[0] > 0 ? roundEven(origin[0] + extent[0]) : rawW
  const rawEy = extent[1] > 0 ? roundEven(origin[1] + extent[1]) : rawH
  const ex = Math.max(ox, Math.min(rawW, rawEx))
  const ey = Math.max(oy, Math.min(rawH, rawEy))
  const iw = ex - ox
  const ih = ey - oy
  return { ox, oy, iw, ih, base: [(safeBase[0] * iw) / rawW, (safeBase[1] * ih) / rawH] }
}

export function computeImagePatches(o: PatchOptions): ImagePatch[] {
  const { ox, oy, iw, ih, base } = resolveUvSource(o)
  if (iw <= 0 || ih <= 0 || o.targetW <= 0 || o.targetH <= 0) return []
  if (o.tiled) return buildTiledPatches([ox, oy, iw, ih], base, o)
  const border = normalizeBorder(o.border)
  if (!border || (iw === 1 && ih === 1)) {
    return [{ src: [ox, oy, iw, ih], dst: [0, 0, o.targetW, o.targetH] }]
  }
  return buildNineSlice({
    ox,
    oy,
    iw,
    ih,
    base,
    border,
    targetW: o.targetW,
    targetH: o.targetH,
    scale: o.scale
  })
}

/** 按 Bedrock image 的 fill 与 keep_ratio 计算实际绘制矩形。 */
export function fitImageTargetRect(options: {
  readonly boxW: number
  readonly boxH: number
  readonly srcW: number
  readonly srcH: number
  readonly fill: boolean
  readonly keepRatio: boolean
  readonly hasNineSlice: boolean
  readonly tiled: boolean
}): { readonly dx: number; readonly dy: number; readonly dw: number; readonly dh: number } {
  const { boxW, boxH, srcW, srcH, fill, keepRatio, hasNineSlice, tiled } = options
  if (hasNineSlice || tiled || !keepRatio || srcW <= 0 || srcH <= 0) {
    return { dx: 0, dy: 0, dw: boxW, dh: boxH }
  }
  const scale = fill ? Math.max(boxW / srcW, boxH / srcH) : Math.min(boxW / srcW, boxH / srcH)
  const dw = Math.max(1, roundEven(srcW * scale))
  const dh = Math.max(1, roundEven(srcH * scale))
  return { dx: Math.floor((boxW - dw) / 2), dy: Math.floor((boxH - dh) / 2), dw, dh }
}
