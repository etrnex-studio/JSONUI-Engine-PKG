/** 离线预览预设、preview_state.json 场景合并与 .lang 本地化查表。 */
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  isForbiddenKey,
  isRecord,
  parseJsonc,
  type JsonUiRecord,
  type PreviewPreset
} from '../core'

export interface PreviewStateData {
  readonly variables: JsonUiRecord
  readonly bindings: JsonUiRecord
  readonly controls: Record<string, JsonUiRecord>
  readonly scenarios: readonly string[]
}

interface MutablePreviewTarget {
  readonly variables: JsonUiRecord
  readonly bindings: JsonUiRecord
  readonly controls: Record<string, JsonUiRecord>
}

const MAX_PREVIEW_STATE_BYTES = 2 * 1024 * 1024
const MAX_LANG_FILE_BYTES = 8 * 1024 * 1024
const MAX_FIXTURE_CACHE = 16

interface FixtureCacheEntry {
  readonly mtimeMs: number
  readonly size: number
  readonly root: JsonUiRecord | null
}

export interface LoadPreviewStateOptions {
  readonly packRoot?: string
  readonly ref: string
  readonly preset?: PreviewPreset
  readonly safezoneInsets?: readonly [number, number]
  readonly scenario?: string
}

/** 实例级 preview_state.json 缓存仓库，避免多宿主实例共享进程级可变状态。 */
export class PreviewStateStore {
  private readonly fixtureCache = new Map<string, FixtureCacheEntry>()
  private readonly maxEntries: number

  constructor(maxEntries = MAX_FIXTURE_CACHE) {
    this.maxEntries = Math.max(1, Math.trunc(maxEntries))
  }

  clear(): void {
    this.fixtureCache.clear()
  }

  readFixtureRoot(file: string): JsonUiRecord | null {
    try {
      const st = statSync(file)
      if (!st.isFile() || st.size > MAX_PREVIEW_STATE_BYTES) return null
      const cached = this.fixtureCache.get(file)
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        return cached.root
      }
      const raw = parseJsonc(readFileSync(file, 'utf8'))
      const root = isRecord(raw) ? raw : null
      this.fixtureCache.delete(file)
      this.fixtureCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, root })
      while (this.fixtureCache.size > this.maxEntries) {
        const oldest = this.fixtureCache.keys().next().value
        if (oldest === undefined) break
        this.fixtureCache.delete(oldest)
      }
      return root
    } catch {
      return null
    }
  }

  load(options: LoadPreviewStateOptions): PreviewStateData {
    return buildPreviewState(options, (file) => this.readFixtureRoot(file))
  }
}

const DESKTOP_VARIABLES: JsonUiRecord = {
  $touch: false,
  $desktop_screen: true,
  $left_horizontal_safezone_size: [0, '100%'],
  $right_horizontal_safezone_size: [0, '100%'],
  $top_vertical_safezone_size: ['100%', 0],
  $bottom_vertical_safezone_size: ['100%', 0]
}

const DESKTOP_FALSE_BINDINGS = [
  'using_touch',
  'safezone_outer_left',
  'safezone_inner_left',
  'safezone_inner_right',
  'safezone_outer_right',
  'safezone_outer_top',
  'safezone_inner_top',
  'safezone_inner_bottom',
  'safezone_outer_bottom',
  'show_bundle_tooltip_hover',
  'show_bundle_tooltip_pocket',
  'show_persistent_bundle_hover_text',
  'bundle_selected_item_visible',
  'show_bundle_item_slot',
  'is_selected_bundle_item_slot',
  'classic_stack_splitting_overlay_visible',
  'pocket_stack_splitting_overlay_visible',
  'stack_splitting_bar_visible',
  'progressive_select_down_visible',
  'progressive_select_up_visible',
  'progressive_select_left_side_visible',
  'progressive_select_right_side_visible',
  'item_lock',
  'item_lock_in_inventory',
  'item_lock_in_slot',
  'inventory_selected_item_lock_in_inventory',
  'inventory_selected_item_lock_in_slot',
  'gamepad_cursor_visible',
  'gamepad_helper_visible',
  'selected_item_details_visible',
  'hover_text_visible'
] as const

const DESKTOP_BINDINGS: JsonUiRecord = {
  ...Object.fromEntries(DESKTOP_FALSE_BINDINGS.map((name) => [`#${name}`, false])),
  '#close_button_visible': true,
  '#is_container_screen': true
}

const MOBILE_VARIABLES: JsonUiRecord = {
  ...DESKTOP_VARIABLES,
  $touch: true,
  $desktop_screen: false
}

const MOBILE_SAFEZONE_VARIABLES: JsonUiRecord = {
  ...MOBILE_VARIABLES,
  $left_horizontal_safezone_size: [28, '100%'],
  $right_horizontal_safezone_size: [28, '100%'],
  $top_vertical_safezone_size: ['100%', 0],
  $bottom_vertical_safezone_size: ['100%', 12]
}

const MOBILE_BINDINGS: JsonUiRecord = {
  ...DESKTOP_BINDINGS,
  '#using_touch': true
}

const MOBILE_SAFEZONE_BINDINGS: JsonUiRecord = {
  ...MOBILE_BINDINGS,
  '#safezone_outer_left': true,
  '#safezone_outer_right': true,
  '#safezone_outer_bottom': true
}

function safeCopyRecord(source: JsonUiRecord): JsonUiRecord {
  const out = Object.create(null) as JsonUiRecord
  for (const [k, v] of Object.entries(source)) {
    if (!isForbiddenKey(k)) out[k] = v
  }
  return out
}

