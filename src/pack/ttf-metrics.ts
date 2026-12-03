/** 轻量 TrueType/OpenType 水平字宽表解析：仅读取 head/hhea/maxp/cmap/hmtx 表，零外部依赖。 */
import { readFileSync, statSync } from 'node:fs'

const MAX_TTF_BYTES = 24 * 1024 * 1024

interface TableEntry {
  readonly offset: number
  readonly length: number
}

interface CmapFormat4 {
  readonly kind: 'fmt4'
  readonly endCodes: Uint16Array
  readonly startCodes: Uint16Array
  readonly idDeltas: Int16Array
  readonly idRangeOffsets: Uint16Array
  readonly glyphIdArray: Uint16Array
}

interface CmapFormat12 {
  readonly kind: 'fmt12'
  readonly starts: Uint32Array
  readonly ends: Uint32Array
  readonly glyphStarts: Uint32Array
}

type CmapLookup = CmapFormat4 | CmapFormat12

export interface TtfMetrics {
  readonly unitsPerEm: number
  advanceRatio(codePoint: number): number | null
}

function readTables(buf: Buffer): Map<string, TableEntry> | null {
  if (buf.length < 12) return null
  const numTables = buf.readUInt16BE(4)
  if (numTables === 0 || numTables > 128 || 12 + numTables * 16 > buf.length) return null
  const map = new Map<string, TableEntry>()
  for (let i = 0; i < numTables; i += 1) {
    const base = 12 + i * 16
    const tag = buf.toString('ascii', base, base + 4)
    const offset = buf.readUInt32BE(base + 8)
    const length = buf.readUInt32BE(base + 12)
    if (offset + length <= buf.length) map.set(tag, { offset, length })
  }
  return map
}

function parseCmapFormat4(buf: Buffer, subOffset: number): CmapFormat4 | null {
  if (subOffset + 14 > buf.length) return null
  const subLen = buf.readUInt16BE(subOffset + 2)
  if (subLen < 16 || subOffset + subLen > buf.length) return null
  const segCount = buf.readUInt16BE(subOffset + 6) >> 1
  const endBase = subOffset + 14
  const startBase = endBase + segCount * 2 + 2
  const deltaBase = startBase + segCount * 2
  const rangeBase = deltaBase + segCount * 2
  const glyphBase = rangeBase + segCount * 2
  if (glyphBase > subOffset + subLen) return null
  const endCodes = new Uint16Array(segCount)
  const startCodes = new Uint16Array(segCount)
  const idDeltas = new Int16Array(segCount)
  const idRangeOffsets = new Uint16Array(segCount)
  for (let i = 0; i < segCount; i += 1) {
    endCodes[i] = buf.readUInt16BE(endBase + i * 2)
    startCodes[i] = buf.readUInt16BE(startBase + i * 2)
    idDeltas[i] = buf.readInt16BE(deltaBase + i * 2)
    idRangeOffsets[i] = buf.readUInt16BE(rangeBase + i * 2)
  }
  const glyphCount = Math.floor((subOffset + subLen - glyphBase) / 2)
  const glyphIdArray = new Uint16Array(glyphCount)
  for (let i = 0; i < glyphCount; i += 1) {
    glyphIdArray[i] = buf.readUInt16BE(glyphBase + i * 2)
  }
  return { kind: 'fmt4', endCodes, startCodes, idDeltas, idRangeOffsets, glyphIdArray }
}

function parseCmapFormat12(buf: Buffer, subOffset: number): CmapFormat12 | null {
  if (subOffset + 16 > buf.length) return null
  const numGroups = buf.readUInt32BE(subOffset + 12)
  if (numGroups > 200_000 || subOffset + 16 + numGroups * 12 > buf.length) return null
  const starts = new Uint32Array(numGroups)
  const ends = new Uint32Array(numGroups)
  const glyphStarts = new Uint32Array(numGroups)
  for (let i = 0; i < numGroups; i += 1) {
    const off = subOffset + 16 + i * 12
    starts[i] = buf.readUInt32BE(off)
    ends[i] = buf.readUInt32BE(off + 4)
    glyphStarts[i] = buf.readUInt32BE(off + 8)
  }
  return { kind: 'fmt12', starts, ends, glyphStarts }
}

function isUnicodeEncoding(platform: number, encoding: number, fmt: number): boolean {
  if (platform === 0) return true
  return platform === 3 && ((fmt === 12 && encoding === 10) || (fmt === 4 && encoding === 1))
}

