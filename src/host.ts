/** 常驻离线渲染宿主：基于统一 ResourcePackStack 分层缓存只读基座 UI、项目模板、纹理、字体与预览状态。 */
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import {
  isRecord,
  parseJsonc,
  toControlKind,
  type ControlKind,
  type DirtyDocOverlay,
  type EditableNode,
  type JsonUiRecord,
  type PreviewPreset,
  type RenderSceneResult
} from './core'
import { parseDocumentTree } from './document'
import {
  createResourcePackStack,
  FontMetricsStore,
  loadLangTable,
  PreviewStateStore,
  TextureStore,
  type ResourcePackStack
} from './pack'
import { RENDER_SCALE, renderResolvedScene } from './paint'
import { MAX_RASTER_DIM } from './raster'
import { qualifyBase, UiIndex } from './templates'

export interface RenderSceneOptions {
  readonly sourceText: string
  readonly filePath: string
  /** 可选：直接传入已构造好的 ResourcePackStack（优先级高于下方路径字段）。 */
  readonly stack?: ResourcePackStack
  readonly packRoot?: string
  readonly projectPackRoots?: readonly string[]
  readonly basePackRoots?: readonly string[]
  readonly gameDataDirs?: readonly string[]
  readonly baseUiDir?: string
  readonly devPackPath?: string | null
  readonly discoverDefaultBasePacks?: boolean
  readonly ref?: string
  readonly width?: number
  readonly height?: number
  readonly preset?: PreviewPreset
  readonly safezoneInsets?: readonly [number, number]
  readonly scenario?: string
  readonly dirtyDocs?: readonly DirtyDocOverlay[]
  readonly includeHeadlessLabels?: boolean
  readonly isolateNodePath?: string
  readonly skipRaster?: boolean
}

export interface JsonUiEngineHostOptions {
  /** 允许同时缓存的资源包栈数量上限（默认 4，避免多项目切换时反复冷启动）。 */
  readonly maxCachedStacks?: number
  /** preview_state.json 实例级缓存条目上限（默认 16）。 */
  readonly maxPreviewFixtures?: number
}

export interface JsonUiEngineHost {
  renderScene(options: RenderSceneOptions): RenderSceneResult
  invalidatePack(packRoot?: string): void
  dispose(): void
}

interface BaseCache {
  readonly key: string
  readonly index: UiIndex
}

interface ParsedSourceCache {
  readonly sourceText: string
  readonly filePath: string
  readonly dirtyKey: string
  readonly stackKey: string
  readonly namespace: string
  readonly refs: readonly string[]
  readonly index: UiIndex
}

interface HostState {
  readonly maxCachedStacks: number
  readonly previewStore: PreviewStateStore
  baseCache: BaseCache | null
  lastDoc: ParsedSourceCache | null
  readonly stackCaches: Map<string, ResourcePackStack>
  readonly packIndexCaches: Map<string, UiIndex>
  readonly textureCaches: Map<string, TextureStore>
  readonly fontCaches: Map<string, FontMetricsStore>
  readonly langCaches: Map<string, Record<string, string>>
}

const DEFAULT_MAX_STACK_CACHES = 4
const MAX_LOGICAL_DIM = Math.floor(MAX_RASTER_DIM / RENDER_SCALE)

