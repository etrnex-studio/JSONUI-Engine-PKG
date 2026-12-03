/** 离线无头文字光栅化：复用 ResourcePackStack 图集在 2x RGBA 缓冲中直接绘制真实可读文字。 */
import { GLYPH_GAP_RATIO, pageKeyForCodePoint, SPACE_ADVANCE_RATIO } from '../pack/font-metrics'
import type { ResourcePackStack } from '../pack/resource-pack-stack'
import type { SceneLabelDraw } from '../types'
import { Raster as RasterClass, type Raster, type RectBox, type RgbaColor } from './raster'

interface NodeGlyphSheet {
  readonly raster: Raster
  readonly cellW: number
  readonly cellH: number
  readonly bounds: ReadonlyArray<readonly [number, number]>
}

const MAX_GLYPH_SHEETS = 32
const MIN_FONT_SCALE = 0.1
const MAX_FONT_SCALE = 16
const MAX_GLYPH_DIM = 512

const sheetCache = new WeakMap<ResourcePackStack, Map<string, NodeGlyphSheet | null>>()

function colHasInk(
  raster: Raster,
  spec: { readonly x: number; readonly y0: number; readonly h: number }
): boolean {
  for (let ly = 0; ly < spec.h; ly += 1) {
    if ((raster.data[((spec.y0 + ly) * raster.width + spec.x) * 4 + 3] ?? 0) > 12) return true
  }
  return false
}

function scanCell(
  raster: Raster,
  spec: { readonly col: number; readonly row: number; readonly w: number; readonly h: number }
): readonly [number, number] {
  const x0 = spec.col * spec.w
  const y0 = spec.row * spec.h
  let minX = spec.w
  let maxX = -1
  for (let lx = 0; lx < spec.w; lx += 1) {
    if (!colHasInk(raster, { x: x0 + lx, y0, h: spec.h })) continue
    if (lx < minX) minX = lx
    if (lx > maxX) maxX = lx
  }
  return maxX >= minX ? [minX, maxX - minX + 1] : [0, Math.max(2, Math.round(spec.w * 0.4))]
}

function scanBounds(
  raster: Raster,
  cellW: number,
  cellH: number
): Array<readonly [number, number]> {
  const out: Array<readonly [number, number]> = []
  for (let row = 0; row < 16; row += 1) {
    for (let col = 0; col < 16; col += 1) {
      out.push(scanCell(raster, { col, row, w: cellW, h: cellH }))
    }
  }
  return out
}

