import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createJsonUiEngineHost } from '../src/index'
import { computeImagePatches } from '../src/pack/texture-layout'
import { Raster } from '../src/raster'

const tempDirs: string[] = []

function makeTempPack(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jsonui-cal-'))
  tempDirs.push(dir)
  mkdirSync(join(dir, 'ui'), { recursive: true })
  mkdirSync(join(dir, 'font'), { recursive: true })
  return dir
}

function paintGlyphSheet(
  cellSize: number,
  entries: ReadonlyArray<readonly [number, number]>
): Uint8Array {
  const sheet = new Raster(cellSize * 16, cellSize * 16)
  sheet.clear([0, 0, sheet.width, sheet.height], [0, 0, 0, 0])
  for (const [code, inkW] of entries) {
    const idx = code & 0xff
    const x0 = (idx & 0x0f) * cellSize
    const y0 = ((idx >> 4) & 0x0f) * cellSize
    sheet.clear([x0, y0 + 1, x0 + inkW, y0 + cellSize - 1], [255, 255, 255, 255])
  }
  return sheet.toPng()
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()
    if (d) rmSync(d, { recursive: true, force: true })
  }
})

describe('jsonui-engine Bedrock font & layout calibration', () => {
  it('matches Bedrock power-of-two font_size tiers (0.5 / 1 / 2 / 4) and font_scale_factor stacking', () => {
    const pack = makeTempPack()
    const doc = JSON.stringify({
      namespace: 'cal',
      main: {
        type: 'panel',
        size: [200, 120],
        controls: [
          { s: { type: 'label', text: '中文演示标题栏', font_size: 'small', localize: false } },
          { n: { type: 'label', text: '中文演示标题栏', font_size: 'normal', localize: false } },
          { l: { type: 'label', text: '演示栏', font_size: 'large', localize: false } },
          { xl: { type: 'label', text: '演栏', font_size: 'extra_large', localize: false } },
          {
            combo: {
              type: 'label',
              text: '演栏',
              font_size: 'large',
              font_scale_factor: 0.75,
              localize: false
            }
          }
        ]
      }
    })
    const host = createJsonUiEngineHost()
    const res = host.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'cal.json'),
      packRoot: pack,
      ref: 'cal.main',
      width: 200,
      height: 120,
      skipRaster: true
    })
    const byName = (n: string) => res.labels.find((l) => l.nodePath.endsWith(`/${n}`))!
    expect(byName('s').fontScale).toBeCloseTo(0.5, 4)
    expect(byName('s').h).toBeCloseTo(5, 2)
    expect(byName('n').fontScale).toBeCloseTo(1, 4)
    expect(byName('n').h).toBeCloseTo(10, 2)
    expect(byName('l').fontScale).toBeCloseTo(2, 4)
    expect(byName('l').h).toBeCloseTo(20, 2)
    expect(byName('xl').fontScale).toBeCloseTo(4, 4)
    expect(byName('xl').h).toBeCloseTo(40, 2)
    expect(byName('combo').fontScale).toBeCloseTo(1.5, 4)
    expect(byName('combo').h).toBeCloseTo(15, 2)
  })

  it('applies Bedrock whole-string Unicode fallback while exempting § codes and PUA icons', () => {
    const pack = makeTempPack()
    const asciiEntries = Array.from({ length: 95 }, (_, i) => [0x21 + i, 5] as const)
    writeFileSync(join(pack, 'font', 'default8.png'), paintGlyphSheet(8, asciiEntries))
    writeFileSync(
      join(pack, 'font', 'glyph_00.png'),
      paintGlyphSheet(
        16,
        Array.from({ length: 95 }, (_, i) => [0x21 + i, 6] as const)
      )
    )
    writeFileSync(join(pack, 'font', 'glyph_5B.png'), paintGlyphSheet(16, [[0x57, 14]]))
    writeFileSync(join(pack, 'font', 'glyph_E0.png'), paintGlyphSheet(16, [[0x00, 14]]))

    const doc = JSON.stringify({
      namespace: 'fb',
      main: {
        type: 'panel',
        size: [200, 100],
        controls: [
          { pure_ascii: { type: 'label', text: 'ABC123', localize: false } },
          { mixed_cjk: { type: 'label', text: '5字ABC', localize: false } },
          { formatted: { type: 'label', text: '§aABC§r §l123', localize: false } },
          { with_pua: { type: 'label', text: 'ABC \uE000 123', localize: false } }
        ]
      }
    })
    const host = createJsonUiEngineHost()
    const res = host.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'fb.json'),
      packRoot: pack,
      ref: 'fb.main',
      width: 200,
      height: 100,
      skipRaster: true
    })
    const byName = (n: string) => res.labels.find((l) => l.nodePath.endsWith(`/${n}`))!
    expect(byName('pure_ascii').resolvedFontType).toBe('default')
    expect(byName('mixed_cjk').resolvedFontType).toBe('unicode')
    expect(byName('formatted').resolvedFontType).toBe('default')
    expect(byName('with_pua').resolvedFontType).toBe('default')
    // 纯 ASCII 走 default8（trimW=5 -> (5/8+0.125)*8 = 6u/字，6 字共 36u）
    expect(byName('pure_ascii').w).toBeCloseTo(36, 2)
    // 含 CJK 时整段切到 unicode：ASCII '5','A','B','C' 走 glyph_00（4u）+ '字'（8u）= 24u
    expect(byName('mixed_cjk').w).toBeCloseTo(24, 2)
  })

  it('measures real glyph advances, multiline fixed-width wrap height, and line_padding accurately', () => {
    const pack = makeTempPack()
    // 为测试文本绘制字形页，统一 trimW=14（末字 '栏' 取 12 以覆盖非均匀字宽）
    const pages = new Map<string, Array<readonly [number, number]>>()
    for (const ch of '中文演示标题栏自动折行测试第一二三') {
      const cp = ch.codePointAt(0)!
      const page = (cp >> 8).toString(16).toUpperCase().padStart(2, '0')
      const list = pages.get(page) ?? []
      list.push([cp & 0xff, ch === '栏' ? 12 : 14])
      pages.set(page, list)
    }
    for (const [page, entries] of pages) {
      writeFileSync(join(pack, 'font', `glyph_${page}.png`), paintGlyphSheet(16, entries))
    }

    const doc = JSON.stringify({
      namespace: 'ml',
      main: {
        type: 'panel',
        size: [200, 150],
        controls: [
          {
            title_12: {
              type: 'label',
              text: '中文演示标题栏',
              font_scale_factor: 1.2,
              text_alignment: 'center',
              localize: false
            }
          },
          {
            wrap_52: {
              type: 'label',
              text: '中文演示标题栏自动折行测试',
              size: [52, 'default'],
              localize: false
            }
          },
          {
            lp0: {
              type: 'label',
              text: '第一行\n第二行\n第三行',
              line_padding: 0,
              localize: false
            }
          },
          {
            lp4: {
              type: 'label',
              text: '第一行\n第二行',
              line_padding: 4,
              localize: false
            }
          }
        ]
      }
    })
    const host = createJsonUiEngineHost()
    const res = host.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'ml.json'),
      packRoot: pack,
      ref: 'ml.main',
      width: 200,
      height: 150,
      skipRaster: true
    })
    const byName = (n: string) => res.labels.find((l) => l.nodePath.endsWith(`/${n}`))!
    // 6 字 * 8u + '栏' * 7u = 55u，乘以 1.2 缩放系数得 66u
    expect(byName('title_12').w).toBeCloseTo(66, 1)
    expect(byName('title_12').h).toBeCloseTo(12, 1)
    // 52u 每行容纳 6 个汉字，13 字折成 3 行，行高 10u 共 30u
    expect(byName('wrap_52').w).toBeCloseTo(52, 1)
    expect(byName('wrap_52').h).toBeCloseTo(30, 1)
    expect(byName('lp0').h).toBeCloseTo(30, 1)
    expect(byName('lp4').h).toBeCloseTo(28, 1)
  })

  it('shrinks nine-slice borders proportionally when target box is smaller than border sum', () => {
    const patches = computeImagePatches({
      sourceSize: [24, 24],
      baseSize: [24, 24],
      targetW: 10,
      targetH: 10,
      border: [8, 8, 8, 8],
      tiled: false,
      scale: 1,
      uv: null,
      uvSize: null
    })
    // 目标框小于边宽之和时，只保留 4 个互不重叠的 5x5 角块
    expect(patches).toHaveLength(4)
    for (const p of patches) {
      expect(p.dst[2]).toBe(5)
      expect(p.dst[3]).toBe(5)
      expect(p.dst[0] + p.dst[2]).toBeLessThanOrEqual(10)
      expect(p.dst[1] + p.dst[3]).toBeLessThanOrEqual(10)
    }
  })
})
