/** JSON UI 模板索引与继承展开：支持 _ui_defs、分层 $variables 作用域、property_bag 继承与 modifications。 */
import { basename, join } from 'node:path'
import { isForbiddenKey, isRecord, splitControlKey } from '../document/jsonc'
import { isRealPathInside } from '../pack/resource-pack-stack'
import type { JsonUiRecord } from '../types'
import { evalCondition } from './expression'
import {
  applyArrayModifications,
  cloneValue,
  inheritsBaseScreenFromLookup,
  mergeControlLayers,
  mergeOriginOnResolve,
  qualifyBase,
  qualifyControlObject,
  resolveTypeFromLookup
} from './template-origin'
import {
  collectScope,
  isUiFile,
  orderedUiFiles,
  peekUiNamespace,
  readUiJsonFile,
  safeCopyInto,
  substituteValue,
  type ExpansionBudget
} from './ui-files'

const MAX_EXPAND_NODES = 10_000
const MAX_SUB_STEPS = 50_000

interface DefEntry {
  readonly qualified: JsonUiRecord
  readonly base: string | null
  readonly namespace: string
  readonly sourceFile: string | null
  readonly sourceWritable: boolean
}

interface ExpandContext {
  readonly scope: JsonUiRecord
  readonly depth: number
  readonly namespace: string
  readonly preserveHidden?: boolean
  readonly budget: ExpansionBudget
}

function buildResolvedDef(ref: string, entry: DefEntry, parent: JsonUiRecord): JsonUiRecord {
  return {
    ...mergeControlLayers(parent, entry.qualified),
    _inheritedFrom: entry.base ?? '',
    _templateFile: String(parent['_origFile'] ?? ''),
    _templateWritable: Boolean(parent['_origWritable']),
    _origRef: entry.qualified['_origRef'] ?? ref,
    _origFile: entry.sourceFile ?? '',
    _origPath: entry.qualified['_origPath'] ?? `/${ref.split('.').at(-1) ?? ''}`,
    _origWritable: entry.sourceWritable
  }
}

const MAX_DEF_CACHE = 512

interface LazyNamespaceFile {
  readonly file: string
  readonly writable: boolean
}

export class UiIndex {
  readonly defs = new Map<string, DefEntry>()
  readonly globals: JsonUiRecord
  readonly problems: string[] = []
  private readonly parent: UiIndex | null
  private readonly replacedNamespaces = new Set<string>()
  private readonly defCache = new Map<string, readonly [JsonUiRecord, string]>()
  private readonly lazyNamespaces = new Map<string, LazyNamespaceFile[]>()

  constructor(parent: UiIndex | null = null) {
    this.parent = parent
    this.globals = Object.create(null) as JsonUiRecord
    safeCopyInto(this.globals, parent ? parent.globals : { $touch: false, $desktop_screen: true })
  }

  createOverlay(): UiIndex {
    return new UiIndex(this)
  }
  resolveControlType(ref: string): string | null {
    return resolveTypeFromLookup((r) => this.lookupDef(r), ref)
  }
  inheritsBaseScreen(ref: string): boolean {
    return inheritsBaseScreenFromLookup((r) => this.lookupDef(r), ref)
  }
  private materializeNamespace(ns: string): void {
    if (!ns) return
    const files = this.lazyNamespaces.get(ns)
    if (!files) return
    this.lazyNamespaces.delete(ns)
    for (const item of files) {
      try {
        const parsed = readUiJsonFile(item.file)
        if (isRecord(parsed) && typeof parsed['namespace'] === 'string' && parsed['namespace']) {
          this.addDocument(parsed, false, { filePath: item.file, writable: item.writable })
        }
      } catch {
        this.problems.push(`跳过无法解析的 UI 文件：${basename(item.file)}`)
      }
    }
  }
  private lookupDef(ref: string): DefEntry | undefined {
    const dot = ref.indexOf('.')
    const ns = dot > 0 ? ref.slice(0, dot) : ''
    this.materializeNamespace(ns)
    const own = this.defs.get(ref)
    if (own) return own
    if (!this.parent) return undefined
    if (ns && this.replacedNamespaces.has(ns)) return undefined
    return this.parent.lookupDef(ref)
  }

