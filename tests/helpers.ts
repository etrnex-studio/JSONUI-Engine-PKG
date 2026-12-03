import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Raster } from '../src/raster'

export function createTempTracker() {
  const dirs: string[] = []
  return {
    makeDir(prefix = 'nw-jsonui-test-'): string {
      const dir = mkdtempSync(join(tmpdir(), prefix))
      dirs.push(dir)
      return dir
    },
    makePack(prefix = 'nw-jsonui-test-'): string {
      const dir = this.makeDir(prefix)
      mkdirSync(join(dir, 'textures', 'ui'), { recursive: true })
      mkdirSync(join(dir, 'ui'), { recursive: true })
      const tex = new Raster(16, 16)
      tex.clear([0, 0, 16, 16], [80, 165, 53, 255])
      writeFileSync(join(dir, 'textures', 'ui', 'panel_bg.png'), tex.toPng())
      return dir
    },
    cleanup(): void {
      while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
    }
  }
}
