/** 模拟基岩版/MODPC 资源包叠层加载器：统一管理 UI、纹理、九宫格 sidecar、字体与本地化的查找优先级。 */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { isRealPathInside } from '../core/safe-path'
import { discoverDefaultBasePacks } from './discovery'

export interface ResourcePackStackInput {
  /** 当前正在编辑或优先覆写的资源包根目录（优先级最高）。 */
  readonly activePackRoot?: string
  /** 同项目内的其他资源包根目录（低→高顺序，优先级低于 activePackRoot）。 */
  readonly projectPackRoots?: readonly string[]
  /** 显式传入的基座资源包根目录列表（低→高顺序，例如原版 vanilla / 扩展基座包）。 */
  readonly basePackRoots?: readonly string[]
  /** 显式传入的游戏数据目录列表（包含 `resource_packs/` 与 `fonts/`，如客户端 `data/`）。 */
  readonly gameDataDirs?: readonly string[]
  /** 单个基座 UI 目录或其所属资源包根目录。 */
  readonly baseUiDir?: string
  /** 游戏客户端安装根目录的便捷别名（自动探测其 `data/` 与 `Game/data/`）。 */
  readonly devPackPath?: string | null
  /** 未显式提供任何基座包时，是否自动探测本机环境变量与缓存目录（默认 false，保持纯确定性）。 */
  readonly discoverDefaultBasePacks?: boolean
}

const isDir = (dir: string): boolean => {
  try {
    return statSync(dir).isDirectory()
  } catch {
    return false
  }
}

