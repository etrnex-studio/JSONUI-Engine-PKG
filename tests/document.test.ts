import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyNodeMutation,
  isBaseScreenRefName,
  parseDocumentTree,
  parseJsonc,
  toControlKind
} from '../src/document'
import { createJsonUiEngineHost } from '../src/index'
import { createTempTracker } from './helpers'

const tracker = createTempTracker()
afterEach(() => tracker.cleanup())

describe('document subpath & span-preserving JSONC mutations', () => {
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

  it('exposes pure helpers from document subpath (parseJsonc, toControlKind, isBaseScreenRefName)', () => {
    expect(parseJsonc('{ /* c */ "a": 1, }')).toEqual({ a: 1 })
    expect(toControlKind('stack_panel')).toBe('stack_panel')
    expect(toControlKind('non_existent')).toBe('panel')
    expect(isBaseScreenRefName('common.base_screen')).toBe(true)
    expect(isBaseScreenRefName('demo.card')).toBe(false)
  })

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

    const pack = tracker.makePack()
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

    const addedChild = applyNodeMutation(withBase.text, {
      kind: 'add',
      parentPath: '/main',
      controlType: 'label'
    })
    expect(addedChild.selectedPath).toBe('/main/label')
    expect(parseDocumentTree(addedChild.text).nodes.map((n) => n.name)).toEqual(['main'])

    const toggledOff = applyNodeMutation(addedChild.text, {
      kind: 'setBaseScreen',
      targetPath: '/main',
      inherit: false
    })
    const offMain = parseDocumentTree(toggledOff.text).nodes.find((n) => n.name === 'main')
    expect(offMain?.extendsRef).toBe('')
    expect(offMain?.type).toBe('screen')

    const toggledOn = applyNodeMutation(toggledOff.text, {
      kind: 'setBaseScreen',
      targetPath: '/main',
      inherit: true
    })
    expect(parseDocumentTree(toggledOn.text).nodes.find((n) => n.name === 'main')?.extendsRef).toBe(
      'common.base_screen'
    )
  })

  it('supports deleting top-level controls, pasting controls, and detecting transitive base_screen', () => {
    const pack = tracker.makePack()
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

    const pasted = applyNodeMutation(doc, {
      kind: 'paste',
      parentPath: '/main',
      key: 'title',
      control: { type: 'label', text: 'Hello', offset: [4, 6] }
    })
    expect(pasted.selectedPath).toBe('/panel_a/title')

    const deletedScreen = applyNodeMutation(pasted.text, {
      kind: 'delete',
      targetPath: '/main'
    })
    expect(parseDocumentTree(deletedScreen.text).nodes.map((n) => n.name)).toEqual(['panel_a'])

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

    expect(() =>
      applyNodeMutation(reparented.text, {
        kind: 'move',
        targetPath: '/root/b',
        newParentPath: '/root/b/a'
      })
    ).toThrow()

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
})