function parseCmap(buf: Buffer, entry: TableEntry): CmapLookup | null {
  if (entry.length < 4) return null
  const count = Math.min(64, buf.readUInt16BE(entry.offset + 2))
  let fmt4Off = -1
  let fmt12Off = -1
  for (let i = 0; i < count; i += 1) {
    const rec = entry.offset + 4 + i * 8
    if (rec + 8 > entry.offset + entry.length) break
    const subOff = entry.offset + buf.readUInt32BE(rec + 4)
    if (subOff + 2 > buf.length) continue
    const fmt = buf.readUInt16BE(subOff)
    if (!isUnicodeEncoding(buf.readUInt16BE(rec), buf.readUInt16BE(rec + 2), fmt)) continue
    if (fmt === 12) fmt12Off = subOff
    else if (fmt === 4) fmt4Off = subOff
  }
  if (fmt12Off >= 0) return parseCmapFormat12(buf, fmt12Off)
  return fmt4Off >= 0 ? parseCmapFormat4(buf, fmt4Off) : null
}

function lookupGlyphFmt4(cmap: CmapFormat4, cp: number): number | null {
  if (cp > 0xffff) return null
  let lo = 0
  let hi = cmap.endCodes.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const end = cmap.endCodes[mid] ?? 0
    const start = cmap.startCodes[mid] ?? 0xffff
    if (cp > end) lo = mid + 1
    else if (cp < start) hi = mid - 1
    else return resolveFmt4Segment(cmap, mid, cp)
  }
  return null
}

function resolveFmt4Segment(cmap: CmapFormat4, seg: number, cp: number): number | null {
  const start = cmap.startCodes[seg] ?? 0
  const delta = cmap.idDeltas[seg] ?? 0
  const rangeOff = cmap.idRangeOffsets[seg] ?? 0
  if (rangeOff === 0) return (cp + delta) & 0xffff
  const idx = (rangeOff >> 1) + (cp - start) - (cmap.idRangeOffsets.length - seg)
  const raw = cmap.glyphIdArray[idx]
  if (raw === undefined || raw === 0) return null
  return (raw + delta) & 0xffff
}

function lookupGlyphFmt12(cmap: CmapFormat12, cp: number): number | null {
  let lo = 0
  let hi = cmap.starts.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const start = cmap.starts[mid] ?? 0
    const end = cmap.ends[mid] ?? 0
    if (cp > end) lo = mid + 1
    else if (cp < start) hi = mid - 1
    else return (cmap.glyphStarts[mid] ?? 0) + (cp - start)
  }
  return null
}

function readHmtxAdvances(buf: Buffer, hmtx: TableEntry, numHMetrics: number): Uint16Array | null {
  if (numHMetrics <= 0 || numHMetrics > 65536 || hmtx.length < numHMetrics * 4) return null
  const out = new Uint16Array(numHMetrics)
  for (let i = 0; i < numHMetrics; i += 1) {
    out[i] = buf.readUInt16BE(hmtx.offset + i * 4)
  }
  return out
}

interface RequiredTables {
  readonly head: TableEntry
  readonly hhea: TableEntry
  readonly cmap: TableEntry
  readonly hmtx: TableEntry
}

function pickRequiredTables(buf: Buffer): RequiredTables | null {
  const tables = readTables(buf)
  const head = tables?.get('head')
  const hhea = tables?.get('hhea')
  const cmap = tables?.get('cmap')
  const hmtx = tables?.get('hmtx')
  if (!head || !hhea || !cmap || !hmtx) return null
  if (head.length < 20 || hhea.length < 36) return null
  return { head, hhea, cmap, hmtx }
}

function parseTtfBuffer(buf: Buffer): TtfMetrics | null {
  const req = pickRequiredTables(buf)
  if (!req) return null
  const unitsPerEm = buf.readUInt16BE(req.head.offset + 18)
  if (unitsPerEm === 0) return null
  const cmap = parseCmap(buf, req.cmap)
  const advances = cmap
    ? readHmtxAdvances(buf, req.hmtx, buf.readUInt16BE(req.hhea.offset + 34))
    : null
  if (!cmap || !advances) return null
  return {
    unitsPerEm,
    advanceRatio: (cp) => {
      const gid = cmap.kind === 'fmt12' ? lookupGlyphFmt12(cmap, cp) : lookupGlyphFmt4(cmap, cp)
      if (gid === null || gid === 0) return null
      const adv = advances[Math.min(gid, advances.length - 1)]
      return adv !== undefined ? adv / unitsPerEm : null
    }
  }
}

export function loadTtfMetrics(filePath: string): TtfMetrics | null {
  try {
    const st = statSync(filePath)
    if (!st.isFile() || st.size < 64 || st.size > MAX_TTF_BYTES) return null
    return parseTtfBuffer(readFileSync(filePath))
  } catch {
    return null
  }
}
