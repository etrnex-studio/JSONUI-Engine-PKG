/** 原生 JSON UI 文档树提取与 Span 保留式结构变更（增、删、复制、重命名、属性修改、显隐与基类画布切换）。 */
import type {
  ControlKind,
  DocumentTreeResult,
  EditableNode,
  JsonUiRecord,
  NodeMutation
} from '../core'
import { CONTROL_PRESETS, presetEntryKey } from './control-presets'
import {
  isForbiddenKey,
  isRecord,
  parseJsonc,
  patchObjectProperty,
  removeObjectProperty,
  removeSpanWithComma,
  splitControlKey
} from '../core/jsonc'
import { applyMove } from './node-move'
import {
  appendControlEntry,
  baseScreenContentTarget,
  collectOwnChildEntries,
  documentHasTopLevelScreen,
  inferControlKind,
  locateByPath,
  maybeWireRootPanel,
  nextBaseScreenKey,
  nudgeControlOffset,
  rootObjStartOf,
  sanitizeControlObject,
  uniqueChildName,
  uniqueTopLevelName
} from './tree-ops'

/** 将原生 JSON UI 文本解析为可编辑的嵌套节点树。 */
export function parseDocumentTree(sourceText: string): DocumentTreeResult {
  const raw = parseJsonc(sourceText)
  if (!isRecord(raw)) throw new Error('JSON UI 文档根节点必须是对象')
  const namespace = typeof raw['namespace'] === 'string' ? raw['namespace'] : ''
  const refs: string[] = []
  const nodes: EditableNode[] = []
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'namespace' || !isRecord(value) || Object.hasOwn(value, 'anim_type')) continue
    const [name] = splitControlKey(key)
    if (namespace) refs.push(`${namespace}.${name}`)
    nodes.push(buildEditableNode(key, value, `/${name}`))
  }
  return { namespace, refs, nodes }
}

function buildEditableNode(key: string, control: JsonUiRecord, path: string): EditableNode {
  const [name, extendsRef] = splitControlKey(key)
  const props: JsonUiRecord = {}
  for (const [k, v] of Object.entries(control)) {
    if (k !== 'controls' && !isForbiddenKey(k)) props[k] = v
  }
  const children: EditableNode[] = []
  for (const entry of collectOwnChildEntries(control)) {
    for (const [cKey, cVal] of Object.entries(entry)) {
      if (!isRecord(cVal)) continue
      const [cName] = splitControlKey(cKey)
      children.push(buildEditableNode(cKey, cVal, `${path}/${cName}`))
    }
  }
  return {
    id: path,
    path,
    key,
    name,
    extendsRef,
    type: inferControlKind(control, extendsRef),
    visible: control['visible'] !== false,
    props,
    children
  }
}

/** 按 Span 局部改写原生 JSON UI 文本，返回更新后的文本与新的选中路径。 */
export function applyNodeMutation(
  sourceText: string,
  mutation: NodeMutation
): { readonly text: string; readonly selectedPath: string } {
  if (mutation.kind === 'add') {
    return applyAdd({
      text: sourceText,
      parentPath: mutation.parentPath,
      kind: mutation.controlType
    })
  }
  if (mutation.kind === 'delete') return applyDelete(sourceText, mutation.targetPath)
  if (mutation.kind === 'duplicate') return applyDuplicate(sourceText, mutation.targetPath)
  if (mutation.kind === 'paste') {
    return applyPaste({
      text: sourceText,
      parentPath: mutation.parentPath,
      key: mutation.key,
      control: mutation.control
    })
  }
  if (mutation.kind === 'rename')
    return applyRename(sourceText, mutation.targetPath, mutation.nextName)
  if (mutation.kind === 'toggleVisible') return applyToggleVisible(sourceText, mutation.targetPath)
  if (mutation.kind === 'setBaseScreen')
    return applySetBaseScreen(sourceText, mutation.targetPath, mutation.inherit)
  if (mutation.kind === 'move') return applyMove(sourceText, mutation)
  return applySetProps(sourceText, mutation.targetPath, mutation.patch)
}

function applyAddTopLevelScreen(text: string, kind: 'screen' | 'base_screen') {
  const raw = parseJsonc(text)
  if (!isRecord(raw)) throw new Error('JSON UI 文档根节点必须是对象')
  if (documentHasTopLevelScreen(raw)) {
    throw new Error('当前文件顶层已存在画布，每个界面文件最多只能有一个顶层画布')
  }
  const name = uniqueTopLevelName(raw, 'main', 'screen')
  const key = kind === 'base_screen' ? `${name}@common.base_screen` : name
  const updated = patchObjectProperty({
    text,
    objStart: rootObjStartOf(text),
    key,
    value: { type: 'screen' }
  })
  return { text: updated, selectedPath: `/${name}` }
}