  private loadGlobalsFile(uiDir: string): void {
    const globalsFile = join(uiDir, '_global_variables.json')
    if (!isUiFile(globalsFile) || !isRealPathInside(uiDir, globalsFile)) return
    try {
      const parsed = readUiJsonFile(globalsFile)
      if (isRecord(parsed)) safeCopyInto(this.globals, parsed)
    } catch {
      this.problems.push(`无法解析全局变量文件：${globalsFile}`)
    }
  }

  /** 仅为目录建立 namespace 到文件路径的轻量索引，真正引用到该命名空间时再解析。 */
  indexDirectoryLazy(uiDir: string, sourceWritable = false): void {
    this.loadGlobalsFile(uiDir)
    for (const file of orderedUiFiles(uiDir)) {
      const ns = peekUiNamespace(file)
      if (!ns) continue
      let list = this.lazyNamespaces.get(ns)
      if (!list) {
        list = []
        this.lazyNamespaces.set(ns, list)
      }
      list.push({ file, writable: sourceWritable })
    }
  }

  loadDirectory(uiDir: string, sourceWritable = false): string[] {
    this.loadGlobalsFile(uiDir)
    const refs: string[] = []
    for (const file of orderedUiFiles(uiDir)) {
      try {
        const parsed = readUiJsonFile(file)
        if (isRecord(parsed) && typeof parsed['namespace'] === 'string' && parsed['namespace']) {
          refs.push(
            ...this.addDocument(parsed, false, { filePath: file, writable: sourceWritable })
          )
        }
      } catch {
        this.problems.push(`跳过无法解析的 UI 文件：${basename(file)}`)
      }
    }
    return refs
  }

  private registerControl(
    key: string,
    val: JsonUiRecord,
    meta: { readonly namespace: string; readonly file: string | null; readonly writable: boolean }
  ): string {
    const [name, rawBase] = splitControlKey(key)
    const ref = `${meta.namespace}.${name}`
    const qualified = qualifyControlObject(val, meta.namespace, {
      origin: { ref, file: meta.file, path: `/${name}`, writable: meta.writable }
    })
    this.defs.set(ref, {
      qualified,
      base: qualifyBase(rawBase, meta.namespace),
      namespace: meta.namespace,
      sourceFile: meta.file,
      sourceWritable: meta.writable
    })
    return ref
  }

  addDocument(
    doc: JsonUiRecord,
    replaceNamespace = false,
    sourceMeta?: { readonly filePath?: string; readonly writable?: boolean }
  ): string[] {
    const namespace = typeof doc['namespace'] === 'string' ? doc['namespace'] : ''
    if (!namespace) return []
    this.defCache.clear()
    if (replaceNamespace) this.clearNamespace(namespace)
    const meta = {
      namespace,
      file: sourceMeta?.filePath ?? null,
      writable: Boolean(sourceMeta?.writable)
    }
    const entries = Object.entries(doc).filter(
      (pair): pair is [string, JsonUiRecord] =>
        pair[0] !== 'namespace' && !isForbiddenKey(pair[0]) && isRecord(pair[1])
    )
    return entries.map(([key, val]) => this.registerControl(key, val, meta))
  }

  private clearNamespace(namespace: string): void {
    this.replacedNamespaces.add(namespace)
    this.lazyNamespaces.delete(namespace)
    for (const [k, entry] of this.defs) {
      if (entry.namespace === namespace) this.defs.delete(k)
    }
  }

