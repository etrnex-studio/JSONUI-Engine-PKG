/** 纯 RGBA 像素缓冲与 PNG 编解码（基于纯 JS pngjs，不依赖原生扩展）。 */
import { readFileSync, statSync } from 'node:fs'
import { PNG } from 'pngjs'
import { resizeAreaBox, resizeNearest, type ResizeSpec } from './raster-resize'

export type RectBox = readonly [number, number, number, number]
export type RgbaColor = readonly [number, number, number, number]

export const MAX_RASTER_DIM = 4096
export const MAX_RASTER_PIXELS = 16_777_216
const MAX_PNG_FILE_BYTES = 16 * 1024 * 1024
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export function roundEven(value: number): number {
  const floor = Math.floor(value)
  const frac = value - floor
  if (frac === 0.5) return floor % 2 === 0 ? floor : floor + 1
  return Math.round(value)
}

function pasteRange(
  dstSize: readonly [number, number],
  srcRect: readonly [number, number, number, number],
  clip: RectBox | null
): RectBox {
  const [dw, dh] = dstSize
  const [dx, dy, sw, sh] = srcRect
  return [
    Math.max(0, dx, clip ? clip[0] : 0),
    Math.max(0, dy, clip ? clip[1] : 0),
    Math.min(dw, dx + sw, clip ? clip[2] : dw),
    Math.min(dh, dy + sh, clip ? clip[3] : dh)
  ]
}

function isTinted(tint: RgbaColor | null): tint is RgbaColor {
  return tint !== null && (tint[0] !== 255 || tint[1] !== 255 || tint[2] !== 255)
}

function validateRasterSize(width: number, height: number): void {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_RASTER_DIM ||
    height > MAX_RASTER_DIM ||
    width * height > MAX_RASTER_PIXELS
  ) {
    throw new Error(`Invalid raster size: ${width}x${height}`)
  }
}

function validatePngHeader(buf: Buffer): void {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature')
  }
  if (buf.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('Missing PNG IHDR header')
  }
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  validateRasterSize(width, height)
}

export class Raster {
  readonly width: number
  readonly height: number
  readonly data: Buffer

  constructor(width: number, height: number, data?: Uint8Array | null) {
    validateRasterSize(width, height)
    this.width = width
    this.height = height
    const expected = width * height * 4
    if (data && data.byteLength < expected) {
      throw new Error(`Invalid raster buffer length: ${data.byteLength} < ${expected}`)
    }
    this.data = data ? Buffer.from(data.subarray(0, expected)) : Buffer.alloc(expected)
  }

  static open(filename: string): Raster {
    const st = statSync(filename)
    if (!st.isFile() || st.size > MAX_PNG_FILE_BYTES) {
      throw new Error(`PNG file exceeds ${MAX_PNG_FILE_BYTES} bytes limit`)
    }
    const buf = readFileSync(filename)
    validatePngHeader(buf)
    const parsed = PNG.sync.read(buf)
    return new Raster(parsed.width, parsed.height, parsed.data)
  }

  toPng(): Uint8Array {
    const png = new PNG({ width: this.width, height: this.height })
    png.data = this.data
    return PNG.sync.write(png)
  }