function applyAddAtRoot(text: string, kind: ControlKind) {
  const raw = parseJsonc(text)
  if (!isRecord(raw)) throw new Error('JSON UI 文档根节点必须是对象')
  const name = uniqueTopLevelName(raw, kind, kind)
  const preset = CONTROL_PRESETS[kind] ?? CONTROL_PRESETS.panel
  const updated = patchObjectProperty({
    text,
    objStart: rootObjStartOf(text),
    key: presetEntryKey(name, kind),
    value: preset
  })
  return { text: updated, selectedPath: `/${name}` }
}

function applyAdd(opts: {
  readonly text: string
  readonly parentPath: string
  readonly kind: ControlKind
  readonly visited?: Set<string>
}): { readonly text: string; readonly selectedPath: string } {
  const { text, parentPath, kind } = opts
  if (kind === 'screen' || kind === 'base_screen') return applyAddTopLevelScreen(text, kind)
  if (parentPath === '/' || !parentPath.trim()) return applyAddAtRoot(text, kind)
  const parent = locateByPath(text, parentPath)
  if (!parent) throw new Error(`未找到容器节点：${parentPath}`)
  const visited = opts.visited ?? new Set<string>()
  visited.add(parentPath)
  const targetLocal = baseScreenContentTarget(text, parent)
  const nextPath = targetLocal ? `/${targetLocal}` : null
  if (nextPath && !visited.has(nextPath)) {
    return applyAdd({ text, parentPath: nextPath, kind, visited })
  }
  const name = uniqueChildName(text.slice(parent.objStart, parent.objEnd), kind)
  const preset = CONTROL_PRESETS[kind] ?? CONTROL_PRESETS.panel
  const next = appendControlEntry(text, parent, { [presetEntryKey(name, kind)]: preset })
  return { text: next, selectedPath: `${parentPath}/${name}` }
}

function applyDelete(text: string, targetPath: string) {
  const loc = locateByPath(text, targetPath)
  if (!loc) throw new Error(`未找到节点：${targetPath}`)
  if (loc.arrayEntryStart !== null && loc.arrayEntryEnd !== null) {
    const parentPath = targetPath.split('/').slice(0, -1).join('/') || '/'
    return {
      text: removeSpanWithComma(text, loc.arrayEntryStart, loc.arrayEntryEnd),
      selectedPath: parentPath
    }
  }
  const updated = removeSpanWithComma(text, loc.keyStart, loc.objEnd)
  const remaining = parseDocumentTree(updated).nodes[0]?.path ?? ''
  return { text: updated, selectedPath: remaining }
}

function applyPasteAtRoot(text: string, rawKey: string, rawControl: JsonUiRecord) {
  const raw = parseJsonc(text)
  if (!isRecord(raw)) throw new Error('JSON UI 文档根节点必须是对象')
  const [baseName, ext] = splitControlKey(rawKey)
  const isScreen = inferControlKind(rawControl, ext) === 'screen'
  if (isScreen && documentHasTopLevelScreen(raw)) {
    throw new Error('当前文件顶层已存在画布，每个界面文件最多只能有一个顶层画布')
  }
  const nextName = uniqueTopLevelName(raw, baseName || 'control', baseName || 'control')
  const key = ext ? `${nextName}@${ext}` : nextName
  const updated = patchObjectProperty({
    text,
    objStart: rootObjStartOf(text),
    key,
    value: sanitizeControlObject(rawControl)
  })
  return { text: updated, selectedPath: `/${nextName}` }
}

function applyPaste(opts: {
  readonly text: string
  readonly parentPath: string
  readonly key: string
  readonly control: JsonUiRecord
  readonly visited?: Set<string>
}): { readonly text: string; readonly selectedPath: string } {
  const { text, parentPath, key: rawKey, control: rawControl } = opts
  const [baseName, ext] = splitControlKey(rawKey)
  if (inferControlKind(rawControl, ext) === 'screen' || parentPath === '/' || !parentPath.trim()) {
    return applyPasteAtRoot(text, rawKey, rawControl)
  }
  const parent = locateByPath(text, parentPath)
  if (!parent) throw new Error(`未找到容器节点：${parentPath}`)
  const visited = opts.visited ?? new Set<string>()
  visited.add(parentPath)
  const targetLocal = baseScreenContentTarget(text, parent)
  const nextPath = targetLocal ? `/${targetLocal}` : null
  if (nextPath && !visited.has(nextPath)) {
    return applyPaste({ ...opts, parentPath: nextPath, visited })
  }
  const nextName = uniqueChildName(
    text.slice(parent.objStart, parent.objEnd),
    baseName || 'control'
  )
  const key = ext ? `${nextName}@${ext}` : nextName
  return {
    text: appendControlEntry(text, parent, { [key]: nudgeControlOffset(rawControl) }),
    selectedPath: `${parentPath}/${nextName}`
  }
}