  resolve(options: {
    readonly ref: string
    readonly overrides?: JsonUiRecord
    readonly env?: JsonUiRecord
    readonly depth?: number
    readonly preserveHidden?: boolean
  }): JsonUiRecord | null {
    const budget: ExpansionBudget = {
      nodesRemaining: MAX_EXPAND_NODES,
      subStepsRemaining: MAX_SUB_STEPS,
      exhaustedReported: false
    }
    return this.resolveInternal({ ...options, budget })
  }

  private resolveInternal(options: {
    readonly ref: string
    readonly overrides?: JsonUiRecord
    readonly env?: JsonUiRecord
    readonly depth?: number
    readonly preserveHidden?: boolean
    readonly budget: ExpansionBudget
  }): JsonUiRecord | null {
    const depth = options.depth ?? 0
    if (depth > 24) {
      this.problems.push(`继承层级超过上限：${options.ref}`)
      return options.overrides ? cloneValue(options.overrides) : {}
    }
    const [merged, namespace] = this.definition(options.ref, depth, new Set())
    const combined = options.overrides
      ? mergeOriginOnResolve(merged, options.overrides, options.ref)
      : merged
    const rootEnv =
      depth === 0
        ? Object.assign(Object.create(this.globals) as JsonUiRecord, options.env ?? {})
        : (options.env ?? this.globals)
    return this.materialize(combined, {
      scope: rootEnv,
      depth,
      namespace,
      preserveHidden: options.preserveHidden,
      budget: options.budget
    })
  }

  private resolveParentDef(
    base: string | null,
    depth: number,
    visiting: Set<string>
  ): readonly [JsonUiRecord, boolean] {
    if (!base) return [{}, false]
    const [parent, , broken] = this.definition(base, depth + 1, visiting)
    return [parent, broken]
  }

  private definition(
    ref: string,
    depth: number,
    visiting: Set<string>
  ): readonly [JsonUiRecord, string, boolean] {
    if (depth > 24) return [{}, '', true]
    if (visiting.has(ref)) {
      this.problems.push(`检测到循环继承：${ref}`)
      return [{}, '', true]
    }
    const cached = this.defCache.get(ref)
    if (cached) {
      this.defCache.delete(ref)
      this.defCache.set(ref, cached)
      return [cached[0], cached[1], false]
    }
    const entry = this.lookupDef(ref)
    if (!entry) {
      this.problems.push(`未找到引用的控件定义：${ref}`)
      return [{}, '', true]
    }
    visiting.add(ref)
    const [parent, broken] = this.resolveParentDef(entry.base, depth, visiting)
    visiting.delete(ref)
    const resolved: readonly [JsonUiRecord, string] = [
      buildResolvedDef(ref, entry, parent),
      entry.namespace
    ]
    if (!broken) this.cacheResolvedDef(ref, resolved)
    return [resolved[0], resolved[1], broken]
  }

  private cacheResolvedDef(ref: string, resolved: readonly [JsonUiRecord, string]): void {
    this.defCache.set(ref, resolved)
    while (this.defCache.size > MAX_DEF_CACHE) {
      const oldest = this.defCache.keys().next().value
      if (oldest === undefined) break
      this.defCache.delete(oldest)
    }
  }

  private checkBudgetExhausted(budget: ExpansionBudget): boolean {
    if (budget.nodesRemaining > 0) return false
    if (!budget.exhaustedReported) {
      budget.exhaustedReported = true
      this.problems.push('控件展开节点数超过上限，已截断剩余分支')
    }
    return true
  }

