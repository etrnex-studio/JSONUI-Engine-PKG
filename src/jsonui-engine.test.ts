import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyNodeMutation,
  createJsonUiEngineHost,
  createResourcePackStack,
  parseDocumentTree
} from './index'
import { Raster } from './renderer/raster'

const tempDirs: string[] = []
function makeTempPack(): string {
  const dir = mkdtempSync(join(tmpdir(), 'nw-jsonui-test-'))
  tempDirs.push(dir)
  mkdirSync(join(dir, 'textures', 'ui'), { recursive: true })
  mkdirSync(join(dir, 'ui'), { recursive: true })
  const tex = new Raster(16, 16)
  tex.clear([0, 0, 16, 16], [80, 165, 53, 255])
  writeFileSync(join(dir, 'textures', 'ui', 'panel_bg.png'), tex.toPng())
  return dir
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('document-tree & span-preserving JSONC mutations', () => {
  const sample = `{
  // 保留文件顶部注释
  "namespace": "DemoUI",
  "main": {
    "type": "panel",
    "size": [200, 120],
    "controls": [
      {
        "title": {
          // 标题注释
          "type": "label",
          "text": "Hello",
          "offset": [10, 8]
        }
      }
    ]
  }
}`

  it('parses nested hierarchy and preserves comments across setProps, add, rename, duplicate, delete', () => {
    const tree = parseDocumentTree(sample)
    expect(tree.namespace).toBe('DemoUI')
    expect(tree.refs).toEqual(['DemoUI.main'])
    expect(tree.nodes[0]?.children[0]?.name).toBe('title')

    const m1 = applyNodeMutation(sample, {
      kind: 'setProps',
      targetPath: '/main/title',
      patch: { offset: [24, 16], color: [1, 0.8, 0.2] }
    })
    expect(m1.text).toContain('// 保留文件顶部注释')
    expect(m1.text).toContain('// 标题注释')

    const m2 = applyNodeMutation(m1.text, {
      kind: 'add',
      parentPath: '/main',
      controlType: 'button'
    })
    expect(m2.selectedPath).toBe('/main/button')
    expect(parseDocumentTree(m2.text).nodes[0]?.children).toHaveLength(2)

    const m3 = applyNodeMutation(m2.text, {
      kind: 'rename',
      targetPath: '/main/button',
      nextName: 'confirm_btn'
    })
    expect(m3.selectedPath).toBe('/main/confirm_btn')

    const m4 = applyNodeMutation(m3.text, { kind: 'duplicate', targetPath: '/main/confirm_btn' })
    expect(m4.selectedPath).toBe('/main/confirm_btn_copy')
    expect(parseDocumentTree(m4.text).nodes[0]?.children).toHaveLength(3)

    const m5 = applyNodeMutation(m4.text, { kind: 'delete', targetPath: '/main/confirm_btn_copy' })
    expect(parseDocumentTree(m5.text).nodes[0]?.children).toHaveLength(2)
  })
})

describe('renderScene with fill parity & diagnostics', () => {
  it('renders 4x PNG, computes SceneNodeBox + SceneLabelDraw, and reports missing fill / bad color / bad anchor', () => {
    const pack = makeTempPack()
    const doc = JSON.stringify({
      namespace: 'TestScreen',
      main: {
        type: 'panel',
        size: [200, 120],
        anchor_from: 'center',
        anchor_to: 'center',
        controls: [
          {
            bar: {
              type: 'image',
              texture: 'textures/ui/panel_bg',
              size: [16, 64],
              anchor_from: 'top_left',
              anchor_to: 'top_left',
              offset: [12, 10]
            }
          },
          {
            caption: {
              type: 'label',
              text: '测试标题',
              localize: false,
              color: [255, 255, 255],
              anchor_from: 'top_center',
              anchor_to: 'top_left',
              offset: [40, 10]
            }
          }
        ]
      }
    })
    const host = createJsonUiEngineHost()
    const res = host.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'test.json'),
      packRoot: pack,
      width: 360,
      height: 232
    })
    expect(res.rgba.byteLength).toBe(360 * 232 * res.scale * res.scale * 4)
    expect(res.nodes.map((n) => n.path)).toEqual(['/main', '/main/bar', '/main/caption'])
    expect(res.labels).toHaveLength(1)
    expect(res.labels[0]?.text).toBe('测试标题')
    const codes = new Set(res.diagnostics.map((d) => d.code))
    expect(codes.has('image_missing_fill')).toBe(true)
    expect(codes.has('color_out_of_unit_range')).toBe(true)
    expect(codes.has('invalid_anchor_enum')).toBe(true)
  })

  it('matches Bedrock layout for %sm, %x/%y, hidden stack children, and modifications', () => {
    const pack = makeTempPack()
    const doc = JSON.stringify({
      namespace: 'LayoutCheck',
      base_stack: {
        type: 'stack_panel',
        orientation: 'vertical',
        size: [120, 'default'],
        anchor_from: 'top_left',
        anchor_to: 'top_left',
        controls: [
          { hidden_row: { type: 'panel', size: ['100%', 40], visible: false } },
          { first_row: { type: 'panel', size: ['100%', 20] } }
        ]
      },
      main: {
        type: 'panel',
        size: [200, 120],
        anchor_from: 'top_left',
        anchor_to: 'top_left',
        controls: [
          {
            'stack@base_stack': {
              modifications: [
                {
                  array_name: 'controls',
                  operation: 'insert_back',
                  value: { second_row: { type: 'panel', size: ['100%', 30] } }
                }
              ]
            }
          },
          {
            wide: { type: 'panel', size: [80, 16], anchor_from: 'top_left', anchor_to: 'top_left' }
          },
          {
            match_sib: {
              type: 'panel',
              size: ['100%sm', '50%x'],
              anchor_from: 'top_left',
              anchor_to: 'top_left'
            }
          }
        ]
      }
    })
    const host = createJsonUiEngineHost()
    const res = host.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'layout.json'),
      packRoot: pack,
      ref: 'LayoutCheck.main',
      width: 200,
      height: 120
    })
    const byPath = new Map(res.nodes.map((n) => [n.path, n]))
    // hidden_row must not offset first_row or inflate stack height (20 + 30 = 50)
    expect(byPath.get('/main/stack')?.rect).toEqual([0, 0, 120, 50])
    expect(byPath.get('/main/stack/first_row')?.rect).toEqual([0, 0, 120, 20])
    expect(byPath.get('/main/stack/second_row')?.rect).toEqual([0, 20, 120, 30])
    // match_sib inherits max sibling width (120 from stack) and 50%x = 60
    expect(byPath.get('/main/match_sib')?.rect).toEqual([0, 0, 120, 60])
  })

  it('applies desktop default false bindings, strips .lang inline # comments, and hides unbound #text', () => {
    const pack = makeTempPack()
    mkdirSync(join(pack, 'texts'), { recursive: true })
    writeFileSync(
      join(pack, 'texts', 'zh_CN.lang'),
      'container.inventory=物品栏\t#\nitem.bundle.full=满\t# tooltip note\n'
    )
    const doc = JSON.stringify({
      namespace: 'BindingCheck',
      main: {
        type: 'panel',
        size: [200, 120],
        controls: [
          {
            bundle_tip: {
              type: 'panel',
              size: [80, 40],
              bindings: [
                {
                  binding_name: '#show_bundle_tooltip_hover',
                  binding_name_override: '#visible'
                }
              ]
            }
          },
          {
            title: { type: 'label', text: 'container.inventory', offset: [4, 4] }
          },
          {
            unbound_count: { type: 'label', text: '#inventory_stack_count', offset: [4, 20] }
          }
        ]
      }
    })
    const host = createJsonUiEngineHost()
    const res = host.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'binding.json'),
      packRoot: pack,
      ref: 'BindingCheck.main',
      preset: 'desktop',
      width: 200,
      height: 120
    })
    const byPath = new Map(res.nodes.map((n) => [n.path, n]))
    expect(byPath.get('/main/bundle_tip')).toBeUndefined()
    expect(res.labels.map((l) => l.text)).toEqual(['物品栏'])
  })

  it('merges property_bag across inheritance, resolves 2-pass sibling view bindings, and emits fontType', () => {
    const pack = makeTempPack()
    const doc = JSON.stringify({
      namespace: 'ViewBindCheck',
      base_src: {
        type: 'panel',
        size: [10, 10],
        property_bag: { '#show_tip': false, '#count': 4 }
      },
      'src@base_src': {
        property_bag: { '#extra': 'ok' }
      },
      main: {
        type: 'panel',
        size: [200, 120],
        controls: [
          { 'toggle@src': {} },
          {
            hidden_tip: {
              type: 'panel',
              size: [40, 20],
              bindings: [
                {
                  binding_type: 'view',
                  source_control_name: 'toggle',
                  resolve_sibling_scope: true,
                  source_property_name: '#show_tip',
                  target_property_name: '#visible'
                }
              ]
            }
          },
          {
            shown_badge: {
              type: 'label',
              text: 'Count OK',
              font_type: 'MinecraftTen',
              font_size: 'large',
              bindings: [
                {
                  binding_type: 'view',
                  source_control_name: 'toggle',
                  resolve_sibling_scope: true,
                  source_property_name: '(#count > 2)',
                  target_property_name: '#visible'
                }
              ]
            }
          }
        ]
      }
    })
    const host = createJsonUiEngineHost()
    const res = host.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'viewbind.json'),
      packRoot: pack,
      ref: 'ViewBindCheck.main',
      width: 200,
      height: 120
    })
    const byPath = new Map(res.nodes.map((n) => [n.path, n]))
    expect(byPath.get('/main/hidden_tip')).toBeUndefined()
    expect(byPath.get('/main/shown_badge')).toBeDefined()
    expect(res.labels[0]?.fontType).toBe('MinecraftTen')
    expect(res.labels[0]?.fontScale).toBe(2)
  })

  it('inserts expanded native controls (base_screen, paper_doll, progress_bar) and preserves § text & linePadding', () => {
    const base =
      '{\n  "namespace": "NativeDemo",\n  "main": {\n    "type": "panel",\n    "size": [200, 120],\n    "controls": []\n  }\n}\n'
    const a1 = applyNodeMutation(base, {
      kind: 'add',
      parentPath: '/main',
      controlType: 'paper_doll'
    })
    expect(a1.text).toContain('"paper_doll_renderer"')
    const a2 = applyNodeMutation(a1.text, {
      kind: 'add',
      parentPath: '/main',
      controlType: 'progress_bar'
    })
    expect(a2.text).toContain('"clip_direction": "left"')
    const a3 = applyNodeMutation(a2.text, {
      kind: 'add',
      parentPath: '/main',
      controlType: 'base_screen'
    })
    expect(a3.text).toContain('@common.base_screen')

    const pack = makeTempPack()
    const host = createJsonUiEngineHost()
    const res = host.renderScene({
      sourceText: JSON.stringify({
        namespace: 'FmtDemo',
        main: {
          type: 'panel',
          size: [160, 80],
          controls: [
            {
              lbl: {
                type: 'label',
                text: '§a绿色§r文字',
                line_padding: 3,
                font_type: 'unicode',
                localize: false
              }
            }
          ]
        }
      }),
      filePath: join(pack, 'ui', 'fmt.json'),
      packRoot: pack,
      width: 160,
      height: 80
    })
    expect(res.labels[0]?.text).toBe('§a绿色§r文字')
    expect(res.labels[0]?.linePadding).toBe(3)
    expect(res.labels[0]?.fontType).toBe('unicode')
  })

  it('renders gradient_renderer cleanly without drawing fake placeholders for unrenderable controls', () => {
    const pack = makeTempPack()
    const host = createJsonUiEngineHost()
    const res = host.renderScene({
      sourceText: JSON.stringify({
        namespace: 'WidgetRender',
        main: {
          type: 'panel',
          size: [160, 100],
          anchor_from: 'top_left',
          anchor_to: 'top_left',
          controls: [
            {
              grad: {
                type: 'custom',
                renderer: 'gradient_renderer',
                color1: [1, 0, 0, 1],
                color2: [0, 0, 1, 1],
                gradient_direction: 'horizontal',
                size: [40, 20],
                offset: [0, 0],
                anchor_from: 'top_left',
                anchor_to: 'top_left'
              }
            },
            {
              input: {
                type: 'edit_box',
                place_holder_text: 'Search',
                size: [60, 18],
                offset: [48, 0],
                anchor_from: 'top_left',
                anchor_to: 'top_left'
              }
            },
            {
              doll: {
                type: 'custom',
                renderer: 'paper_doll_renderer',
                size: [28, 40],
                offset: [110, 0],
                anchor_from: 'top_left',
                anchor_to: 'top_left'
              }
            },
            {
              item: {
                type: 'custom',
                renderer: 'inventory_item_renderer',
                property_bag: { itemName: 'minecraft:diamond', isEnchanted: true },
                size: [20, 20],
                offset: [0, 40],
                anchor_from: 'top_left',
                anchor_to: 'top_left'
              }
            }
          ]
        }
      }),
      filePath: join(pack, 'ui', 'widgets.json'),
      packRoot: pack,
      width: 160,
      height: 100
    })
    const stride = 160 * res.scale
    // Horizontal gradient renders real red -> blue pixels
    const y = 10 * res.scale
    const leftOff = (y * stride + 2 * res.scale) * 4
    const rightOff = (y * stride + 38 * res.scale) * 4
    expect(res.rgba[leftOff]!).toBeGreaterThan(200)
    expect(res.rgba[leftOff + 2]!).toBeLessThan(40)
    expect(res.rgba[rightOff + 2]!).toBeGreaterThan(200)
    expect(res.rgba[rightOff]!).toBeLessThan(40)
    // Unrenderable controls must leave transparent pixels and emit zero fake captions
    const editOff = (10 * res.scale * stride + 60 * res.scale) * 4
    const dollOff = (15 * res.scale * stride + 120 * res.scale) * 4
    const itemOff = (50 * res.scale * stride + 10 * res.scale) * 4
    expect(res.rgba[editOff + 3]).toBe(0)
    expect(res.rgba[dollOff + 3]).toBe(0)
    expect(res.rgba[itemOff + 3]).toBe(0)
    expect(res.labels).toHaveLength(0)
  })

  it('orders MODPC vanilla_base -> vanilla -> vanilla_netease -> project packs in ResourcePackStack', () => {
    const devPack = mkdtempSync(join(tmpdir(), 'nw-modpc-stack-'))
    tempDirs.push(devPack)
    const rpBase = join(devPack, 'data', 'resource_packs')
    for (const name of ['vanilla_base', 'vanilla', 'vanilla_netease']) {
      mkdirSync(join(rpBase, name, 'textures', 'ui'), { recursive: true })
      mkdirSync(join(rpBase, name, 'ui'), { recursive: true })
    }
    const baseTex = new Raster(8, 8)
    baseTex.clear([0, 0, 8, 8], [10, 20, 30, 255])
    writeFileSync(join(rpBase, 'vanilla_base', 'textures', 'ui', 'shared.png'), baseTex.toPng())
    writeFileSync(
      join(rpBase, 'vanilla', 'textures', 'ui', 'shared.json'),
      JSON.stringify({ nineslice_size: 2 })
    )
    const projPack = makeTempPack()
    const stack = createResourcePackStack({ activePackRoot: projPack, devPackPath: devPack })
    expect(stack.orderedRoots.map((p) => p.split(/[\\/]/).at(-1))).toEqual([
      'vanilla_base',
      'vanilla',
      'vanilla_netease',
      projPack.split(/[\\/]/).at(-1)
    ])
    // Texture PNG comes from vanilla_base while nineslice sidecar resolves independently from vanilla
    expect(stack.resolveTextureFile('textures/ui/shared')).toContain('vanilla_base')
    expect(stack.resolveTextureSidecar('textures/ui/shared')).toContain('vanilla')
  })

  it('preserves inherited children via modifications when adding to an inherited control', () => {
    const src = JSON.stringify(
      {
        namespace: 'demo',
        base_card: {
          type: 'panel',
          size: [100, 40],
          controls: [{ orig_bg: { type: 'image', texture: 'textures/ui/White', size: [100, 40] } }]
        },
        'my_card@demo.base_card': { size: [120, 50] }
      },
      null,
      2
    )
    const added = applyNodeMutation(src, {
      kind: 'add',
      parentPath: '/my_card',
      controlType: 'label'
    })
    expect(added.selectedPath).toBe('/my_card/label')
    const parsed = JSON.parse(added.text) as Record<string, Record<string, unknown>>
    expect(parsed['my_card@demo.base_card']?.['controls']).toBeUndefined()
    expect(Array.isArray(parsed['my_card@demo.base_card']?.['modifications'])).toBe(true)
    const tree = parseDocumentTree(added.text)
    const card = tree.nodes.find((n) => n.name === 'my_card')
    expect(card?.children.map((c) => c.name)).toEqual(['label'])
    // Render verifies BOTH inherited orig_bg AND newly added label coexist!
    const pack = makeTempPack()
    const host = createJsonUiEngineHost()
    const scene = host.renderScene({
      sourceText: added.text,
      filePath: join(pack, 'ui', 'mod.json'),
      packRoot: pack,
      ref: 'demo.my_card',
      width: 200,
      height: 100
    })
    const paths = scene.nodes.map((n) => n.path)
    expect(paths).toContain('/my_card/orig_bg')
    expect(paths).toContain('/my_card/label')
  })

  it('enforces single top-level screen without spawning extra root_panel and toggles setBaseScreen', () => {
    const emptyDoc = JSON.stringify({ namespace: 'demo' }, null, 2)
    const withBase = applyNodeMutation(emptyDoc, {
      kind: 'add',
      parentPath: '/',
      controlType: 'base_screen'
    })
    expect(withBase.selectedPath).toBe('/main')
    const tree = parseDocumentTree(withBase.text)
    expect(tree.nodes.map((n) => n.name)).toEqual(['main'])
    expect(tree.nodes[0]?.type).toBe('screen')
    expect(() =>
      applyNodeMutation(withBase.text, {
        kind: 'add',
        parentPath: '/main',
        controlType: 'screen'
      })
    ).toThrow()
    // Adding a child directly onto a bare base_screen appends via modifications without spawning root_panel
    const addedChild = applyNodeMutation(withBase.text, {
      kind: 'add',
      parentPath: '/main',
      controlType: 'label'
    })
    expect(addedChild.selectedPath).toBe('/main/label')
    expect(parseDocumentTree(addedChild.text).nodes.map((n) => n.name)).toEqual(['main'])
    // Toggle needInheritBaseScreen off -> removes @common.base_screen while keeping type: screen
    const toggledOff = applyNodeMutation(addedChild.text, {
      kind: 'setBaseScreen',
      targetPath: '/main',
      inherit: false
    })
    const offTree = parseDocumentTree(toggledOff.text)
    const offMain = offTree.nodes.find((n) => n.name === 'main')
    expect(offMain?.extendsRef).toBe('')
    expect(offMain?.type).toBe('screen')
    // Toggle needInheritBaseScreen back on -> restores @common.base_screen
    const toggledOn = applyNodeMutation(toggledOff.text, {
      kind: 'setBaseScreen',
      targetPath: '/main',
      inherit: true
    })
    expect(parseDocumentTree(toggledOn.text).nodes.find((n) => n.name === 'main')?.extendsRef).toBe(
      'common.base_screen'
    )
  })

  it('resolves variable-referenced child controls (including colon namespace refs) and nested stack_panel types', () => {
    const pack = makeTempPack()
    const extUi = JSON.stringify({
      namespace: 'test_ns',
      control: {
        type: 'stack_panel',
        orientation: 'horizontal',
        size: [100, 20],
        controls: [{ caption: { type: 'label', text: 'FromVarRef', size: [80, 16] } }]
      }
    })
    const doc = JSON.stringify({
      namespace: 'demo',
      other_view: {
        type: 'panel',
        size: [120, 40],
        controls: [{ 'nested_stack@test_ns:control': {} }]
      },
      main: {
        type: 'panel',
        size: [200, 80],
        $a: 'test_ns:control',
        controls: [
          { 'example@$a': {} },
          { 'inline_var@$b': { $b: 'test_ns:control', offset: [0, 30] } }
        ]
      }
    })
    const host = createJsonUiEngineHost()
    const rendered = host.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'var_ref.json'),
      packRoot: pack,
      dirtyDocs: [{ filePath: join(pack, 'ui', 'test_ns.json'), text: extUi }],
      ref: 'demo.main',
      width: 200,
      height: 80
    })
    const paths = rendered.nodes.map((n) => n.path)
    expect(paths).toContain('/main/example')
    expect(paths).toContain('/main/example/caption')
    expect(paths).toContain('/main/inline_var')
    expect(rendered.labels.map((l) => l.text)).toEqual(['FromVarRef', 'FromVarRef'])
    // Nested inherited stack_panel in non-active ref still resolves its real type
    expect(rendered.resolvedTypes?.['/other_view/nested_stack']).toBe('stack_panel')
    // Passing a stale deleted ref falls back cleanly instead of fabricating a ghost node
    const staleRes = host.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'var_ref.json'),
      packRoot: pack,
      dirtyDocs: [{ filePath: join(pack, 'ui', 'test_ns.json'), text: extUi }],
      ref: 'demo.deleted_screen',
      width: 200,
      height: 80
    })
    expect(staleRes.ref).toBe('demo.main')
    expect(staleRes.nodes.some((n) => n.path === '/deleted_screen')).toBe(false)
  })

  it('supports deleting top-level controls, pasting controls, and detecting transitive base_screen', () => {
    const pack = makeTempPack()
    const baseUi = JSON.stringify({
      namespace: 'common',
      base_screen: { type: 'screen' },
      'inventory_screen_common@common.base_screen': {}
    })
    const doc = JSON.stringify(
      {
        namespace: 'demo',
        'main@common.inventory_screen_common': { $screen_content: 'demo.panel_a' },
        panel_a: { type: 'panel', size: [100, 50], controls: [] }
      },
      null,
      2
    )
    const host = createJsonUiEngineHost()
    const rendered = host.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'demo.json'),
      packRoot: pack,
      dirtyDocs: [{ filePath: join(pack, 'ui', 'common.json'), text: baseUi }],
      width: 480,
      height: 270
    })
    expect(rendered.baseScreenPaths).toContain('/main')
    // Paste a label into /main -> redirects to /panel_a
    const pasted = applyNodeMutation(doc, {
      kind: 'paste',
      parentPath: '/main',
      key: 'title',
      control: { type: 'label', text: 'Hello', offset: [4, 6] }
    })
    expect(pasted.selectedPath).toBe('/panel_a/title')
    // Delete top-level /main screen cleanly
    const deletedScreen = applyNodeMutation(pasted.text, {
      kind: 'delete',
      targetPath: '/main'
    })
    expect(parseDocumentTree(deletedScreen.text).nodes.map((n) => n.name)).toEqual(['panel_a'])
    // Delete last remaining control -> empty scene renders without throwing
    const empty = applyNodeMutation(deletedScreen.text, {
      kind: 'delete',
      targetPath: '/panel_a'
    })
    const emptyScene = host.renderScene({
      sourceText: empty.text,
      filePath: join(pack, 'ui', 'demo.json'),
      packRoot: pack,
      width: 480,
      height: 270
    })
    expect(emptyScene.nodes).toEqual([])
    expect(emptyScene.refs).toEqual([])
  })

  it('supports move mutation for sibling reorder, reparenting, and guards against cycles', () => {
    const doc = JSON.stringify(
      {
        namespace: 'demo',
        root: {
          type: 'panel',
          controls: [
            { a: { type: 'label', text: 'A' } },
            { b: { type: 'panel', controls: [] } },
            { c: { type: 'label', text: 'C' } }
          ]
        }
      },
      null,
      2
    )
    // Reorder /root/c before /root/a (index 0)
    const reordered = applyNodeMutation(doc, {
      kind: 'move',
      targetPath: '/root/c',
      newParentPath: '/root',
      index: 0
    })
    expect(reordered.selectedPath).toBe('/root/c')
    expect(parseDocumentTree(reordered.text).nodes[0]?.children.map((c) => c.name)).toEqual([
      'c',
      'a',
      'b'
    ])
    // Reparent /root/a into /root/b
    const reparented = applyNodeMutation(reordered.text, {
      kind: 'move',
      targetPath: '/root/a',
      newParentPath: '/root/b'
    })
    expect(reparented.selectedPath).toBe('/root/b/a')
    expect(parseDocumentTree(reparented.text).nodes[0]?.children.map((c) => c.name)).toEqual([
      'c',
      'b'
    ])
    expect(
      parseDocumentTree(reparented.text).nodes[0]?.children[1]?.children.map((c) => c.name)
    ).toEqual(['a'])
    // Guard: cannot move into own descendant
    expect(() =>
      applyNodeMutation(reparented.text, {
        kind: 'move',
        targetPath: '/root/b',
        newParentPath: '/root/b/a'
      })
    ).toThrow()
    // Guard: cannot move screen or base_screen inside another control
    const withBaseScreen = JSON.stringify(
      {
        namespace: 'demo',
        'main@common.inventory_screen_common': { $screen_content: 'demo.root' },
        root: { type: 'panel', controls: [] }
      },
      null,
      2
    )
    expect(() =>
      applyNodeMutation(withBaseScreen, {
        kind: 'move',
        targetPath: '/main',
        newParentPath: '/root'
      })
    ).toThrow()
  })

  it('uses area downsampling to preserve 1px lines without alpha fringing and keeps upscaling crisp', () => {
    const src = new Raster(8, 8)
    src.clear([0, 0, 8, 8], [0, 0, 0, 0])
    src.clear([0, 3, 8, 4], [255, 255, 255, 255])
    const down = src.resize({ width: 4, height: 4 })
    const row1 = (1 * 4 + 2) * 4
    expect(down.data[row1]).toBe(255)
    expect(down.data[row1 + 1]).toBe(255)
    expect(down.data[row1 + 2]).toBe(255)
    expect(down.data[row1 + 3]).toBeGreaterThan(100)

    const small = new Raster(2, 2)
    small.clear([0, 0, 1, 2], [255, 0, 0, 255])
    small.clear([1, 0, 2, 2], [0, 0, 255, 255])
    const up = small.resize({ width: 4, height: 4 })
    expect(up.data[0]).toBe(255)
    expect(up.data[2]).toBe(0)
    expect(up.data[2 * 4]).toBe(0)
    expect(up.data[2 * 4 + 2]).toBe(255)
  })

  it('aligns default label size measurement with font_size multiplier', () => {
    const pack = makeTempPack()
    const doc = JSON.stringify({
      namespace: 'demo',
      main: {
        type: 'panel',
        size: [200, 80],
        controls: [
          { normal_lbl: { type: 'label', text: '外部来源', size: ['default', 'default'] } },
          {
            large_lbl: {
              type: 'label',
              text: '外部来源',
              font_size: 'large',
              size: ['default', 'default']
            }
          }
        ]
      }
    })
    const host = createJsonUiEngineHost()
    const res = host.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'labels.json'),
      packRoot: pack,
      ref: 'demo.main',
      width: 200,
      height: 80
    })
    const normal = res.labels.find((l) => l.nodePath.endsWith('normal_lbl'))!
    const large = res.labels.find((l) => l.nodePath.endsWith('large_lbl'))!
    expect(large.fontScale).toBeCloseTo(2, 4)
    expect(normal.w).toBeCloseTo(32, 2)
    expect(normal.h).toBeCloseTo(10, 2)
    expect(large.w).toBeCloseTo(normal.w * 2, 2)
    expect(large.h).toBeCloseTo(normal.h * 2, 2)
    expect(res.drawOps?.filter((o) => o.kind === 'label')).toHaveLength(2)
  })

  it('emits Z-ordered DrawList image/label ops and paints headless labels when requested', () => {
    const pack = makeTempPack()
    mkdirSync(join(pack, 'font'), { recursive: true })
    const sheet = new Raster(128, 128)
    sheet.clear([0, 0, 128, 128], [0, 0, 0, 0])
    // Paint solid white ink in ASCII 'A' (0x41 => row 4, col 1, cell 8x8)
    sheet.clear([1 * 8 + 1, 4 * 8 + 1, 1 * 8 + 7, 4 * 8 + 7], [255, 255, 255, 255])
    writeFileSync(join(pack, 'font', 'default8.png'), sheet.toPng())
    const doc = JSON.stringify({
      namespace: 'demo',
      main: {
        type: 'panel',
        size: [64, 32],
        controls: [
          {
            bg: {
              type: 'image',
              texture: 'textures/ui/panel_bg',
              size: [64, 32],
              layer: 1
            }
          },
          {
            title: {
              type: 'label',
              text: 'A',
              color: [1, 0, 0],
              anchor_from: 'top_left',
              anchor_to: 'top_left',
              offset: [4, 4],
              layer: 2
            }
          }
        ]
      }
    })
    const host = createJsonUiEngineHost()
    const interactive = host.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'drawops.json'),
      packRoot: pack,
      ref: 'demo.main',
      width: 64,
      height: 32
    })
    expect(interactive.drawOps?.map((o) => o.kind)).toEqual(['image', 'label'])
    const headless = host.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'drawops.json'),
      packRoot: pack,
      ref: 'demo.main',
      width: 64,
      height: 32,
      includeHeadlessLabels: true
    })
    // Red glyph pixels painted into headless rgba while interactive rgba stays texture-only
    const countRed = (buf: Uint8Array) => {
      let n = 0
      for (let i = 0; i < buf.length; i += 4) if (buf[i]! > 220 && buf[i + 1]! < 50) n += 1
      return n
    }
    expect(countRed(interactive.rgba)).toBe(0)
    expect(countRed(headless.rgba)).toBeGreaterThan(20)
  })

  it('clips tiled and fill DrawList ops to self bounds and respects tiled_scale and layer order', () => {
    const pack = makeTempPack()
    const tile = new Raster(16, 16)
    tile.clear([0, 0, 16, 16], [40, 180, 220, 255])
    writeFileSync(join(pack, 'textures', 'ui', 'tile16.png'), tile.toPng())
    const doc = JSON.stringify({
      namespace: 'demo',
      main: {
        type: 'panel',
        size: [120, 40],
        controls: [
          {
            band: {
              type: 'image',
              texture: 'textures/ui/tile16',
              anchor_from: 'top_left',
              anchor_to: 'top_left',
              offset: [10, 6],
              size: [87, 10],
              tiled: true,
              tiled_scale: [0.68, 0.625],
              layer: 2
            }
          },
          {
            pipe: {
              type: 'image',
              texture: 'textures/ui/tile16',
              anchor_from: 'top_left',
              anchor_to: 'top_left',
              offset: [102, 4],
              size: [8, 16],
              fill: true,
              keep_ratio: true,
              layer: 4
            }
          },
          {
            caption: {
              type: 'label',
              text: 'TOP',
              anchor_from: 'top_left',
              anchor_to: 'top_left',
              offset: [10, 20],
              layer: 3
            }
          }
        ]
      }
    })
    const host = createJsonUiEngineHost()
    const res = host.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'clip-order.json'),
      packRoot: pack,
      ref: 'demo.main',
      width: 120,
      height: 40
    })
    const ops = res.drawOps ?? []
    const bandOps = ops.filter(
      (o): o is Extract<(typeof ops)[number], { kind: 'image' }> =>
        o.kind === 'image' && o.clip?.[0] === 10
    )
    // 87 / (16 * 0.68) ≈ 8 tiles, every tile clipped to [10, 6, 97, 16]
    expect(bandOps).toHaveLength(8)
    for (const op of bandOps) {
      expect(op.clip).toEqual([10, 6, 97, 16])
      expect(op.dst[2]).toBeCloseTo(16 * 0.68, 3)
      expect(op.dst[3]).toBeCloseTo(16 * 0.625, 3)
    }
    const pipeOps = ops.filter(
      (o): o is Extract<(typeof ops)[number], { kind: 'image' }> =>
        o.kind === 'image' && o.clip?.[0] === 102
    )
    expect(pipeOps).toHaveLength(1)
    // fill: true spills horizontally (dx = -4, dw = 16) but clip clamps strictly to [102, 4, 110, 20]
    expect(pipeOps[0]!.dst[0]).toBeLessThan(102)
    expect(pipeOps[0]!.clip).toEqual([102, 4, 110, 20])
    // Z-order: layer 2 (band) -> layer 3 (label) -> layer 4 (pipe)
    const labelIdx = ops.findIndex((o) => o.kind === 'label')
    const pipeIdx = ops.findIndex((o) => o.kind === 'image' && o.clip?.[0] === 102)
    expect(labelIdx).toBeGreaterThan(0)
    expect(pipeIdx).toBeGreaterThan(labelIdx)
  })

  it('isolates visible, hidden, and non-active-ref subtrees with skipRaster for node previews', () => {
    const pack = makeTempPack()
    const doc = JSON.stringify({
      namespace: 'demo',
      main: {
        type: 'panel',
        size: [120, 80],
        controls: [
          {
            bg: {
              type: 'image',
              texture: 'textures/ui/panel_bg',
              size: [120, 80],
              layer: 1
            }
          },
          {
            hidden_popup: {
              type: 'panel',
              visible: false,
              size: [60, 30],
              controls: [
                {
                  popup_bg: {
                    type: 'image',
                    texture: 'textures/ui/panel_bg',
                    size: [60, 30],
                    layer: 1
                  }
                },
                {
                  popup_title: {
                    type: 'label',
                    text: 'HIDDEN',
                    layer: 2
                  }
                }
              ]
            }
          }
        ]
      },
      settings_window: {
        type: 'panel',
        size: [90, 48],
        controls: [
          {
            win_bg: {
              type: 'image',
              texture: 'textures/ui/panel_bg',
              size: [90, 48],
              layer: 1
            }
          },
          {
            win_lbl: {
              type: 'label',
              text: 'SETTINGS',
              layer: 2
            }
          }
        ]
      }
    })
    const host = createJsonUiEngineHost()
    const filePath = join(pack, 'ui', 'isolate.json')

    // 1. Hidden subtree inside active ref is forced visible and excludes sibling /main/bg
    const hiddenRes = host.renderScene({
      sourceText: doc,
      filePath,
      packRoot: pack,
      ref: 'demo.main',
      width: 120,
      height: 80,
      isolateNodePath: '/main/hidden_popup',
      skipRaster: true
    })
    expect(hiddenRes.rgba.byteLength).toBe(0)
    expect(hiddenRes.nodes.map((n) => n.path)).toEqual([
      '/main/hidden_popup',
      '/main/hidden_popup/popup_bg',
      '/main/hidden_popup/popup_title'
    ])
    expect(hiddenRes.drawOps?.map((o) => o.kind)).toEqual(['image', 'label'])
    expect(hiddenRes.labels.map((l) => l.text)).toEqual(['HIDDEN'])

    // 2. Non-active top-level template ref renders even while canvas ref is demo.main
    const otherRefRes = host.renderScene({
      sourceText: doc,
      filePath,
      packRoot: pack,
      ref: 'demo.main',
      width: 120,
      height: 80,
      isolateNodePath: '/settings_window',
      skipRaster: true
    })
    expect(otherRefRes.ref).toBe('demo.settings_window')
    expect(otherRefRes.nodes.map((n) => n.path)).toEqual([
      '/settings_window',
      '/settings_window/win_bg',
      '/settings_window/win_lbl'
    ])
    expect(otherRefRes.labels.map((l) => l.text)).toEqual(['SETTINGS'])
  })
})