function applyDuplicate(text: string, targetPath: string) {
  const loc = locateByPath(text, targetPath)
  if (!loc) throw new Error(`未找到节点：${targetPath}`)
  const rawObj = parseJsonc(text.slice(loc.objStart, loc.objEnd))
  if (!isRecord(rawObj)) throw new Error('目标节点格式无效')
  const [baseName, ext] = splitControlKey(loc.key)
  const parentPath = targetPath.split('/').slice(0, -1).join('/') || '/'
  const nextKey = ext ? `${baseName}_copy@${ext}` : `${baseName}_copy`
  return applyPaste({ text, parentPath, key: nextKey, control: rawObj })
}

function applyRename(text: string, targetPath: string, nextName: string) {
  const clean = nextName.trim().replace(/[^\w-]/g, '_')
  if (!clean) throw new Error('控件名称不能为空')
  if (clean === 'namespace' || isForbiddenKey(clean)) {
    throw new Error(`不能使用保留名称：${clean}`)
  }
  const loc = locateByPath(text, targetPath)
  if (!loc) throw new Error(`未找到节点：${targetPath}`)
  const segs = targetPath.split('/').filter(Boolean)
  segs[segs.length - 1] = clean
  const nextPath = `/${segs.join('/')}`
  const existing = locateByPath(text, nextPath)
  if (existing && existing.keyStart !== loc.keyStart) {
    throw new Error(`同级已存在同名控件：${clean}`)
  }
  const [, ext] = splitControlKey(loc.key)
  const nextKey = ext ? `${clean}@${ext}` : clean
  const updated = text.slice(0, loc.keyStart) + JSON.stringify(nextKey) + text.slice(loc.keyEnd)
  return { text: updated, selectedPath: nextPath }
}

function applyToggleVisible(text: string, targetPath: string) {
  const loc = locateByPath(text, targetPath)
  if (!loc) throw new Error(`未找到节点：${targetPath}`)
  const parsed = parseJsonc(text.slice(loc.objStart, loc.objEnd))
  const current = isRecord(parsed) ? parsed['visible'] !== false : true
  const updated = patchObjectProperty({
    text,
    objStart: loc.objStart,
    key: 'visible',
    value: !current
  })
  return { text: updated, selectedPath: targetPath }
}

function applySetBaseScreen(text: string, targetPath: string, inherit: boolean) {
  const loc = locateByPath(text, targetPath)
  if (!loc) throw new Error(`未找到节点：${targetPath}`)
  const nextKey = nextBaseScreenKey(loc.key, inherit)
  let updated =
    nextKey !== loc.key
      ? text.slice(0, loc.keyStart) + JSON.stringify(nextKey) + text.slice(loc.keyEnd)
      : text
  const fresh = locateByPath(updated, targetPath)
  if (!fresh) throw new Error(`未找到节点：${targetPath}`)
  const parsed = parseJsonc(updated.slice(fresh.objStart, fresh.objEnd))
  if (!isRecord(parsed)) return { text: updated, selectedPath: targetPath }
  if (parsed['type'] !== 'screen') {
    updated = patchObjectProperty({
      text: updated,
      objStart: fresh.objStart,
      key: 'type',
      value: 'screen'
    })
  }
  if (inherit && !parsed['$screen_content'] && !Array.isArray(parsed['controls'])) {
    const again = locateByPath(updated, targetPath)
    if (again) updated = maybeWireRootPanel(updated, again.objStart)
  }
  return { text: updated, selectedPath: targetPath }
}

function applySetProps(text: string, targetPath: string, patch: JsonUiRecord) {
  let updated = text
  for (const [k, v] of Object.entries(patch)) {
    if (isForbiddenKey(k)) continue
    const loc = locateByPath(updated, targetPath)
    if (!loc) throw new Error(`未找到节点：${targetPath}`)
    if (v === null || v === undefined) {
      updated = removeObjectProperty({ text: updated, objStart: loc.objStart, key: k })
    } else {
      updated = patchObjectProperty({ text: updated, objStart: loc.objStart, key: k, value: v })
    }
  }
  return { text: updated, selectedPath: targetPath }
}
