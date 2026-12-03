/** 分层纹理缓存与九宫格 sidecar 读取：通过 ResourcePackStack 按高到低优先级独立查找贴图与元数据。 */
import { readFileSync, statSync } from 'node:fs'
import { isRecord, parseJsonc } from '../document/jsonc'
import { Raster, type RectBox } from '../renderer/raster'
import { ResourcePackStack } from './resource-pack-stack'
import { computeImagePatches, fitImageTargetRect, normalizeBorder } from './texture-layout'

interface TextureSidecar {
  readonly nineslice_size?: number | readonly number[]
  readonly base_size?: readonly [number, number]
}

interface CachedTexture {
  readonly raster: Raster
  readonly sidecar: TextureSidecar | null
}

const MAX_SIDECAR_BYTES = 2 * 1024 * 1024
const MAX_SPRITE_CACHE = 128
const MAX_SPRITE_BYTES = 12 * 1024 * 1024
const MAX_TEXTURE_BYTES = 16 * 1024 * 1024
const MAX_NULL_CACHE = 512

function readSidecarFile(sidecarFile: string | null): TextureSidecar | null {
  if (!sidecarFile) return null
  try {
    if (statSync(sidecarFile).size > MAX_SIDECAR_BYTES) return null
    const raw = parseJsonc(readFileSync(sidecarFile, 'utf8'))
    return isRecord(raw) ? (raw as TextureSidecar) : null
  } catch {
    return null
  }
}

function validBaseSize(
  raw: readonly [number, number] | undefined,
  fallback: readonly [number, number]
): readonly [number, number] {
  if (!Array.isArray(raw) || raw.length !== 2) return fallback
  const bw = Number(raw[0])
  const bh = Number(raw[1])
  if (!Number.isFinite(bw) || !Number.isFinite(bh) || bw <= 0 || bh <= 0) return fallback
  return [bw, bh]
}

export class TextureStore {
  private readonly cache = new Map<string, CachedTexture | null>()
  private readonly spriteCache = new Map<string, Raster>()
  private textureBytes = 0
  private spriteBytes = 0
  private nullEntries = 0
  readonly missing = new Set<string>()
  readonly stack: ResourcePackStack

  constructor(stackOrRoots: ResourcePackStack | readonly string[]) {
    this.stack =
      stackOrRoots instanceof ResourcePackStack
        ? stackOrRoots
        : new ResourcePackStack({
            baseOrderedRoots: [...stackOrRoots].reverse(),
            projectOrderedRoots: [],
            builtinFontsDir: null
          })
  }

  get(texture: string): CachedTexture | null {
    if (this.cache.has(texture)) {
      const hit = this.cache.get(texture) ?? null
      this.cache.delete(texture)
      this.cache.set(texture, hit)
      if (hit === null) this.missing.add(texture)
      return hit
    }
    const file = this.stack.resolveTextureFile(texture)
    if (!file) {
      this.missing.add(texture)
      this.putMissing(texture)
      return null
    }
    try {
      const sidecar = readSidecarFile(this.stack.resolveTextureSidecar(texture))
      const entry: CachedTexture = { raster: Raster.open(file), sidecar }
      this.putTexture(texture, entry)
      return entry
    } catch {
      this.missing.add(texture)
      this.putMissing(texture)
      return null
    }
  }

  private putMissing(key: string): void {
    this.cache.set(key, null)
    this.nullEntries += 1
    while (this.nullEntries > MAX_NULL_CACHE) {
      let evicted = false
      for (const [k, v] of this.cache) {
        if (v === null) {
          this.cache.delete(k)
          this.nullEntries -= 1
          evicted = true
          break
        }
      }
      if (!evicted) break
    }
  }

  private putTexture(key: string, entry: CachedTexture): void {
    const size = entry.raster.data.byteLength
    if (size > MAX_TEXTURE_BYTES / 2) return
    this.cache.set(key, entry)
    this.textureBytes += size
    while (this.textureBytes > MAX_TEXTURE_BYTES && this.cache.size > 0) {
      const oldest = this.cache.keys().next().value
      if (oldest === undefined || oldest === key) break
      const prev = this.cache.get(oldest)
      this.cache.delete(oldest)
      if (prev) this.textureBytes -= prev.raster.data.byteLength
      else this.nullEntries = Math.max(0, this.nullEntries - 1)
    }
  }