function putSheetLru(
  map: Map<string, NodeGlyphSheet | null>,
  page: string,
  sheet: NodeGlyphSheet | null
): void {
  map.delete(page)
  map.set(page, sheet)
  while (map.size > MAX_GLYPH_SHEETS) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function getNodeGlyphSheet(stack: ResourcePackStack, page: string): NodeGlyphSheet | null {
  let map = sheetCache.get(stack)
  if (!map) {
    map = new Map()
    sheetCache.set(stack, map)
  }
  if (map.has(page)) {
    const hit = map.get(page) ?? null
    putSheetLru(map, page, hit)
    return hit
  }
  const file = stack.resolveGlyphSheetFile(page)
  if (!file) {
    putSheetLru(map, page, null)
    return null
  }
  try {
    const raster = RasterClass.open(file)
    const cellW = Math.max(1, Math.floor(raster.width / 16))
    const cellH = Math.max(1, Math.floor(raster.height / 16))
    const sheet: NodeGlyphSheet = { raster, cellW, cellH, bounds: scanBounds(raster, cellW, cellH) }
    putSheetLru(map, page, sheet)
    return sheet
  } catch {
    putSheetLru(map, page, null)
    return null
  }
}

function advanceOfCp(sheet: NodeGlyphSheet, cp: number, glyphH: number): number {
  if (cp === 0x20) return glyphH * SPACE_ADVANCE_RATIO
  const [, trimW] = sheet.bounds[cp & 0xff] ?? [0, Math.round(sheet.cellW * 0.5)]
  return (trimW / sheet.cellH + GLYPH_GAP_RATIO) * glyphH
}

function stripCodes(text: string): string {
  return text.replace(/§./gu, '')
}

function clampFontScale(raw: number): number {
  if (!Number.isFinite(raw)) return 1
  return Math.max(MIN_FONT_SCALE, Math.min(MAX_FONT_SCALE, raw))
}

function effectiveLabelFontType(l: SceneLabelDraw): string {
  return l.resolvedFontType ?? l.fontType
}

function wrapLabelLines(
  stack: ResourcePackStack,
  l: SceneLabelDraw,
  spec: { readonly fontScale: number; readonly glyphH: number }
): Array<{ readonly chars: string[]; readonly width: number }> {
  const maxW = l.w
  const fontType = effectiveLabelFontType(l)
  const out: Array<{ readonly chars: string[]; readonly width: number }> = []
  for (const rawLine of stripCodes(l.text).split('\n')) {
    let cur: string[] = []
    let curW = 0
    for (const ch of rawLine) {
      const cp = ch.codePointAt(0) ?? 0
      const page = pageKeyForCodePoint(cp, fontType)
      const sheet = page ? getNodeGlyphSheet(stack, page) : null
      const cw = sheet
        ? advanceOfCp(sheet, cp, spec.glyphH)
        : (cp > 0x7f ? 8 : fontType === 'unicode' ? 4 : 6) * spec.fontScale
      if (maxW > 0 && cur.length > 0 && curW + cw > maxW + 0.125) {
        out.push({ chars: cur, width: curW })
        cur = [ch]
        curW = cw
      } else {
        cur.push(ch)
        curW += cw
      }
    }
    out.push({ chars: cur, width: curW })
  }
  return out
}

function stampNodeGlyph(
  canvas: Raster,
  sheet: NodeGlyphSheet,
  spec: {
    readonly cp: number
    readonly dx: number
    readonly dy: number
    readonly dstH: number
    readonly clip: RectBox | null
    readonly tint: RgbaColor
    readonly alpha: number
  }
): void {
  if (spec.cp === 0x20) return
  const idx = spec.cp & 0xff
  const [minX, trimW] = sheet.bounds[idx] ?? [0, sheet.cellW]
  const sx = (idx & 0x0f) * sheet.cellW + minX
  const sy = ((idx >> 4) & 0x0f) * sheet.cellH
  const dstH = Math.max(1, Math.min(MAX_GLYPH_DIM, spec.dstH))
  const dstW = Math.max(1, Math.min(MAX_GLYPH_DIM, Math.round((trimW / sheet.cellH) * dstH)))
  const piece = sheet.raster
    .crop([sx, sy, sx + trimW, sy + sheet.cellH])
    .resize({ width: dstW, height: dstH })
  canvas.paste({
    source: piece,
    dx: spec.dx,
    dy: spec.dy,
    blend: true,
    clip: spec.clip,
    tint: spec.tint,
    alpha: spec.alpha
  })
}

export function paintHeadlessLabel(
  canvas: Raster,
  stack: ResourcePackStack,
  opts: { readonly label: SceneLabelDraw; readonly scale: number; readonly clip: RectBox | null }
): void {
  const { label: l, scale, clip } = opts
  const fontScale = clampFontScale(l.fontScale)
  const glyphH = 8 * fontScale
  const lines = wrapLabelLines(stack, l, { fontScale, glyphH })
  const lineStep = 10 * fontScale + l.linePadding
  const tint: RgbaColor = [l.color[0], l.color[1], l.color[2], 255]
  const alpha = l.color[3] / 255
  const dstH = Math.max(1, Math.min(MAX_GLYPH_DIM, Math.round(glyphH * scale)))
  for (let row = 0; row < lines.length; row += 1) {
    const line = lines[row]
    if (!line) continue
    let cursorX =
      l.align === 'center'
        ? l.x + (l.w - line.width) / 2
        : l.align === 'right'
          ? l.x + l.w - line.width
          : l.x
    const fontType = effectiveLabelFontType(l)
    const y = Math.round((l.y + 1 * fontScale + row * lineStep) * scale)
    for (const ch of line.chars) {
      const cp = ch.codePointAt(0) ?? 0
      const page = pageKeyForCodePoint(cp, fontType)
      const sheet = page ? getNodeGlyphSheet(stack, page) : null
      if (!sheet) {
        cursorX += (cp > 0x7f ? 8 : fontType === 'unicode' ? 4 : 6) * fontScale
        continue
      }
      stampNodeGlyph(canvas, sheet, {
        cp,
        dx: Math.round(cursorX * scale),
        dy: y,
        dstH,
        clip,
        tint,
        alpha
      })
      cursorX += advanceOfCp(sheet, cp, glyphH)
    }
  }
}
