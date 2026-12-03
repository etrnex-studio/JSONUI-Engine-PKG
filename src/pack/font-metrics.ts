/** 统一字库度量与基岩版回退引擎：解析 font_metadata、扫描位图字宽、处理整段 Unicode 回退与多行折行度量。 */
import { existsSync, readFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { parseJsonc } from '../core'
import { isRealPathInside } from '../core/safe-path'
import { Raster } from '../raster'
import type { ResourcePackStack } from './resource-pack-stack'
import { loadTtfMetrics, type TtfMetrics } from './ttf-metrics'

const BASE_GLYPH_HEIGHT = 8
const BASE_LINE_HEIGHT = 10
export const SPACE_ADVANCE_RATIO = 0.5
export const GLYPH_GAP_RATIO = 0.125

const MAX_SHEET_METRICS = 32
const MAX_TTF_CACHE = 8
const WRAP_EPSILON = 0.125
const TTF_EXTS = new Set(['.ttf', '.otf'])

const DEVPACK_TTF_ALIASES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['FZLTH_GBK.TTF', ['smooth', 'SmoothFontLatin', 'FZLTHJW_1']],
  ['FZLTZCH_GBK.TTF', ['FZLTZHJW_2']],
  ['HYLLHJ.ttf', ['HanYiLiLiangHeiJian']],
  ['MinecraftTen.ttf', ['MinecraftTen', 'MinecraftTenOriginal']],
  ['MC_TEN.ttf', ['MC_TEN']],
  ['MC_SEVEN.ttf', ['MinecraftSeven', 'MC_SEVEN']],
  ['MC_FIVE.ttf', ['MinecraftFive', 'MC_FIVE']],
  ['Mojangles.ttf', ['Mojangles']],
  ['MINECRAFT_CHINESE.TTF', ['MINECRAFT_CHINESE']]
]

interface SheetMetrics {
  readonly cellW: number
  readonly cellH: number
  readonly trimWidths: Uint8Array
  readonly hasInk: Uint8Array
}

interface RawFontMeta {
  readonly fonts?: ReadonlyArray<{
    readonly font_format?: string
    readonly font_name?: string
    readonly font_file?: string
  }>
  readonly font_aliases?: ReadonlyArray<{
    readonly alias?: string
    readonly fonts?: ReadonlyArray<string | { readonly font_reference?: string }>
  }>
}

export interface MeasuredLabelLayout {
  readonly effectiveFontType: string
  readonly width: number
  readonly height: number
  readonly lineCount: number
}

function isPuaCodePoint(cp: number): boolean {
  return cp >= 0xe000 && cp <= 0xf8ff
}

function isBuiltinGlyphFont(fontType: string): boolean {
  return fontType === 'default' || fontType === 'unicode' || fontType === 'rune'
}

export function pageKeyForCodePoint(cp: number, fontType: string): string | null {
  if (cp < 0x20 || cp > 0xffff) return null
  if (fontType === 'rune' && cp <= 0xff) return 'ascii_sga'
  if (fontType === 'default' && cp <= 0x7e) return 'default8'
  return (cp >> 8).toString(16).toUpperCase().padStart(2, '0')
}

function colHasInk(
  raster: Raster,
  spec: { readonly x: number; readonly y0: number; readonly h: number }
): boolean {
  for (let ly = 0; ly < spec.h; ly += 1) {
    if ((raster.data[((spec.y0 + ly) * raster.width + spec.x) * 4 + 3] ?? 0) > 12) return true
  }
  return false
}

function scanSheetMetrics(raster: Raster): SheetMetrics {
  const cellW = Math.max(1, Math.floor(raster.width / 16))
  const cellH = Math.max(1, Math.floor(raster.height / 16))
  const trimWidths = new Uint8Array(256)
  const hasInk = new Uint8Array(256)
  const emptyW = Math.min(255, Math.max(2, Math.round(cellW * 0.4)))
  for (let idx = 0; idx < 256; idx += 1) {
    const x0 = (idx & 0x0f) * cellW
    const y0 = ((idx >> 4) & 0x0f) * cellH
    let minX = cellW
    let maxX = -1
    for (let lx = 0; lx < cellW; lx += 1) {
      if (!colHasInk(raster, { x: x0 + lx, y0, h: cellH })) continue
      if (lx < minX) minX = lx
      if (lx > maxX) maxX = lx
    }
    if (maxX >= minX) {
      trimWidths[idx] = Math.min(255, maxX - minX + 1)
      hasInk[idx] = 1
    } else {
      trimWidths[idx] = emptyW
    }
  }
  return { cellW, cellH, trimWidths, hasInk }
}

function extractAliasNames(
  raw: ReadonlyArray<string | { readonly font_reference?: string }>
): string[] {
  const out: string[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item) out.push(item)
    else if (item && typeof item === 'object' && typeof item.font_reference === 'string') {
      out.push(item.font_reference)
    }
  }
  return out
}