  hasNineSlice(texture: string, controlBorder: number | readonly number[] | null): boolean {
    if (normalizeBorder(controlBorder) !== null) return true
    return normalizeBorder(this.get(texture)?.sidecar?.nineslice_size) !== null
  }

  renderImage(options: {
    readonly texture: string
    readonly width: number
    readonly height: number
    readonly border: number | readonly number[] | null
    readonly tiled: boolean | 'x' | 'y'
    readonly tiledScale?: readonly [number, number] | null
    readonly scale: number
    readonly fill: boolean
    readonly keepRatio: boolean
    readonly uv: readonly [number, number] | null
    readonly uvSize: readonly [number, number] | null
    readonly mutable?: boolean
  }): Raster | null {
    const entry = this.get(options.texture)
    if (!entry || options.width <= 0 || options.height <= 0) return null
    const spriteKey = buildSpriteKey(options)
    const cached = this.spriteCache.get(spriteKey)
    if (cached) {
      this.spriteCache.delete(spriteKey)
      this.spriteCache.set(spriteKey, cached)
      return options.mutable ? cached.clone() : cached
    }
    const sprite = buildImageSprite(entry, options)
    this.putSprite(spriteKey, sprite)
    return options.mutable ? sprite.clone() : sprite
  }

  resolveLogicalPatches(options: {
    readonly texture: string
    readonly width: number
    readonly height: number
    readonly border: number | readonly number[] | null
    readonly tiled: boolean | 'x' | 'y'
    readonly tiledScale?: readonly [number, number] | null
    readonly fill: boolean
    readonly keepRatio: boolean
    readonly uv: readonly [number, number] | null
    readonly uvSize: readonly [number, number] | null
  }): {
    readonly dx: number
    readonly dy: number
    readonly patches: ReturnType<typeof computeImagePatches>
  } | null {
    const entry = this.get(options.texture)
    if (!entry || options.width <= 0 || options.height <= 0) return null
    const rawBorder = pickBorder(options.border, entry.sidecar)
    const fit = fitImageTargetRect({
      boxW: options.width,
      boxH: options.height,
      srcW: options.uvSize?.[0] || entry.raster.width,
      srcH: options.uvSize?.[1] || entry.raster.height,
      fill: options.fill,
      keepRatio: options.keepRatio,
      hasNineSlice: normalizeBorder(rawBorder) !== null,
      tiled: Boolean(options.tiled)
    })
    const patches = computeImagePatches({
      sourceSize: [entry.raster.width, entry.raster.height],
      baseSize: validBaseSize(entry.sidecar?.base_size, [entry.raster.width, entry.raster.height]),
      targetW: fit.dw,
      targetH: fit.dh,
      border: rawBorder,
      tiled: options.tiled,
      tiledScale: options.tiledScale,
      scale: 1,
      uv: options.uv,
      uvSize: options.uvSize
    })
    return { dx: fit.dx, dy: fit.dy, patches }
  }

  private putSprite(key: string, sprite: Raster): void {
    const size = sprite.data.byteLength
    if (size > MAX_SPRITE_BYTES / 2) return
    this.spriteCache.set(key, sprite)
    this.spriteBytes += size
    while (
      (this.spriteCache.size > MAX_SPRITE_CACHE || this.spriteBytes > MAX_SPRITE_BYTES) &&
      this.spriteCache.size > 1
    ) {
      const oldest = this.spriteCache.keys().next().value
      if (oldest === undefined) break
      const prev = this.spriteCache.get(oldest)
      this.spriteCache.delete(oldest)
      if (prev) this.spriteBytes -= prev.data.byteLength
    }
  }
}