function normalizeRootPath(p: string): string {
  const abs = resolve(p)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

function touchGet<T>(map: Map<string, T>, key: string): T | undefined {
  const value = map.get(key)
  if (value === undefined) return undefined
  map.delete(key)
  map.set(key, value)
  return value
}

function putBounded<T>(map: Map<string, T>, key: string, value: T, limit: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function pickRef(explicit: string | undefined, refs: readonly string[]): string {
  if (explicit) {
    if (refs.includes(explicit)) return explicit
    const tail = explicit.includes('.') ? explicit.split('.').at(-1) : explicit
    const matched = refs.filter((r) => r.split('.').at(-1) === tail)
    if (matched.length === 1 && matched[0] !== undefined) return matched[0]
  }
  const mains = refs.filter((r) => r.endsWith('.main'))
  if (mains.length === 1 && mains[0] !== undefined) return mains[0]
  return refs[0] ?? ''
}

function getStack(state: HostState, options: RenderSceneOptions): ResourcePackStack {
  if (options.stack) return options.stack
  const key = [
    options.packRoot ?? '',
    (options.projectPackRoots ?? []).join(','),
    (options.basePackRoots ?? []).join(','),
    (options.gameDataDirs ?? []).join(','),
    options.baseUiDir ?? '',
    options.devPackPath ?? '',
    options.discoverDefaultBasePacks ? '1' : '0'
  ].join('|')
  const cached = touchGet(state.stackCaches, key)
  if (cached) return cached
  const stack = createResourcePackStack({
    activePackRoot: options.packRoot,
    projectPackRoots: options.projectPackRoots,
    basePackRoots: options.basePackRoots,
    gameDataDirs: options.gameDataDirs,
    baseUiDir: options.baseUiDir,
    devPackPath: options.devPackPath,
    discoverDefaultBasePacks: options.discoverDefaultBasePacks
  })
  putBounded(state.stackCaches, key, stack, state.maxCachedStacks)
  return stack
}

function getBaseCache(state: HostState, stack: ResourcePackStack): BaseCache {
  if (state.baseCache && state.baseCache.key === stack.baseCacheKey) return state.baseCache
  const index = new UiIndex()
  for (const uiDir of stack.uiDirectories(stack.baseOrderedRoots)) {
    index.indexDirectoryLazy(uiDir)
  }
  state.baseCache = { key: stack.baseCacheKey, index }
  state.packIndexCaches.clear()
  state.lastDoc = null
  return state.baseCache
}

function getPackIndex(state: HostState, base: BaseCache, stack: ResourcePackStack): UiIndex {
  const projectRoots = stack.orderedRoots.filter((r) => !stack.baseOrderedRoots.includes(r))
  if (projectRoots.length === 0) return base.index.createOverlay()
  let cached = touchGet(state.packIndexCaches, stack.cacheKey)
  if (!cached) {
    cached = base.index.createOverlay()
    for (const uiDir of stack.uiDirectories(projectRoots)) {
      cached.loadDirectory(uiDir, true)
    }
    putBounded(state.packIndexCaches, stack.cacheKey, cached, state.maxCachedStacks)
  }
  return cached.createOverlay()
}

function getTextures(state: HostState, stack: ResourcePackStack): TextureStore {
  const cached = touchGet(state.textureCaches, stack.cacheKey)
  if (cached) {
    cached.missing.clear()
    return cached
  }
  const store = new TextureStore(stack)
  putBounded(state.textureCaches, stack.cacheKey, store, state.maxCachedStacks)
  return store
}

function getFonts(state: HostState, stack: ResourcePackStack): FontMetricsStore {
  const cached = touchGet(state.fontCaches, stack.cacheKey)
  if (cached) return cached
  const store = new FontMetricsStore(stack)
  putBounded(state.fontCaches, stack.cacheKey, store, state.maxCachedStacks)
  return store
}

function getLang(state: HostState, stack: ResourcePackStack): Record<string, string> {
  const cached = touchGet(state.langCaches, stack.cacheKey)
  if (cached) return cached
  const table = loadLangTable(stack.overlayRoots)
  putBounded(state.langCaches, stack.cacheKey, table, state.maxCachedStacks)
  return table
}

function applyDirtyOverlays(index: UiIndex, options: RenderSceneOptions): void {
  for (const overlay of options.dirtyDocs ?? []) {
    if (overlay.filePath === options.filePath) continue
    try {
      const parsed = parseJsonc(overlay.text)
      if (isRecord(parsed) && typeof parsed['namespace'] === 'string' && parsed['namespace']) {
        index.addDocument(parsed, true, { filePath: overlay.filePath, writable: true })
      }
    } catch {
      // 忽略暂未合法的脏文件覆盖
    }
  }
}

function dirtyOverlayKey(options: RenderSceneOptions): string {
  const list = options.dirtyDocs
  if (!list || list.length === 0) return ''
  const hash = createHash('sha256')
  for (const d of list) {
    hash.update(d.filePath)
    hash.update('\u0000')
    hash.update(d.text)
    hash.update('\u0000')
  }
  return hash.digest('hex')
}

function resolveDocOverlay(
  state: HostState,
  stack: ResourcePackStack,
  options: RenderSceneOptions
): ParsedSourceCache {
  const dirtyKey = dirtyOverlayKey(options)
  if (
    state.lastDoc &&
    state.lastDoc.stackKey === stack.cacheKey &&
    state.lastDoc.filePath === options.filePath &&
    state.lastDoc.sourceText === options.sourceText &&
    state.lastDoc.dirtyKey === dirtyKey
  ) {
    return state.lastDoc
  }
  const base = getBaseCache(state, stack)
  const index = getPackIndex(state, base, stack)
  applyDirtyOverlays(index, options)
  const parsed = parseJsonc(options.sourceText)
  if (!isRecord(parsed)) throw new Error('JSON UI 文件根节点必须是对象')
  const namespace =
    typeof parsed['namespace'] === 'string' && parsed['namespace'] ? parsed['namespace'] : 'preview'
  const docWithNs: JsonUiRecord = parsed['namespace'] ? parsed : { ...parsed, namespace }
  const refs = index.addDocument(docWithNs, true, { filePath: options.filePath, writable: true })
  const entry: ParsedSourceCache = {
    sourceText: options.sourceText,
    filePath: options.filePath,
    dirtyKey,
    stackKey: stack.cacheKey,
    namespace,
    refs,
    index
  }
  state.lastDoc = entry
  return entry
}

function resolveEditableNodeTypes(
  nodes: readonly EditableNode[],
  doc: ParsedSourceCache,
  out: Record<string, ControlKind>
): void {
  for (const node of nodes) {
    if (node.props['type'] === undefined && node.extendsRef && !node.extendsRef.startsWith('$')) {
      const target = qualifyBase(node.extendsRef, doc.namespace)
      const rawType = target ? doc.index.resolveControlType(target) : null
      if (rawType) out[node.path] = toControlKind(rawType)
    }
    if (node.children.length > 0) resolveEditableNodeTypes(node.children, doc, out)
  }
}

function collectRefMetadata(doc: ParsedSourceCache): {
  readonly resolvedTypes: Record<string, ControlKind>
  readonly baseScreenPaths: string[]
} {
  const resolvedTypes: Record<string, ControlKind> = {}
  const baseScreenPaths: string[] = []
  for (const ref of doc.refs) {
    const dot = ref.lastIndexOf('.')
    const path = `/${dot >= 0 ? ref.slice(dot + 1) : ref}`
    const rawType = doc.index.resolveControlType(ref)
    if (rawType) resolvedTypes[path] = toControlKind(rawType)
    if (doc.index.inheritsBaseScreen(ref)) baseScreenPaths.push(path)
  }
  try {
    const parsedTree = parseDocumentTree(doc.sourceText)
    resolveEditableNodeTypes(parsedTree.nodes, doc, resolvedTypes)
  } catch {
    // 解析失败时保留顶层类型结果
  }
  return { resolvedTypes, baseScreenPaths }
}

function emptySceneResult(
  doc: ParsedSourceCache,
  dims: { readonly width: number; readonly height: number; readonly skipRaster?: boolean }
): RenderSceneResult {
  const { width, height, skipRaster } = dims
  const rgba = skipRaster
    ? new Uint8Array(0)
    : new Uint8Array(width * RENDER_SCALE * height * RENDER_SCALE * 4)
  return {
    rgba,
    width,
    height,
    scale: RENDER_SCALE,
    namespace: doc.namespace,
    ref: '',
    refs: [],
    scenarios: [],
    nodes: [],
    labels: [],
    diagnostics: [],
    resolvedTypes: {},
    baseScreenPaths: [],
    renderMs: 0
  }
}

function normalizeIsolatePath(raw?: string): string | undefined {
  if (!raw) return undefined
  const clean = raw.trim().replace(/\/+$/, '')
  if (!clean) return undefined
  return clean.startsWith('/') ? clean : `/${clean}`
}

function pickIsolateRef(
  isolatePath: string | undefined,
  explicit: string | undefined,
  doc: ParsedSourceCache
): string {
  if (isolatePath) {
    const rootSeg = isolatePath.split('/').filter(Boolean)[0]
    if (rootSeg) {
      const candidate = `${doc.namespace}.${rootSeg}`
      if (doc.refs.includes(candidate)) return candidate
    }
  }
  return pickRef(explicit, doc.refs)
}

function clampDim(raw: number | undefined, fallback: number): number {
  const val = raw ?? fallback
  if (!Number.isFinite(val)) return fallback
  return Math.max(1, Math.min(MAX_LOGICAL_DIM, Math.round(val)))
}

function renderWithHost(state: HostState, options: RenderSceneOptions): RenderSceneResult {
  const width = clampDim(options.width, 640)
  const height = clampDim(options.height, 360)
  const stack = getStack(state, options)
  const doc = resolveDocOverlay(state, stack, options)
  const isolateNodePath = normalizeIsolatePath(options.isolateNodePath)
  const ref = pickIsolateRef(isolateNodePath, options.ref, doc)
  if (!ref) return emptySceneResult(doc, { width, height, skipRaster: options.skipRaster })
  doc.index.problems.length = 0
  const preview = state.previewStore.load({
    packRoot: options.packRoot ?? options.stack?.overlayRoots[0],
    ref,
    preset: options.preset ?? 'desktop',
    safezoneInsets: options.safezoneInsets,
    scenario: options.scenario
  })
  const scene = renderResolvedScene({
    index: doc.index,
    textures: getTextures(state, stack),
    fonts: getFonts(state, stack),
    state: preview,
    lang: getLang(state, stack),
    namespace: doc.namespace,
    ref,
    refs: doc.refs,
    width,
    height,
    includeHeadlessLabels: options.includeHeadlessLabels,
    isolateNodePath,
    skipRaster: options.skipRaster
  })
  return { ...scene, ...collectRefMetadata(doc) }
}

function cacheKeyMatchesRoot(cacheKey: string, targetRoot: string): boolean {
  return cacheKey.split('|').some((segment) => segment && normalizeRootPath(segment) === targetRoot)
}

function clearPackCache(state: HostState, packRoot?: string): void {
  state.lastDoc = null
  state.previewStore.clear()
  if (!packRoot) {
    state.baseCache = null
    state.stackCaches.clear()
    state.packIndexCaches.clear()
    state.textureCaches.clear()
    state.fontCaches.clear()
    state.langCaches.clear()
    return
  }
  const target = normalizeRootPath(packRoot)
  if (state.baseCache && cacheKeyMatchesRoot(state.baseCache.key, target)) {
    state.baseCache = null
  }
  for (const [k, stack] of [...state.stackCaches.entries()]) {
    if (stack.orderedRoots.some((r) => normalizeRootPath(r) === target)) {
      state.stackCaches.delete(k)
    }
  }
  for (const map of [
    state.packIndexCaches,
    state.textureCaches,
    state.fontCaches,
    state.langCaches
  ]) {
    for (const k of [...map.keys()]) {
      if (cacheKeyMatchesRoot(k, target)) map.delete(k)
    }
  }
}

export function createJsonUiEngineHost(options: JsonUiEngineHostOptions = {}): JsonUiEngineHost {
  const maxCachedStacks = Math.max(
    1,
    Math.trunc(options.maxCachedStacks ?? DEFAULT_MAX_STACK_CACHES)
  )
  const state: HostState = {
    maxCachedStacks,
    previewStore: new PreviewStateStore(options.maxPreviewFixtures),
    baseCache: null,
    lastDoc: null,
    stackCaches: new Map(),
    packIndexCaches: new Map(),
    textureCaches: new Map(),
    fontCaches: new Map(),
    langCaches: new Map()
  }
  return {
    renderScene: (renderOptions) => renderWithHost(state, renderOptions),
    invalidatePack: (packRoot) => clearPackCache(state, packRoot),
    dispose: () => clearPackCache(state)
  }
}