function readFontMetadata(root: string): RawFontMeta | null {
  const metaPath = join(root, 'font', 'font_metadata.json')
  if (!existsSync(metaPath)) return null
  try {
    const parsed = parseJsonc(readFileSync(metaPath, 'utf8'))
    return parsed && typeof parsed === 'object' ? (parsed as RawFontMeta) : null
  } catch {
    return null
  }
}

function loadBuiltinTtfBindings(
  builtinFontsDir: string | null,
  ttfFiles: Map<string, string>,
  aliases: Map<string, readonly string[]>
): void {
  if (!builtinFontsDir) return
  for (const [fileName, names] of DEVPACK_TTF_ALIASES) {
    const primary = names[0]
    const full = join(builtinFontsDir, fileName)
    if (!primary || !existsSync(full)) continue
    ttfFiles.set(primary, full)
    for (const alias of names) {
      if (!aliases.has(alias)) aliases.set(alias, [primary])
    }
  }
}

function registerPackFontFiles(
  root: string,
  entries: NonNullable<RawFontMeta['fonts']>,
  ttfFiles: Map<string, string>
): void {
  for (const entry of entries) {
    if (!entry.font_name || !entry.font_file) continue
    if (entry.font_format?.toLowerCase() === 'bitmap') continue
    const full = resolve(root, entry.font_file)
    if (!TTF_EXTS.has(extname(full).toLowerCase()) || !isRealPathInside(root, full)) continue
    ttfFiles.set(entry.font_name, full)
  }
}

function registerPackFontAliases(
  items: NonNullable<RawFontMeta['font_aliases']>,
  ttfFiles: Map<string, string>,
  aliases: Map<string, readonly string[]>
): void {
  for (const item of items) {
    if (!item.alias || !Array.isArray(item.fonts) || item.fonts.length === 0) continue
    const refs = extractAliasNames(item.fonts).filter((n) => ttfFiles.has(n))
    if (refs.length > 0) aliases.set(item.alias, refs)
  }
}

function mergePackFontMeta(
  root: string,
  ttfFiles: Map<string, string>,
  aliases: Map<string, readonly string[]>
): void {
  const meta = readFontMetadata(root)
  if (!meta) return
  if (meta.fonts) registerPackFontFiles(root, meta.fonts, ttfFiles)
  if (meta.font_aliases) registerPackFontAliases(meta.font_aliases, ttfFiles, aliases)
}

function loadFontBindings(stack: ResourcePackStack): {
  readonly ttfFiles: Map<string, string>
  readonly aliases: Map<string, readonly string[]>
} {
  const ttfFiles = new Map<string, string>()
  const aliases = new Map<string, readonly string[]>()
  loadBuiltinTtfBindings(stack.builtinFontsDir, ttfFiles, aliases)
  for (const root of stack.fontPackRoots()) mergePackFontMeta(root, ttfFiles, aliases)
  return { ttfFiles, aliases }
}

function putLru<T>(
  map: Map<string, T>,
  entry: { readonly key: string; readonly value: T },
  limit: number
): void {
  map.delete(entry.key)
  map.set(entry.key, entry.value)
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function advanceOfSheet(sheet: SheetMetrics, cp: number, glyphH: number): number {
  if (cp === 0x20) return glyphH * SPACE_ADVANCE_RATIO
  const trimW = sheet.trimWidths[cp & 0xff] ?? Math.round(sheet.cellW * 0.5)
  return (trimW / sheet.cellH + GLYPH_GAP_RATIO) * glyphH
}

function needsWholeStringUnicodeFallback(text: string, default8: SheetMetrics | null): boolean {
  const chars = [...text]
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]
    if (ch === undefined) continue
    if (ch === '§' && i + 1 < chars.length) {
      i += 1
      continue
    }
    const cp = ch.codePointAt(0) ?? 0
    if (cp <= 0x20 || isPuaCodePoint(cp)) continue
    if (cp > 0x7e) return true
    if (default8 && (default8.hasInk[cp] ?? 0) === 0) return true
  }
  return false
}

export class FontMetricsStore {
  private readonly stack: ResourcePackStack
  private readonly ttfFiles: Map<string, string>
  private readonly aliases: Map<string, readonly string[]>
  private readonly sheets = new Map<string, SheetMetrics | null>()
  private readonly ttfCache = new Map<string, TtfMetrics | null>()

  constructor(stack: ResourcePackStack) {
    this.stack = stack
    const loaded = loadFontBindings(stack)
    this.ttfFiles = loaded.ttfFiles
    this.aliases = loaded.aliases
  }

  hasTtfOverride(fontType: string): boolean {
    const refs = this.aliases.get(fontType)
    if (refs && refs.some((n) => this.ttfFiles.has(n))) return true
    return this.ttfFiles.has(fontType)
  }