  private materialize(merged: JsonUiRecord, ctx: ExpandContext): JsonUiRecord | null {
    if (this.checkBudgetExhausted(ctx.budget)) return null
    ctx.budget.nodesRemaining -= 1
    if (ctx.depth > 64) return merged
    const scope = collectScope(ctx.scope, merged)
    const cleaned = this.substituteControlFields(merged, scope, ctx.budget)
    if (Array.isArray(cleaned['bindings'])) {
      cleaned['bindings'] = applyArrayModifications(
        cleaned['bindings'],
        cleaned['modifications'],
        'bindings'
      )
    }
    if (
      evalCondition(cleaned['ignored'], scope) ||
      (!ctx.preserveHidden && !evalCondition(cleaned['visible'] ?? true, scope))
    ) {
      return null
    }
    const baseControls = Array.isArray(merged['controls']) ? merged['controls'] : []
    const rawControls = applyArrayModifications(baseControls, merged['modifications'], 'controls')
    const children = this.flattenChildren(rawControls, { ...ctx, scope })
    if (children.length) cleaned['controls'] = children
    this.attachGridItem(cleaned, { ...ctx, scope })
    return cleaned
  }

  private substituteControlFields(
    merged: JsonUiRecord,
    scope: JsonUiRecord,
    budget: ExpansionBudget
  ): JsonUiRecord {
    const cleaned: JsonUiRecord = {}
    for (const [k, v] of Object.entries(merged)) {
      if (k !== 'controls' && k !== 'variables' && !isForbiddenKey(k)) {
        cleaned[k] = substituteValue(v, scope, { depth: 0, budget })
      }
    }
    return cleaned
  }

  private attachGridItem(cleaned: JsonUiRecord, ctx: ExpandContext): void {
    if (
      cleaned['type'] !== 'grid' ||
      typeof cleaned['grid_item_template'] !== 'string' ||
      ctx.depth >= 20
    ) {
      return
    }
    cleaned['_grid_item'] = this.resolveInternal({
      ref: cleaned['grid_item_template'],
      env: ctx.scope,
      depth: ctx.depth + 1,
      preserveHidden: ctx.preserveHidden,
      budget: ctx.budget
    })
  }

  private flattenChildren(rawControls: unknown[], ctx: ExpandContext): JsonUiRecord[] {
    const out: JsonUiRecord[] = []
    for (const entry of rawControls) {
      if (this.checkBudgetExhausted(ctx.budget)) break
      if (!isRecord(entry)) continue
      const row = this.expandRow(entry, ctx)
      if (Object.keys(row).length) out.push(row)
    }
    return out
  }

  private expandRow(entry: JsonUiRecord, ctx: ExpandContext): JsonUiRecord {
    const row: JsonUiRecord = {}
    for (const [key, child] of Object.entries(entry)) {
      if (this.checkBudgetExhausted(ctx.budget)) break
      if (!isRecord(child) || isForbiddenKey(key)) continue
      const [rawLocal, rawBase] = splitControlKey(key)
      const local = String(substituteValue(rawLocal, ctx.scope, { depth: 0, budget: ctx.budget }))
      if (isForbiddenKey(local)) continue
      const expanded = this.expandChild(rawBase, child, ctx)
      if (expanded) row[local] = expanded
    }
    return row
  }

  private expandChild(
    rawBase: string,
    child: JsonUiRecord,
    ctx: ExpandContext
  ): JsonUiRecord | null {
    if (!rawBase) {
      return this.materialize(cloneValue(child), { ...ctx, depth: ctx.depth + 1 })
    }
    const childScope = collectScope(ctx.scope, child)
    const rawResolved = rawBase.startsWith('$')
      ? substituteValue(rawBase, childScope, { depth: 0, budget: ctx.budget })
      : rawBase
    const resolved = typeof rawResolved === 'string' ? rawResolved.trim() : ''
    if (!resolved || resolved.startsWith('$')) {
      return child['type'] !== undefined || Array.isArray(child['controls'])
        ? this.materialize(cloneValue(child), { ...ctx, scope: childScope, depth: ctx.depth + 1 })
        : null
    }
    const base = qualifyBase(resolved, ctx.namespace) ?? resolved
    return this.resolveInternal({
      ref: base,
      overrides: child,
      env: childScope,
      depth: ctx.depth + 1,
      preserveHidden: ctx.preserveHidden,
      budget: ctx.budget
    })
  }
}