function safeMergeInto(target: JsonUiRecord, source: JsonUiRecord): void {
  for (const [k, v] of Object.entries(source)) {
    if (!isForbiddenKey(k)) target[k] = v
  }
}

function presetDefaults(
  preset?: '' | 'desktop' | 'mobile' | 'mobile_safezone',
  safezoneInsets?: readonly [number, number]
): {
  readonly variables: JsonUiRecord
  readonly bindings: JsonUiRecord
} {
  if (preset === 'mobile_safezone') {
    const insetX = safezoneInsets?.[0] ?? 28
    const insetBottom = safezoneInsets?.[1] ?? 12
    const variables = safeCopyRecord(MOBILE_SAFEZONE_VARIABLES)
    variables['$left_horizontal_safezone_size'] = [insetX, '100%']
    variables['$right_horizontal_safezone_size'] = [insetX, '100%']
    variables['$bottom_vertical_safezone_size'] = ['100%', insetBottom]
    return { variables, bindings: safeCopyRecord(MOBILE_SAFEZONE_BINDINGS) }
  }
  if (preset === 'mobile') {
    return {
      variables: safeCopyRecord(MOBILE_VARIABLES),
      bindings: safeCopyRecord(MOBILE_BINDINGS)
    }
  }
  if (preset === 'desktop') {
    return {
      variables: safeCopyRecord(DESKTOP_VARIABLES),
      bindings: safeCopyRecord(DESKTOP_BINDINGS)
    }
  }
  return {
    variables: Object.create(null) as JsonUiRecord,
    bindings: Object.create(null) as JsonUiRecord
  }
}

function readFixtureRootUncached(file: string): JsonUiRecord | null {
  try {
    const st = statSync(file)
    if (!st.isFile() || st.size > MAX_PREVIEW_STATE_BYTES) return null
    const raw = parseJsonc(readFileSync(file, 'utf8'))
    return isRecord(raw) ? raw : null
  } catch {
    return null
  }
}

function readFixture(
  packRoot: string | undefined,
  ref: string,
  readRoot: (file: string) => JsonUiRecord | null
): JsonUiRecord | null {
  if (!packRoot || isForbiddenKey(ref)) return null
  const root = readRoot(join(packRoot, 'preview_state.json'))
  return root && Object.hasOwn(root, ref) && isRecord(root[ref])
    ? (root[ref] as JsonUiRecord)
    : null
}

function mergeLayer(layer: JsonUiRecord, target: MutablePreviewTarget): void {
  if (isRecord(layer['variables'])) safeMergeInto(target.variables, layer['variables'])
  if (isRecord(layer['bindings'])) safeMergeInto(target.bindings, layer['bindings'])
  if (!isRecord(layer['controls'])) return
  for (const [k, v] of Object.entries(layer['controls'])) {
    if (isForbiddenKey(k) || !isRecord(v)) continue
    const prev = target.controls[k] ?? (Object.create(null) as JsonUiRecord)
    safeMergeInto(prev, v)
    target.controls[k] = prev
  }
}

function buildPreviewState(
  options: LoadPreviewStateOptions,
  readRoot: (file: string) => JsonUiRecord | null
): PreviewStateData {
  const defaults = presetDefaults(options.preset, options.safezoneInsets)
  const target: MutablePreviewTarget = {
    variables: defaults.variables,
    bindings: defaults.bindings,
    controls: Object.create(null) as Record<string, JsonUiRecord>
  }
  const fixture = readFixture(options.packRoot, options.ref, readRoot)
  if (!fixture) return { ...target, scenarios: [] }
  mergeLayer(fixture, target)
  const scenariosObj = isRecord(fixture['scenarios']) ? (fixture['scenarios'] as JsonUiRecord) : {}
  const scenarios = Object.keys(scenariosObj)
    .filter((k) => !isForbiddenKey(k))
    .sort()
  const defName = typeof fixture['default_scenario'] === 'string' ? fixture['default_scenario'] : ''
  const chosen = options.scenario || defName
  if (chosen && !isForbiddenKey(chosen) && Object.hasOwn(scenariosObj, chosen)) {
    const chosenLayer = scenariosObj[chosen]
    if (isRecord(chosenLayer)) mergeLayer(chosenLayer, target)
  }
  return { ...target, scenarios }
}

export function loadPreviewState(options: LoadPreviewStateOptions): PreviewStateData {
  return buildPreviewState(options, readFixtureRootUncached)
}

function parseLangFile(file: string, table: Record<string, string>): void {
  try {
    const st = statSync(file)
    if (!st.isFile() || st.size > MAX_LANG_FILE_BYTES) return
    for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
      const noDouble = raw.split('##')[0] ?? ''
      const line = noDouble.replace(/\t#.*$/, '').trimEnd()
      if (!line.trim() || line.trimStart().startsWith('#')) continue
      const eq = line.indexOf('=')
      if (eq <= 0) continue
      const key = line.slice(0, eq).trim()
      if (key && !isForbiddenKey(key)) table[key] = line.slice(eq + 1)
    }
  } catch {
    /* 跳过不可读的本地化文件 */
  }
}

export function loadLangTable(roots: readonly string[]): Record<string, string> {
  const table = Object.create(null) as Record<string, string>
  const ordered = [...roots].reverse()
  for (const locale of ['en_US', 'zh_CN']) {
    for (const root of ordered) {
      parseLangFile(join(root, 'texts', `${locale}.lang`), table)
    }
  }
  return table
}