  clear(box: RectBox, color: RgbaColor = [0, 0, 0, 0]): this {
    const x0 = Math.max(0, Math.trunc(box[0]))
    const y0 = Math.max(0, Math.trunc(box[1]))
    const x1 = Math.min(this.width, Math.trunc(box[2]))
    const y1 = Math.min(this.height, Math.trunc(box[3]))
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const at = (y * this.width + x) * 4
        this.data[at] = color[0]
        this.data[at + 1] = color[1]
        this.data[at + 2] = color[2]
        this.data[at + 3] = color[3]
      }
    }
    return this
  }

  crop(box: RectBox): Raster {
    const x0 = Math.trunc(box[0])
    const y0 = Math.trunc(box[1])
    const x1 = Math.trunc(box[2])
    const y1 = Math.trunc(box[3])
    const out = new Raster(Math.max(1, x1 - x0), Math.max(1, y1 - y0))
    const left = Math.max(x0, 0)
    const right = Math.min(x1, this.width)
    if (right <= left) return out
    for (let y = Math.max(0, y0); y < Math.min(y1, this.height); y += 1) {
      this.data.copy(
        out.data,
        ((y - y0) * out.width + (left - x0)) * 4,
        (y * this.width + left) * 4,
        (y * this.width + right) * 4
      )
    }
    return out
  }

  clone(): Raster {
    return new Raster(this.width, this.height, this.data)
  }

  resize(options: {
    readonly width: number
    readonly height: number
    readonly flipX?: boolean
    readonly flipY?: boolean
  }): Raster {
    const { width, height, flipX = false, flipY = false } = options
    const out = new Raster(width, height)
    const src = this.data
    const dst = out.data
    const sw = this.width
    const sh = this.height
    if (sw === 1 && sh === 1) {
      const pixel = new Uint32Array(src.buffer, src.byteOffset, 1)[0] ?? 0
      new Uint32Array(dst.buffer, dst.byteOffset, width * height).fill(pixel)
      return out
    }
    const spec: ResizeSpec = { src, dst, sw, sh, width, height, flipX, flipY }
    if (width < sw || height < sh) resizeAreaBox(spec)
    else resizeNearest(spec)
    return out
  }

  paste(options: {
    readonly source: Raster
    readonly dx: number
    readonly dy: number
    readonly blend?: boolean
    readonly clip?: RectBox | null
    readonly tint?: RgbaColor | null
    readonly alpha?: number
  }): void {
    const dx = Math.trunc(options.dx)
    const dy = Math.trunc(options.dy)
    const { source, blend = false, clip = null, tint = null, alpha = 1 } = options
    const [x0, y0, x1, y1] = pasteRange(
      [this.width, this.height],
      [dx, dy, source.width, source.height],
      clip
    )
    if (x0 >= x1 || y0 >= y1) return
    const clampedAlpha = Math.max(0, Math.min(1, alpha))
    const activeTint = isTinted(tint) ? tint : null
    if (blend && (activeTint !== null || clampedAlpha !== 1)) {
      this.blendTintedBlock(source, [x0, y0, x1, y1], {
        dx,
        dy,
        tint: activeTint,
        alpha: clampedAlpha
      })
      return
    }
    if (!blend) return this.copyBlock(source, [x0, y0, x1, y1], [dx, dy])
    this.blendBlock(source, [x0, y0, x1, y1], [dx, dy])
  }

  private copyBlock(source: Raster, box: RectBox, offset: readonly [number, number]): void {
    const [x0, y0, x1, y1] = box
    const [dx, dy] = offset
    const rowBytes = (x1 - x0) * 4
    for (let y = y0; y < y1; y += 1) {
      const si = ((y - dy) * source.width + (x0 - dx)) * 4
      const di = (y * this.width + x0) * 4
      source.data.copy(this.data, di, si, si + rowBytes)
    }
  }

  private blendBlock(source: Raster, box: RectBox, offset: readonly [number, number]): void {
    const [x0, y0, x1, y1] = box
    const [dx, dy] = offset
    const src = source.data
    const dst = this.data
    for (let y = y0; y < y1; y += 1) {
      let si = ((y - dy) * source.width + (x0 - dx)) * 4
      let di = (y * this.width + x0) * 4
      for (let x = x0; x < x1; x += 1, si += 4, di += 4) {
        const sa = src[si + 3] ?? 0
        if (sa === 0) continue
        if (sa === 255) {
          dst[di] = src[si] ?? 0
          dst[di + 1] = src[si + 1] ?? 0
          dst[di + 2] = src[si + 2] ?? 0
          dst[di + 3] = 255
          continue
        }
        this.blendPixelAt(src, si, di)
      }
    }
  }

  private blendTintedBlock(
    source: Raster,
    box: RectBox,
    spec: {
      readonly dx: number
      readonly dy: number
      readonly tint: RgbaColor | null
      readonly alpha: number
    }
  ): void {
    const [x0, y0, x1, y1] = box
    const src = source.data
    const ctx = {
      si: 0,
      di: 0,
      tr: spec.tint ? spec.tint[0] : 255,
      tg: spec.tint ? spec.tint[1] : 255,
      tb: spec.tint ? spec.tint[2] : 255,
      alpha: spec.alpha
    }
    for (let y = y0; y < y1; y += 1) {
      ctx.si = ((y - spec.dy) * source.width + (x0 - spec.dx)) * 4
      ctx.di = (y * this.width + x0) * 4
      for (let x = x0; x < x1; x += 1, ctx.si += 4, ctx.di += 4) {
        this.blendTintedPixel(src, ctx)
      }
    }
  }

  private blendTintedPixel(
    src: Buffer,
    ctx: {
      readonly si: number
      readonly di: number
      readonly tr: number
      readonly tg: number
      readonly tb: number
      readonly alpha: number
    }
  ): void {
    const rawA = src[ctx.si + 3] ?? 0
    if (rawA === 0) return
    const saByte = ctx.alpha === 1 ? rawA : Math.round(rawA * ctx.alpha)
    if (saByte <= 0) return
    const sr = (((src[ctx.si] ?? 0) * ctx.tr) / 255) | 0
    const sg = (((src[ctx.si + 1] ?? 0) * ctx.tg) / 255) | 0
    const sb = (((src[ctx.si + 2] ?? 0) * ctx.tb) / 255) | 0
    if (saByte === 255) {
      this.data[ctx.di] = sr
      this.data[ctx.di + 1] = sg
      this.data[ctx.di + 2] = sb
      this.data[ctx.di + 3] = 255
      return
    }
    this.blendRgbaAt(ctx.di, [sr, sg, sb, saByte])
  }

  private blendRgbaAt(di: number, rgba: RgbaColor): void {
    const dst = this.data
    const sa = rgba[3] / 255
    const inv = 1 - sa
    const da = (dst[di + 3] ?? 0) / 255
    const outA = sa + da * inv
    if (outA <= 0) return
    const daInv = da * inv
    dst[di] = Math.round((rgba[0] * sa + (dst[di] ?? 0) * daInv) / outA)
    dst[di + 1] = Math.round((rgba[1] * sa + (dst[di + 1] ?? 0) * daInv) / outA)
    dst[di + 2] = Math.round((rgba[2] * sa + (dst[di + 2] ?? 0) * daInv) / outA)
    dst[di + 3] = Math.round(outA * 255)
  }

  private blendPixelAt(src: Buffer, si: number, di: number): void {
    this.blendRgbaAt(di, [src[si] ?? 0, src[si + 1] ?? 0, src[si + 2] ?? 0, src[si + 3] ?? 0])
  }

  multiply(tint: RgbaColor): this {
    for (let i = 0; i < this.data.length; i += 4) {
      if ((this.data[i + 3] ?? 0) === 0) continue
      this.data[i] = Math.trunc(((this.data[i] ?? 0) * tint[0]) / 255)
      this.data[i + 1] = Math.trunc(((this.data[i + 1] ?? 0) * tint[1]) / 255)
      this.data[i + 2] = Math.trunc(((this.data[i + 2] ?? 0) * tint[2]) / 255)
    }
    return this
  }

  scaleAlpha(alpha: number): this {
    const clamped = Math.max(0, Math.min(1, alpha))
    for (let i = 3; i < this.data.length; i += 4) {
      this.data[i] = roundEven((this.data[i] ?? 0) * clamped)
    }
    return this
  }
}