function buildImageSprite(
  entry: CachedTexture,
  options: {
    readonly width: number
    readonly height: number
    readonly border: number | readonly number[] | null
    readonly tiled: boolean | 'x' | 'y'
    readonly tiledScale?: readonly [number, number] | null
    readonly scale: number
    readonly fill: boolean
    readonly keepRatio: boolean
    readonly uv: readonly [number, number] | null
    readonly uvSize: readonly [number, number] | null
  }
): Raster {
  const rawBorder = pickBorder(options.border, entry.sidecar)
  const fit = fitImageTargetRect({
    boxW: options.width,
    boxH: options.height,
    srcW: options.uvSize?.[0] || entry.raster.width,
    srcH: options.uvSize?.[1] || entry.raster.height,
    fill: options.fill,
    keepRatio: options.keepRatio,
    hasNineSlice: normalizeBorder(rawBorder) !== null,
    tiled: Boolean(options.tiled)
  })
  const patches = computeImagePatches({
    sourceSize: [entry.raster.width, entry.raster.height],
    baseSize: validBaseSize(entry.sidecar?.base_size, [entry.raster.width, entry.raster.height]),
    targetW: fit.dw,
    targetH: fit.dh,
    border: rawBorder,
    tiled: options.tiled,
    tiledScale: options.tiledScale,
    scale: options.scale,
    uv: options.uv,
    uvSize: options.uvSize
  })
  return compositePatches(entry.raster, patches, {
    width: options.width,
    height: options.height,
    dx: fit.dx,
    dy: fit.dy
  })
}

function buildSpriteKey(opts: {
  readonly texture: string
  readonly width: number
  readonly height: number
  readonly border: number | readonly number[] | null
  readonly tiled: boolean | 'x' | 'y'
  readonly tiledScale?: readonly [number, number] | null
  readonly scale: number
  readonly fill: boolean
  readonly keepRatio: boolean
  readonly uv: readonly [number, number] | null
  readonly uvSize: readonly [number, number] | null
}): string {
  const b = Array.isArray(opts.border) ? opts.border.join(',') : String(opts.border ?? '')
  const ts = opts.tiledScale ? `${opts.tiledScale[0]},${opts.tiledScale[1]}` : ''
  const uv = opts.uv ? `${opts.uv[0]},${opts.uv[1]}` : ''
  const uvs = opts.uvSize ? `${opts.uvSize[0]},${opts.uvSize[1]}` : ''
  return `${opts.texture}|${opts.width}x${opts.height}|${b}|${String(opts.tiled)}:${ts}|${opts.scale}|${opts.fill ? 1 : 0}${opts.keepRatio ? 1 : 0}|${uv}|${uvs}`
}

function pickBorder(
  explicit: number | readonly number[] | null,
  sidecar: TextureSidecar | null
): number | readonly number[] | null {
  return normalizeBorder(explicit) !== null ? explicit : (sidecar?.nineslice_size ?? null)
}

function compositePatches(
  source: Raster,
  patches: ReturnType<typeof computeImagePatches>,
  target: {
    readonly width: number
    readonly height: number
    readonly dx: number
    readonly dy: number
  }
): Raster {
  const out = new Raster(target.width, target.height)
  const clip: RectBox = [0, 0, target.width, target.height]
  const tileCache = new Map<string, Raster>()
  for (const p of patches) {
    const dw = Math.max(1, Math.round(p.dst[2]))
    const dh = Math.max(1, Math.round(p.dst[3]))
    const key = `${p.src[0]},${p.src[1]},${p.src[2]},${p.src[3]}|${dw}x${dh}|${p.flipX ? 1 : 0}${p.flipY ? 1 : 0}`
    let piece = tileCache.get(key)
    if (!piece) {
      piece = source
        .crop([p.src[0], p.src[1], p.src[0] + p.src[2], p.src[1] + p.src[3]])
        .resize({ width: dw, height: dh, flipX: p.flipX, flipY: p.flipY })
      tileCache.set(key, piece)
    }
    out.paste({ source: piece, dx: target.dx + p.dst[0], dy: target.dy + p.dst[1], clip })
  }
  return out
}
