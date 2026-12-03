import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyNodeMutation,
  createJsonUiEngineHost,
  createResourcePackStack,
  parseDocumentTree,
  parseJsonc
} from '../src/index'
import { loadLangTable, loadPreviewState } from '../src/pack/preview-state'
import { computeImagePatches, MAX_TILES } from '../src/pack/texture-layout'
import { Raster } from '../src/raster'
import { evalCondition, evalExpression } from '../src/templates/expression'
import { UiIndex } from '../src/templates/templates'

const tempDirs: string[] = []
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeTempPack(): string {
  const dir = makeTempDir('nw-jsonui-sec-')
  mkdirSync(join(dir, 'textures', 'ui'), { recursive: true })
  mkdirSync(join(dir, 'ui'), { recursive: true })
  const tex = new Raster(8, 8)
  tex.clear([0, 0, 8, 8], [60, 140, 220, 255])
  writeFileSync(join(dir, 'textures', 'ui', 'box.png'), tex.toPng())
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('path traversal & symlink protection', () => {
  it('rejects .., ., null bytes, drive prefixes, and invalid glyph pages in ResourcePackStack', () => {
    const pack = makeTempPack()
    const outside = makeTempDir('nw-jsonui-outside-')
    const secret = new Raster(4, 4)
    writeFileSync(join(outside, 'secret.png'), secret.toPng())
    writeFileSync(join(pack, 'escape.png'), secret.toPng())
    mkdirSync(join(pack, 'font'), { recursive: true })
    writeFileSync(join(pack, 'font', 'default8.png'), secret.toPng())
    writeFileSync(join(pack, 'font', 'glyph_4E.png'), secret.toPng())

    const stack = createResourcePackStack({ activePackRoot: pack })
    expect(stack.resolveTextureFile('textures/ui/box')).not.toBeNull()
    expect(stack.resolveTextureFile('../escape')).toBeNull()
    expect(stack.resolveTextureFile('textures/ui/../../escape')).toBeNull()
    expect(stack.resolveTextureFile('./textures/ui/box')).toBeNull()
    expect(stack.resolveTextureFile('textures/ui/box\0.png')).toBeNull()
    expect(stack.resolveTextureFile('C:/Windows/win.ini')).toBeNull()
    expect(stack.resolveTextureSidecar('../secret')).toBeNull()

    expect(stack.resolveGlyphSheetFile('default8')).not.toBeNull()
    expect(stack.resolveGlyphSheetFile('4e')).not.toBeNull()
    expect(stack.resolveGlyphSheetFile('../escape')).toBeNull()
    expect(stack.resolveGlyphSheetFile('ZZ')).toBeNull()
  })

  it('blocks _ui_defs.json path traversal and cross-drive entries', () => {
    const parent = makeTempDir('nw-jsonui-uidefs-')
    const pack = join(parent, 'pack')
    mkdirSync(join(pack, 'ui'), { recursive: true })
    writeFileSync(
      join(parent, 'outside.json'),
      JSON.stringify({ namespace: 'escaped', leaked: { type: 'panel' } })
    )
    writeFileSync(
      join(pack, 'ui', 'valid.json'),
      JSON.stringify({ namespace: 'safe', main: { type: 'panel' } })
    )
    writeFileSync(
      join(pack, 'ui', '_ui_defs.json'),
      JSON.stringify({
        ui_defs: ['../outside.json', '../../outside.json', 'Z:/other_drive/evil.json', 'valid.json']
      })
    )
    const idx = new UiIndex()
    const refs = idx.loadDirectory(join(pack, 'ui'))
    expect(refs).toEqual(['safe.main'])
    expect(idx.defs.has('escaped.leaked')).toBe(false)
  })

  it('rejects symlinks escaping the pack root when filesystem permits symlinks', () => {
    const pack = makeTempPack()
    const outside = makeTempDir('nw-jsonui-sym-')
    const secret = new Raster(4, 4)
    const outsidePng = join(outside, 'secret.png')
    writeFileSync(outsidePng, secret.toPng())
    const linkPath = join(pack, 'textures', 'ui', 'sym_escape.png')
    let created = false
    try {
      symlinkSync(outsidePng, linkPath)
      created = true
    } catch {
      // Windows 无管理员/开发者模式时跳过符号链接创建
    }
    if (!created) return
    const stack = createResourcePackStack({ activePackRoot: pack })
    expect(stack.resolveTextureFile('textures/ui/sym_escape')).toBeNull()
  })
})

describe('prototype pollution protection', () => {
  it('strips __proto__, constructor, and prototype in parseJsonc, previewState, lang, and UiIndex', () => {
    const parsed = parseJsonc(
      '{"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2},"ok":1}'
    ) as Record<string, unknown>
    expect(Object.hasOwn(parsed, '__proto__')).toBe(false)
    expect(Object.hasOwn(parsed, 'constructor')).toBe(false)
    expect(Object.hasOwn(parsed, 'prototype')).toBe(false)
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()

    const pack = makeTempPack()
    writeFileSync(
      join(pack, 'preview_state.json'),
      '{"ns.main":{"variables":{"__proto__":{"x":1},"$a":2},"bindings":{"constructor":"bad","#b":true},"controls":{"prototype":{"v":1}}}}'
    )
    mkdirSync(join(pack, 'texts'), { recursive: true })
    writeFileSync(join(pack, 'texts', 'en_US.lang'), '__proto__=bad\nconstructor=bad\nhello=Hi\n')

    const state = loadPreviewState({ packRoot: pack, ref: 'ns.main' })
    expect(Object.hasOwn(state.variables, '__proto__')).toBe(false)
    expect(state.variables['$a']).toBe(2)
    expect(Object.hasOwn(state.bindings, 'constructor')).toBe(false)
    expect(Object.hasOwn(state.controls, 'prototype')).toBe(false)

    const lang = loadLangTable([pack])
    expect(lang['hello']).toBe('Hi')
    expect(lang['__proto__']).toBeUndefined()
    expect(lang['constructor']).toBeUndefined()
  })
})

describe('templates: expansion budget, cycles, and mergeOriginOnResolve', () => {
  it('bounds billion-laughs DAG expansion cleanly without hanging or OOM', () => {
    const doc: Record<string, unknown> = {
      namespace: 'bomb',
      leaf: { type: 'panel', size: [4, 4] }
    }
    for (let i = 0; i < 16; i += 1) {
      const child = i === 0 ? 'leaf' : `lvl_${i - 1}`
      doc[`lvl_${i}`] = {
        type: 'panel',
        size: [10, 10],
        controls: [
          { [`a@${child}`]: {} },
          { [`b@${child}`]: {} },
          { [`c@${child}`]: {} },
          { [`d@${child}`]: {} }
        ]
      }
    }
    const idx = new UiIndex()
    idx.addDocument(doc)
    const result = idx.resolve({ ref: 'bomb.lvl_15' })
    expect(result).not.toBeNull()
    expect(idx.problems.some((p) => p.includes('上限'))).toBe(true)
  })

  it('detects circular inheritance without caching broken definitions', () => {
    const idx = new UiIndex()
    idx.addDocument({
      namespace: 'cyc',
      'a@cyc.b': { type: 'panel' },
      'b@cyc.a': { size: [10, 10] }
    })
    const res1 = idx.resolve({ ref: 'cyc.a' })
    expect(res1).not.toBeNull()
    expect(idx.problems.some((p) => p.includes('循环继承'))).toBe(true)

    idx.problems.length = 0
    idx.resolve({ ref: 'cyc.a' })
    expect(idx.problems.some((p) => p.includes('循环继承'))).toBe(true)
  })

  it('mergeOriginOnResolve preserves merged property_bag, variables, and modifications', () => {
    const idx = new UiIndex()
    idx.addDocument({
      namespace: 'merge_test',
      base_box: {
        type: 'panel',
        size: [100, 50],
        property_bag: { '#from_base': true },
        variables: [{ requires: true, $base_var: 'hello' }],
        controls: [{ c0: { type: 'label', text: '$base_var' } }],
        modifications: [
          {
            array_name: 'controls',
            operation: 'insert_back',
            value: { c1: { type: 'panel', size: [10, 10] } }
          }
        ]
      },
      main: {
        type: 'panel',
        size: [100, 50],
        controls: [
          {
            'inst@merge_test.base_box': {
              property_bag: { '#from_override': 42 },
              variables: [{ requires: true, $over_var: 'world' }],
              modifications: [
                {
                  array_name: 'controls',
                  operation: 'insert_back',
                  value: { c2: { type: 'label', text: '$over_var' } }
                }
              ]
            }
          }
        ]
      }
    })
    const resolved = idx.resolve({ ref: 'merge_test.main' })
    const inst = (resolved?.['controls'] as Array<Record<string, Record<string, unknown>>>)?.[0]?.[
      'inst'
    ]
    expect(inst?.['property_bag']).toEqual({ '#from_base': true, '#from_override': 42 })
    const childControls = inst?.['controls'] as Array<Record<string, Record<string, unknown>>>
    const childNames = childControls.flatMap((c) => Object.keys(c))
    expect(childNames).toEqual(['c0', 'c1', 'c2'])
    expect(childControls[0]?.['c0']?.['text']).toBe('hello')
    expect(childControls[2]?.['c2']?.['text']).toBe('world')
  })
})

describe('raster OOM, PNG IHDR bomb, tiled caps, and missing_texture stability', () => {
  it('rejects oversized Raster dimensions and forged PNG IHDR bombs before decoding', () => {
    expect(() => new Raster(5000, 10)).toThrow(/Invalid raster size/)
    expect(() => new Raster(4096, 4097)).toThrow(/Invalid raster size/)

    const dir = makeTempDir('nw-png-bomb-')
    const bombPath = join(dir, 'bomb.png')
    const header = Buffer.alloc(32)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0)
    header.writeUInt32BE(13, 8)
    header.write('IHDR', 12, 'ascii')
    header.writeUInt32BE(20000, 16)
    header.writeUInt32BE(20000, 20)
    writeFileSync(bombPath, header)
    expect(() => Raster.open(bombPath)).toThrow(/Invalid raster size/)
  })

  it('clamps huge image/gradient rects, reports missing_texture on render #2+, and checks fill on skipRaster', () => {
    const pack = makeTempPack()
    const doc = JSON.stringify({
      namespace: 'Safety',
      main: {
        type: 'panel',
        size: [100, 60],
        controls: [
          {
            huge_img: {
              type: 'image',
              texture: 'textures/ui/box',
              size: [50000, 50000],
              anchor_from: 'top_left',
              anchor_to: 'top_left'
            }
          },
          {
            huge_grad: {
              type: 'custom',
              renderer: 'gradient_renderer',
              color1: [1, 0, 0, 1],
              color2: [0, 1, 0, 1],
              size: [50000, 50000],
              anchor_from: 'top_left',
              anchor_to: 'top_left'
            }
          },
          {
            missing: {
              type: 'image',
              texture: 'textures/ui/does_not_exist',
              size: [20, 20]
            }
          },
          {
            stretched: {
              type: 'image',
              texture: 'textures/ui/box',
              size: [80, 10]
            }
          }
        ]
      }
    })
    const host = createJsonUiEngineHost()
    const filePath = join(pack, 'ui', 'safety.json')

    const r1 = host.renderScene({
      sourceText: doc,
      filePath,
      packRoot: pack,
      width: 100,
      height: 60
    })
    const r2 = host.renderScene({
      sourceText: doc,
      filePath,
      packRoot: pack,
      width: 100,
      height: 60
    })
    expect(r1.diagnostics.some((d) => d.code === 'missing_texture')).toBe(true)
    expect(r2.diagnostics.some((d) => d.code === 'missing_texture')).toBe(true)

    const skipped = host.renderScene({
      sourceText: doc,
      filePath,
      packRoot: pack,
      width: 100,
      height: 60,
      skipRaster: true
    })
    expect(skipped.rgba.byteLength).toBe(0)
    expect(skipped.diagnostics.some((d) => d.code === 'image_missing_fill')).toBe(true)
  })

  it('caps tiled patches without throwing and guards NaN/negative nineslice and base_size', () => {
    const patches = computeImagePatches({
      sourceSize: [8, 8],
      baseSize: [1, 1],
      targetW: 400,
      targetH: 400,
      border: [-4, Number.NaN],
      tiled: true,
      scale: 1,
      uv: [-10, -10],
      uvSize: [999, 999]
    })
    expect(patches.length).toBe(MAX_TILES)
    expect(patches[0]?.src).toEqual([0, 0, 8, 8])

    const nanBase = computeImagePatches({
      sourceSize: [16, 16],
      baseSize: [Number.NaN, -5],
      targetW: 32,
      targetH: 32,
      border: -3,
      tiled: true,
      scale: 1,
      uv: null,
      uvSize: null
    })
    expect(nanBase.length).toBe(4)
  })
})

