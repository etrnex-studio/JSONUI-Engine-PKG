/** 光栅最近邻与区域盒式缩放实现。 */

export interface ResizeSpec {
  readonly src: Buffer
  readonly dst: Buffer
  readonly sw: number
  readonly sh: number
  readonly width: number
  readonly height: number
  readonly flipX: boolean
  readonly flipY: boolean
}

export function resizeNearest(spec: ResizeSpec): void {
  const { src, dst, sw, sh, width, height, flipX, flipY } = spec
  for (let y = 0; y < height; y += 1) {
    const sy = Math.min(sh - 1, Math.floor((((flipY ? height - y - 1 : y) + 0.5) * sh) / height))
    const syRow = sy * sw
    const dyRow = y * width
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(sw - 1, Math.floor((((flipX ? width - x - 1 : x) + 0.5) * sw) / width))
      const si = (syRow + sx) * 4
      const di = (dyRow + x) * 4
      dst[di] = src[si] ?? 0
      dst[di + 1] = src[si + 1] ?? 0
      dst[di + 2] = src[si + 2] ?? 0
      dst[di + 3] = src[si + 3] ?? 0
    }
  }
}

function axisSpan(index: number, dstLen: number, srcLen: number): readonly [number, number] {
  if (dstLen < srcLen) {
    return [(index * srcLen) / dstLen, Math.min(srcLen, ((index + 1) * srcLen) / dstLen)]
  }
  const s = Math.min(srcLen - 1, Math.floor(((index + 0.5) * srcLen) / dstLen))
  return [s, s + 1]
}

function sampleBoxRgba(
  src: Buffer,
  sw: number,
  span: { readonly x0: number; readonly x1: number; readonly y0: number; readonly y1: number }
): readonly [number, number, number, number] {
  const ix0 = Math.floor(span.x0)
  const ix1 = Math.ceil(span.x1)
  const iy0 = Math.floor(span.y0)
  const iy1 = Math.ceil(span.y1)
  let r = 0
  let g = 0
  let b = 0
  let a = 0
  let wSum = 0
  for (let sy = iy0; sy < iy1; sy += 1) {
    const wy = Math.min(sy + 1, span.y1) - Math.max(sy, span.y0)
    const row = sy * sw
    for (let sx = ix0; sx < ix1; sx += 1) {
      const w = wy * (Math.min(sx + 1, span.x1) - Math.max(sx, span.x0))
      const si = (row + sx) * 4
      const wa = w * (src[si + 3] ?? 0)
      r += (src[si] ?? 0) * wa
      g += (src[si + 1] ?? 0) * wa
      b += (src[si + 2] ?? 0) * wa
      a += wa
      wSum += w
    }
  }
  if (a <= 0 || wSum <= 0) return [0, 0, 0, 0]
  return [Math.round(r / a), Math.round(g / a), Math.round(b / a), Math.round(a / wSum)]
}

export function resizeAreaBox(spec: ResizeSpec): void {
  const { src, dst, sw, sh, width, height, flipX, flipY } = spec
  const xSpans: Array<readonly [number, number]> = []
  for (let x = 0; x < width; x += 1) {
    xSpans.push(axisSpan(flipX ? width - x - 1 : x, width, sw))
  }
  for (let y = 0; y < height; y += 1) {
    const [y0, y1] = axisSpan(flipY ? height - y - 1 : y, height, sh)
    const dyRow = y * width
    for (let x = 0; x < width; x += 1) {
      const spanX = xSpans[x]
      if (!spanX) continue
      const [r, g, b, a] = sampleBoxRgba(src, sw, { x0: spanX[0], x1: spanX[1], y0, y1 })
      const di = (dyRow + x) * 4
      dst[di] = r
      dst[di + 1] = g
      dst[di + 2] = b
      dst[di + 3] = a
    }
  }
}
