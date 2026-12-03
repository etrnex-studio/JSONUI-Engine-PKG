/** UI 目录文件安全扫描与作用域变量采集：校验路径 containment、深度与单文件上限。 */
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isForbiddenKey, isRecord, parseJsonc } from '../document/jsonc'
import { isRealPathInside } from '../pack/resource-pack-stack'
import type { JsonUiRecord } from '../types'
import { evalCondition } from './expression'
import { toVarList } from './template-origin'

const MAX_DIR_DEPTH = 16
const MAX_UI_FILES = 2000
const MAX_UI_FILE_BYTES = 4 * 1024 * 1024

export const isUiFile = (file: string): boolean => {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

const isDir = (dir: string): boolean => {
  try {
    return statSync(dir).isDirectory()
  } catch {
    return false
  }
}

function isSafePathInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) return false
  return isRealPathInside(root, candidate)
}

const PEEK_BUF = Buffer.alloc(4096)
const NAMESPACE_RE = /"namespace"\s*:\s*"([^"\\]+)"/

export function readUiJsonFile(file: string): unknown | null {
  const st = statSync(file)
  if (!st.isFile() || st.size > MAX_UI_FILE_BYTES) return null
  return parseJsonc(readFileSync(file, 'utf8'))
}

/** 仅读取文件头 4 KB 探测 namespace，供基座目录按需懒加载索引；未命中时回退完整解析。 */
export function peekUiNamespace(file: string): string | null {
  try {
    const st = statSync(file)
    if (!st.isFile() || st.size === 0 || st.size > MAX_UI_FILE_BYTES) return null
    const fd = openSync(file, 'r')
    try {
      const read = readSync(fd, PEEK_BUF, 0, Math.min(PEEK_BUF.length, st.size), 0)
      const head = PEEK_BUF.toString('utf8', 0, read)
      const match = NAMESPACE_RE.exec(head)
      if (match?.[1]) return match[1]
    } finally {
      closeSync(fd)
    }
    const parsed = parseJsonc(readFileSync(file, 'utf8'))
    return isRecord(parsed) && typeof parsed['namespace'] === 'string' && parsed['namespace']
      ? parsed['namespace']
      : null
  } catch {
    return null
  }
}

function collectJsonFiles(
  rootUiDir: string,
  dir: string,
  state: { readonly out: string[]; readonly depth: number }
): void {
  if (state.depth > MAX_DIR_DEPTH || state.out.length >= MAX_UI_FILES || !isDir(dir)) return
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (state.out.length >= MAX_UI_FILES) break
    const full = join(dir, entry.name)
    if (!isSafePathInside(rootUiDir, full)) continue
    if (entry.isDirectory()) {
      collectJsonFiles(rootUiDir, full, { out: state.out, depth: state.depth + 1 })
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      state.out.push(full)
    }
  }
}

function readUiDefsEntries(uiDir: string): string[] {
  const defsFile = join(uiDir, '_ui_defs.json')
  if (!isUiFile(defsFile) || !isRealPathInside(uiDir, defsFile)) return []
  try {
    const parsed = readUiJsonFile(defsFile)
    const list = isRecord(parsed) && Array.isArray(parsed['ui_defs']) ? parsed['ui_defs'] : []
    return list.filter((item): item is string => typeof item === 'string')
  } catch {
    return []
  }
}

export function orderedUiFiles(uiDir: string): string[] {
  const ordered: string[] = []
  const seen = new Set<string>()
  for (const item of readUiDefsEntries(uiDir)) {
    if (ordered.length >= MAX_UI_FILES) break
    const target = resolve(item.startsWith('ui/') ? dirname(uiDir) : uiDir, item)
    if (isSafePathInside(uiDir, target) && isUiFile(target) && !seen.has(target)) {
      seen.add(target)
      ordered.push(target)
    }
  }
  const ignored = new Set(['_ui_defs.json', '_global_variables.json'])
  const scanned: string[] = []
  collectJsonFiles(uiDir, uiDir, { out: scanned, depth: 0 })
  for (const file of scanned.sort()) {
    if (ordered.length >= MAX_UI_FILES) break
    if (!seen.has(file) && !ignored.has(basename(file))) {
      seen.add(file)
      ordered.push(file)
    }
  }
  return ordered
}

function hasVarEntries(source: JsonUiRecord): boolean {
  if (source['variables'] !== undefined) return true
  for (const k of Object.keys(source)) {
    if (k.startsWith('$')) return true
  }
  return false
}

function applyVariableEntries(
  source: JsonUiRecord,
  scope: JsonUiRecord,
  onlyDefaults: boolean
): void {
  for (const [k, v] of Object.entries(source)) {
    if (!k.startsWith('$') || isForbiddenKey(k)) continue
    const isDefault = k.endsWith('|default')
    if (onlyDefaults && isDefault) {
      const bare = k.slice(0, -8)
      if (!isForbiddenKey(bare) && !(bare in scope)) scope[bare] = v
    } else if (!onlyDefaults && !isDefault) {
      scope[k] = v
    }
  }
}

export function collectScope(parentScope: JsonUiRecord, merged: JsonUiRecord): JsonUiRecord {
  if (!hasVarEntries(merged)) return parentScope
  const scope = Object.create(parentScope) as JsonUiRecord
  applyVariableEntries(merged, scope, true)
  applyVariableEntries(merged, scope, false)
  for (const item of toVarList(merged['variables'])) {
    if (!isRecord(item) || !evalCondition(item['requires'] ?? true, scope)) continue
    applyVariableEntries(item, scope, true)
    applyVariableEntries(item, scope, false)
  }
  return scope
}

export function safeCopyInto(target: JsonUiRecord, source: JsonUiRecord): void {
  for (const [k, v] of Object.entries(source)) {
    if (!isForbiddenKey(k)) target[k] = v
  }
}

export interface ExpansionBudget {
  nodesRemaining: number
  subStepsRemaining: number
  exhaustedReported: boolean
}

export function substituteValue(
  node: unknown,
  scope: JsonUiRecord,
  state: { readonly depth: number; readonly budget: ExpansionBudget }
): unknown {
  if (state.depth > 20 || state.budget.subStepsRemaining <= 0) return node
  state.budget.subStepsRemaining -= 1
  if (typeof node === 'string' && node.startsWith('$') && node in scope) {
    return substituteValue(scope[node], scope, {
      depth: state.depth + 1,
      budget: state.budget
    })
  }
  if (Array.isArray(node)) {
    return node.map((item) =>
      substituteValue(item, scope, { depth: state.depth + 1, budget: state.budget })
    )
  }
  if (!isRecord(node)) return node
  const out: JsonUiRecord = {}
  for (const [k, v] of Object.entries(node)) {
    if (!isForbiddenKey(k)) {
      out[k] = substituteValue(v, scope, { depth: state.depth + 1, budget: state.budget })
    }
  }
  return out
}