describe('expression parser & document tree edge cases', () => {
  it('evaluates 10-5, $a-1, unary minus, ==, and guards recursion depth and length', () => {
    expect(evalExpression('10-5', {})).toBe(5)
    expect(evalExpression('$a-1', { $a: 10 })).toBe(9)
    expect(evalExpression('(-5)', {})).toBe(-5)
    expect(evalExpression('10 - -5', {})).toBe(15)
    expect(evalCondition('$a == 5', { $a: 5 })).toBe(true)
    expect(evalCondition('$a == 6', { $a: 5 })).toBe(false)

    const deepNot = `${'not '.repeat(200)}true`
    expect(() => evalCondition(deepNot, {})).not.toThrow()
    const deepParens = `${'('.repeat(200)}1${')'.repeat(200)}`
    expect(() => evalExpression(deepParens, {})).not.toThrow()
    expect(evalExpression('1+'.repeat(1500), {})).toBe('')
  })

  it('handles single-line JSON deletion, setProps null removal, $screen_content cycle, and rename guards', () => {
    const singleLine = '{"namespace":"ns","a":{"type":"panel"},"b":{"type":"panel"}}'
    const delA = applyNodeMutation(singleLine, { kind: 'delete', targetPath: '/a' })
    expect(JSON.parse(delA.text)).toEqual({ namespace: 'ns', b: { type: 'panel' } })

    const inlineArr =
      '{"namespace":"ns","main":{"type":"panel","controls":[{"a":{"type":"panel"}},{"b":{"type":"panel"}}]}}'
    const delInline = applyNodeMutation(inlineArr, { kind: 'delete', targetPath: '/main/a' })
    expect(parseDocumentTree(delInline.text).nodes[0]?.children.map((c) => c.name)).toEqual(['b'])

    const withProps =
      '{\n  "namespace": "ns",\n  "main": {\n    "type": "panel",\n    "alpha": 0.5,\n    "layer": 2\n  }\n}'
    const cleared = applyNodeMutation(withProps, {
      kind: 'setProps',
      targetPath: '/main',
      patch: { alpha: null, layer: undefined }
    })
    const parsedCleared = JSON.parse(cleared.text) as { main: Record<string, unknown> }
    expect(parsedCleared.main['alpha']).toBeUndefined()
    expect(parsedCleared.main['layer']).toBeUndefined()
    expect(parsedCleared.main['type']).toBe('panel')

    const selfRef = JSON.stringify(
      {
        namespace: 'ns',
        'main@common.base_screen': { type: 'screen', $screen_content: 'ns.main' }
      },
      null,
      2
    )
    const added = applyNodeMutation(selfRef, {
      kind: 'add',
      parentPath: '/main',
      controlType: 'label'
    })
    expect(added.selectedPath).toBe('/main/label')

    expect(() =>
      applyNodeMutation(singleLine, { kind: 'rename', targetPath: '/a', nextName: 'namespace' })
    ).toThrow()
    expect(() =>
      applyNodeMutation(singleLine, { kind: 'rename', targetPath: '/a', nextName: 'b' })
    ).toThrow()
  })

  it('handles NaN grid_dimensions and emptySceneResult skipRaster cleanly', () => {
    const pack = makeTempPack()
    const host = createJsonUiEngineHost()
    const filePath = join(pack, 'ui', 'grid.json')
    const gridDoc = JSON.stringify({
      namespace: 'grid_ns',
      cell: { type: 'panel', size: [10, 10] },
      main: {
        type: 'grid',
        grid_dimensions: ['bad', Number.NaN],
        grid_item_template: 'grid_ns.cell',
        size: [40, 40]
      }
    })
    const res = host.renderScene({
      sourceText: gridDoc,
      filePath,
      packRoot: pack,
      width: 60,
      height: 60
    })
    expect(res.nodes.some((n) => n.path === '/main/cell_0')).toBe(true)

    const emptyRes = host.renderScene({
      sourceText: JSON.stringify({ namespace: 'empty_ns' }),
      filePath,
      packRoot: pack,
      width: 640,
      height: 360,
      skipRaster: true
    })
    expect(emptyRes.rgba.byteLength).toBe(0)
  })
})