  resolveEffectiveFontType(text: string, fontType: string): string {
    if (fontType !== 'default') return fontType
    if (this.hasTtfOverride('default')) return 'default'
    const default8 = this.getSheetMetrics('default8')
    return needsWholeStringUnicodeFallback(text, default8) ? 'unicode' : 'default'
  }

  private getSheetMetrics(page: string): SheetMetrics | null {
    if (this.sheets.has(page)) {
      const hit = this.sheets.get(page) ?? null
      putLru(this.sheets, { key: page, value: hit }, MAX_SHEET_METRICS)
      return hit
    }
    const file = this.stack.resolveGlyphSheetFile(page)
    if (!file) {
      putLru(this.sheets, { key: page, value: null }, MAX_SHEET_METRICS)
      return null
    }
    try {
      const metrics = scanSheetMetrics(Raster.open(file))
      putLru(this.sheets, { key: page, value: metrics }, MAX_SHEET_METRICS)
      return metrics
    } catch {
      putLru(this.sheets, { key: page, value: null }, MAX_SHEET_METRICS)
      return null
    }
  }

  private resolveTtfAdvance(fontType: string, cp: number, glyphH: number): number | null {
    const refs = this.aliases.get(fontType) ?? [fontType]
    for (const name of refs) {
      const file = this.ttfFiles.get(name)
      if (!file) continue
      let ttf = this.ttfCache.get(file)
      if (ttf === undefined) {
        ttf = loadTtfMetrics(file)
        putLru(this.ttfCache, { key: file, value: ttf }, MAX_TTF_CACHE)
      }
      const ratio = ttf?.advanceRatio(cp)
      if (ratio !== null && ratio !== undefined) return ratio * glyphH
    }
    return null
  }

  private measureCharAdvance(spec: {
    readonly cp: number
    readonly effectiveFontType: string
    readonly useAtlas: boolean
    readonly bold: boolean
    readonly fontScale: number
  }): number {
    const { cp, effectiveFontType, useAtlas, bold, fontScale } = spec
    const glyphH = BASE_GLYPH_HEIGHT * fontScale
    const boldExtra = bold && cp !== 0x20 ? GLYPH_GAP_RATIO * glyphH : 0
    if (cp === 0x20) return glyphH * SPACE_ADVANCE_RATIO
    if (useAtlas || isPuaCodePoint(cp)) {
      const page = pageKeyForCodePoint(cp, useAtlas ? effectiveFontType : 'unicode')
      const sheet = page ? this.getSheetMetrics(page) : null
      if (sheet) return advanceOfSheet(sheet, cp, glyphH) + boldExtra
    } else {
      const ttfAdv = this.resolveTtfAdvance(effectiveFontType, cp, glyphH)
      if (ttfAdv !== null) return ttfAdv + boldExtra
    }
    const fallback = (cp > 0x7f ? 8 : effectiveFontType === 'unicode' ? 4 : 6) * fontScale
    return fallback + boldExtra
  }

  private tokenizeStyledChars(text: string): Array<readonly [string, boolean]> {
    const out: Array<readonly [string, boolean]> = []
    const chars = [...text]
    let bold = false
    for (let i = 0; i < chars.length; i += 1) {
      const ch = chars[i]
      if (ch === undefined || ch === '\r') continue
      if (ch === '§' && i + 1 < chars.length) {
        const code = (chars[i + 1] ?? '').toLowerCase()
        if (code === 'l') bold = true
        else if (code === 'r') bold = false
        i += 1
        continue
      }
      out.push([ch, bold])
    }
    return out
  }

  measureLabel(input: {
    readonly text: string
    readonly fontType: string
    readonly fontScale: number
    readonly maxWidth?: number
    readonly linePadding?: number
  }): MeasuredLabelLayout {
    const effectiveFontType = this.resolveEffectiveFontType(input.text, input.fontType)
    const useAtlas =
      isBuiltinGlyphFont(effectiveFontType) && !this.hasTtfOverride(effectiveFontType)
    const maxW = input.maxWidth ?? 0
    const linePad = input.linePadding ?? 0
    let curW = 0
    let maxLineW = 0
    let lineCount = 1
    for (const [ch, bold] of this.tokenizeStyledChars(input.text)) {
      if (ch === '\n') {
        maxLineW = Math.max(maxLineW, curW)
        curW = 0
        lineCount += 1
        continue
      }
      const cw = this.measureCharAdvance({
        cp: ch.codePointAt(0) ?? 0,
        effectiveFontType,
        useAtlas,
        bold,
        fontScale: input.fontScale
      })
      if (maxW > 0 && curW > 0 && curW + cw > maxW + WRAP_EPSILON) {
        maxLineW = Math.max(maxLineW, curW)
        curW = cw
        lineCount += 1
      } else {
        curW += cw
      }
    }
    maxLineW = Math.max(maxLineW, curW)
    const lineStep = BASE_LINE_HEIGHT * input.fontScale + linePad
    return { effectiveFontType, width: maxLineW, height: lineCount * lineStep, lineCount }
  }
}
