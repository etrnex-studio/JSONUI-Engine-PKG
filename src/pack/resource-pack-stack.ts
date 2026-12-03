/** 模拟基岩版/MODPC 资源包叠层加载器：统一管理 UI、纹理、九宫格 sidecar、字体与本地化的查找优先级。 */
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface ResourcePackStackInput {
  readonly activePackRoot?: string
  readonly projectPackRoots?: readonly string[]
  readonly baseUiDir?: string
  readonly devPackPath?: string | null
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

const normalizeFsPath = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p)

/** 校验目标文件的真实路径（解析符号链接后）严格位于根目录之内。 */
export function isRealPathInside(root: string, candidate: string): boolean {
  try {
    const realRoot = normalizeFsPath(realpathSync(root))
    const realCandidate = normalizeFsPath(realpathSync(candidate))
    const rel = relative(realRoot, realCandidate)
    return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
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
  if (input.devPackPath) {
    dirs.push(join(input.devPackPath, 'data'), join(input.devPackPath, 'Game', 'data'))
  }
  const explicit = input.baseUiDir || process.env['JSONUI_BASE_UI']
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

function collectFallbackSamplePacks(): string[] {
  const candidates = [
    process.env['BEDROCK_SAMPLES'] ? join(process.env['BEDROCK_SAMPLES'], 'resource_pack') : '',
    join(homedir(), '.cache', 'bedrock-samples', 'resource_pack')
  ]
  return candidates.filter((c) => Boolean(c) && isDir(c)).map((c) => resolve(c))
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
  /** MODPC 内置字体目录（data/fonts 或 Game/data/fonts）。 */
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
  const explicitBase = collectExplicitBasePack(input.baseUiDir || process.env['JSONUI_BASE_UI'])
  const baseOrderedRoots =
    modpcPacks.length > 0 || explicitBase.length > 0
      ? [...modpcPacks, ...explicitBase]
      : collectFallbackSamplePacks()

  const active = input.activePackRoot ? resolve(input.activePackRoot) : null
  const extraProjects = (input.projectPackRoots ?? [])
    .map((r) => resolve(r))
    .filter((r) => r !== active)
  const projectOrderedRoots = active ? [...extraProjects, active] : extraProjects
  const builtinFontsDir = dataDirs.map((d) => join(d, 'fonts')).find(isDir) ?? null

  return new ResourcePackStack({ baseOrderedRoots, projectOrderedRoots, builtinFontsDir })
}