const isFile = (file: string): boolean => {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

const AUX_PACK_ORDER = new Map<string, number>([
  ['vanilla_base', 100],
  ['vanilla', 200],
  ['chemistry', 400],
  ['beta', 450],
  ['persona', 460],
  ['vanilla_login', 470],
  ['vanilla_trial', 480],
  ['vanilla_netease', 500],
  ['vanilla_netease_editor', 600]
])

function versionScore(name: string, prefix: string): number | null {
  if (!name.startsWith(prefix)) return null
  const parts = name
    .slice(prefix.length)
    .split('.')
    .map((p) => Number(p))
  if (parts.length === 0 || parts.some((n) => !Number.isFinite(n))) return null
  const [maj = 0, min = 0, patch = 0] = parts
  return maj * 10000 + min * 100 + patch
}

function packRank(name: string): number | null {
  const fixed = AUX_PACK_ORDER.get(name)
  if (fixed !== undefined) return fixed
  const vanillaVer = versionScore(name, 'vanilla_')
  if (vanillaVer !== null) return 300 + vanillaVer / 1_000_000
  const chemVer = versionScore(name, 'chemistry_')
  if (chemVer !== null) return 410 + chemVer / 1_000_000
  return null
}

function discoverDataDirs(input: ResourcePackStackInput): string[] {
  const dirs: string[] = []
  for (const dataDir of input.gameDataDirs ?? []) {
    if (dataDir) dirs.push(dataDir)
  }
  if (input.devPackPath) {
    dirs.push(join(input.devPackPath, 'data'), join(input.devPackPath, 'Game', 'data'))
  }
  const explicit = input.baseUiDir
  if (explicit && existsSync(explicit)) {
    const asPack = basename(explicit) === 'ui' ? dirname(explicit) : explicit
    if (basename(dirname(asPack)) === 'resource_packs') dirs.push(dirname(dirname(asPack)))
  }
  return [...new Set(dirs.map((d) => resolve(d)))].filter(isDir)
}

function collectModpcResourcePacks(dataDirs: readonly string[]): string[] {
  const ranked: { readonly rank: number; readonly path: string }[] = []
  for (const dataDir of dataDirs) {
    const rpDir = join(dataDir, 'resource_packs')
    if (!isDir(rpDir)) continue
    for (const entry of readdirSync(rpDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const rank = packRank(entry.name)
      if (rank === null) continue
      const full = join(rpDir, entry.name)
      if (isDir(join(full, 'ui')) || isDir(join(full, 'textures')) || isDir(join(full, 'font'))) {
        ranked.push({ rank, path: full })
      }
    }
  }
  ranked.sort((a, b) => a.rank - b.rank || a.path.localeCompare(b.path))
  return [...new Set(ranked.map((item) => item.path))]
}

function collectExplicitBasePack(explicit?: string): string[] {
  if (!explicit || !existsSync(explicit)) return []
  const packRoot = basename(explicit) === 'ui' ? dirname(explicit) : explicit
  if (basename(dirname(packRoot)) === 'resource_packs') return []
  return [resolve(packRoot)]
}

function dedupeExisting(roots: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of roots) {
    if (!raw) continue
    const abs = resolve(raw)
    if (!seen.has(abs) && isDir(abs)) {
      seen.add(abs)
      out.push(abs)
    }
  }
  return out
}

const DRIVE_PREFIX_RE = /^[A-Za-z]:/
const GLYPH_HEX_RE = /^[0-9A-Fa-f]{2}$/

function hasUnsafeSegments(relPath: string): boolean {
  return relPath.split('/').some((seg) => !seg || seg === '.' || seg === '..')
}

function normalizeTextureRel(texturePath: string): string {
  if (!texturePath || texturePath.includes('\0') || texturePath.includes(':')) return ''
  if (DRIVE_PREFIX_RE.test(texturePath)) return ''
  const cleaned = texturePath.replaceAll('\\', '/').replace(/^\/+/, '')
  if (!cleaned || hasUnsafeSegments(cleaned)) return ''
  const ext = extname(cleaned)
  const stem = ext ? cleaned.slice(0, -ext.length) : cleaned
  if (!stem || hasUnsafeSegments(stem)) return ''
  return stem
}

function resolveGlyphFileName(page: string): string | null {
  if (page === 'default8' || page === 'ascii_sga') return `${page}.png`
  if (GLYPH_HEX_RE.test(page)) return `glyph_${page.toUpperCase()}.png`
  return null
}

export class ResourcePackStack {
  /** 从低到高优先级（原版基座 → 网易扩展 → 项目其他资源包 → 当前资源包）。 */
  readonly orderedRoots: readonly string[]
  /** 从高到低优先级（首命中覆写查找：纹理、sidecar、字库图集）。 */
  readonly overlayRoots: readonly string[]
  /** 仅包含游戏基座包的低到高序列，供引擎缓存只读基座索引。 */
  readonly baseOrderedRoots: readonly string[]
  /** 客户端内置字体目录（data/fonts 或 Game/data/fonts）。 */
  readonly builtinFontsDir: string | null
  readonly cacheKey: string
  readonly baseCacheKey: string

  constructor(options: {
    readonly baseOrderedRoots: readonly string[]
    readonly projectOrderedRoots: readonly string[]
    readonly builtinFontsDir: string | null
  }) {
    this.baseOrderedRoots = dedupeExisting(options.baseOrderedRoots)
    const projectOnly = dedupeExisting(options.projectOrderedRoots).filter(
      (r) => !this.baseOrderedRoots.includes(r)
    )
    this.orderedRoots = [...this.baseOrderedRoots, ...projectOnly]
    this.overlayRoots = [...this.orderedRoots].reverse()
    this.builtinFontsDir = options.builtinFontsDir
    this.baseCacheKey = this.baseOrderedRoots.join('|')
    this.cacheKey = this.orderedRoots.join('|')
  }

  uiDirectories(roots: readonly string[] = this.orderedRoots): readonly string[] {
    const dirs: string[] = []
    for (const root of roots) {
      const uiSub = join(root, 'ui')
      if (isDir(uiSub)) dirs.push(uiSub)
    }
    return dirs
  }

  fontPackRoots(): readonly string[] {
    return this.orderedRoots.filter((root) => isDir(join(root, 'font')))
  }

  resolveTextureFile(texturePath: string): string | null {
    const stem = normalizeTextureRel(texturePath)
    if (!stem) return null
    for (const root of this.overlayRoots) {
      const png = join(root, `${stem}.png`)
      if (isFile(png) && isRealPathInside(root, png)) return png
    }
    return null
  }

  resolveTextureSidecar(texturePath: string): string | null {
    const stem = normalizeTextureRel(texturePath)
    if (!stem) return null
    for (const root of this.overlayRoots) {
      const sidecar = join(root, `${stem}.json`)
      if (isFile(sidecar) && isRealPathInside(root, sidecar)) return sidecar
    }
    return null
  }

  resolveGlyphSheetFile(page: string): string | null {
    const fileName = resolveGlyphFileName(page)
    if (!fileName) return null
    for (const root of this.overlayRoots) {
      const file = join(root, 'font', fileName)
      if (isFile(file) && isRealPathInside(root, file)) return file
    }
    return null
  }
}

export function createResourcePackStack(input: ResourcePackStackInput): ResourcePackStack {
  const dataDirs = discoverDataDirs(input)
  const modpcPacks = collectModpcResourcePacks(dataDirs)
  const explicitBase = [...(input.basePackRoots ?? []), ...collectExplicitBasePack(input.baseUiDir)]
  const baseOrderedRoots =
    modpcPacks.length > 0 || explicitBase.length > 0
      ? [...modpcPacks, ...explicitBase]
      : input.discoverDefaultBasePacks
        ? discoverDefaultBasePacks()
        : []

  const active = input.activePackRoot ? resolve(input.activePackRoot) : null
  const extraProjects = (input.projectPackRoots ?? [])
    .map((r) => resolve(r))
    .filter((r) => r !== active)
  const projectOrderedRoots = active ? [...extraProjects, active] : extraProjects
  const builtinFontsDir = dataDirs.map((d) => join(d, 'fonts')).find(isDir) ?? null

  return new ResourcePackStack({ baseOrderedRoots, projectOrderedRoots, builtinFontsDir })
}
