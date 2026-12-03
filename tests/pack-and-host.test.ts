import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createJsonUiEngineHost,
  createResourcePackStack,
  discoverDefaultBasePacks,
  PreviewStateStore,
  type DirtyDocOverlay
} from '../src/index'
import { Raster } from '../src/raster'
import { createTempTracker } from './helpers'

const tracker = createTempTracker()
afterEach(() => tracker.cleanup())

describe('ResourcePackStack, discovery, and host caching isolation', () => {
  it('orders vanilla_base -> vanilla -> vanilla_netease -> project packs via gameDataDirs & devPackPath', () => {
    const devPack = tracker.makeDir('nw-modpc-stack-')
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
    const projPack = tracker.makePack()

    const byAlias = createResourcePackStack({ activePackRoot: projPack, devPackPath: devPack })
    const byNeutral = createResourcePackStack({
      activePackRoot: projPack,
      gameDataDirs: [join(devPack, 'data')]
    })
    expect(byNeutral.orderedRoots).toEqual(byAlias.orderedRoots)
    expect(byAlias.orderedRoots.map((p) => p.split(/[\\/]/).at(-1))).toEqual([
      'vanilla_base',
      'vanilla',
      'vanilla_netease',
      projPack.split(/[\\/]/).at(-1)
    ])
    expect(byAlias.resolveTextureFile('textures/ui/shared')).toContain('vanilla_base')
    expect(byAlias.resolveTextureSidecar('textures/ui/shared')).toContain('vanilla')
  })

  it('keeps createResourcePackStack deterministic by default and supports explicit basePackRoots / discovery', () => {
    const basePack = tracker.makePack('nw-base-')
    const projPack = tracker.makePack('nw-proj-')

    const pure = createResourcePackStack({ activePackRoot: projPack })
    expect(pure.baseOrderedRoots).toEqual([])
    expect(pure.orderedRoots).toEqual([projPack])

    const explicit = createResourcePackStack({
      activePackRoot: projPack,
      basePackRoots: [basePack]
    })
    expect(explicit.baseOrderedRoots).toEqual([basePack])
    expect(explicit.orderedRoots).toEqual([basePack, projPack])

    const discovered = discoverDefaultBasePacks({
      env: { JSONUI_BASE_UI: join(basePack, 'ui') },
      homeDir: tracker.makeDir('nw-empty-home-')
    })
    expect(discovered).toEqual([basePack])
  })

  it('isolates PreviewStateStore across independent hosts and supports prebuilt stack + dispose', () => {
    const pack = tracker.makePack()
    const fixtureFile = join(pack, 'preview_state.json')
    writeFileSync(
      fixtureFile,
      JSON.stringify({
        'demo.main': { bindings: { '#greeting': 'First' } }
      })
    )
    const doc = JSON.stringify({
      namespace: 'demo',
      main: {
        type: 'panel',
        size: [120, 40],
        controls: [{ title: { type: 'label', text: '#greeting' } }]
      }
    })
    const overlays: readonly DirtyDocOverlay[] = []
    const stack = createResourcePackStack({ activePackRoot: pack })

    const hostA = createJsonUiEngineHost({ maxCachedStacks: 2 })
    const hostB = createJsonUiEngineHost({ maxCachedStacks: 2 })

    const resA1 = hostA.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'main.json'),
      stack,
      dirtyDocs: overlays,
      width: 120,
      height: 40
    })
    const resB1 = hostB.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'main.json'),
      stack,
      width: 120,
      height: 40
    })
    expect(resA1.labels[0]?.text).toBe('First')
    expect(resB1.labels[0]?.text).toBe('First')

    // PreviewStateStore 实例互不干扰
    const store1 = new PreviewStateStore(2)
    const store2 = new PreviewStateStore(2)
    expect(store1.load({ packRoot: pack, ref: 'demo.main' }).bindings['#greeting']).toBe('First')
    expect(store2.load({ packRoot: pack, ref: 'demo.main' }).bindings['#greeting']).toBe('First')
    store1.clear()
    expect(store2.load({ packRoot: pack, ref: 'demo.main' }).bindings['#greeting']).toBe('First')

    writeFileSync(
      fixtureFile,
      JSON.stringify({
        'demo.main': { bindings: { '#greeting': 'Updated' } }
      })
    )
    hostA.invalidatePack(pack)
    const resA2 = hostA.renderScene({
      sourceText: doc,
      filePath: join(pack, 'ui', 'main.json'),
      stack,
      width: 120,
      height: 40
    })
    expect(resA2.labels[0]?.text).toBe('Updated')
    hostA.dispose()
    hostB.dispose()
  })
})
