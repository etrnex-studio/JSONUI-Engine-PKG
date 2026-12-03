/** JSON UI 文档树节点移动操作：支持同级重排、跨容器移入与防环校验。 */
import type { JsonUiRecord } from '../core'
import {
  isRecord,
  parseJsonc,
  patchObjectProperty,
  removeSpanWithComma,
  splitControlKey
} from '../core/jsonc'
import {
  baseScreenContentTarget,
  findChildIndexInParent,
  inferControlKind,
  insertControlEntryAt,
  isBaseScreenExtends,
  locateByPath,
  rootObjStartOf,
  uniqueChildName,
  uniqueTopLevelName
} from './tree-ops'

function moveNodeToRoot(opts: {
  readonly removed: string
  readonly baseName: string
  readonly ext: string
  readonly rawObj: JsonUiRecord
}) {
  const { removed, baseName, ext, rawObj } = opts
  const rawDoc = parseJsonc(removed)
  if (!isRecord(rawDoc)) throw new Error('JSON UI 文档根节点必须是对象')
  const nextName = uniqueTopLevelName(rawDoc, baseName || 'control', baseName || 'control')
  const nextKey = ext ? `${nextName}@${ext}` : nextName
  return {
    text: patchObjectProperty({
      text: removed,
      objStart: rootObjStartOf(removed),
      key: nextKey,
      value: rawObj
    }),
    selectedPath: `/${nextName}`
  }
}

function moveNodeToParent(opts: {
  readonly removed: string
  readonly newParentPath: string
  readonly baseName: string
  readonly ext: string
  readonly rawObj: JsonUiRecord
  readonly insertIndex?: number
}) {
  let resolvedParentPath = opts.newParentPath
  let parent = locateByPath(opts.removed, resolvedParentPath)
  if (!parent) throw new Error(`未找到目标容器节点：${resolvedParentPath}`)
  const redirected = baseScreenContentTarget(opts.removed, parent)
  if (redirected && `/${redirected}` !== resolvedParentPath) {
    resolvedParentPath = `/${redirected}`
    parent = locateByPath(opts.removed, resolvedParentPath)
    if (!parent) throw new Error(`未找到目标容器节点：${resolvedParentPath}`)
  }
  const nextName = uniqueChildName(
    opts.removed.slice(parent.objStart, parent.objEnd),
    opts.baseName || 'control'
  )
  const nextKey = opts.ext ? `${nextName}@${opts.ext}` : nextName
  return {
    text: insertControlEntryAt({
      text: opts.removed,
      parent,
      entry: { [nextKey]: opts.rawObj },
      index: opts.insertIndex
    }),
    selectedPath: `${resolvedParentPath}/${nextName}`
  }
}

function adjustSameParentIndex(opts: {
  readonly text: string
  readonly targetPath: string
  readonly newParentPath: string
  readonly baseName: string
  readonly index?: number
}): number | undefined {
  const oldParent = opts.targetPath.split('/').slice(0, -1).join('/') || '/'
  if (oldParent !== opts.newParentPath || opts.index === undefined || opts.newParentPath === '/') {
    return opts.index
  }
  const oldIdx = findChildIndexInParent(opts.text, oldParent, opts.baseName)
  return oldIdx >= 0 && oldIdx < opts.index ? opts.index - 1 : opts.index
}

export function applyMove(
  text: string,
  mutation: { readonly targetPath: string; readonly newParentPath: string; readonly index?: number }
): { readonly text: string; readonly selectedPath: string } {
  const newParentPath = mutation.newParentPath.trim() || '/'
  if (
    newParentPath === mutation.targetPath ||
    newParentPath.startsWith(`${mutation.targetPath}/`)
  ) {
    throw new Error('不能将节点移动到自身或其子节点内')
  }
  const loc = locateByPath(text, mutation.targetPath)
  if (!loc) throw new Error(`未找到节点：${mutation.targetPath}`)
  const rawObj = parseJsonc(text.slice(loc.objStart, loc.objEnd))
  if (!isRecord(rawObj)) throw new Error('目标节点格式无效')
  const [baseName, ext] = splitControlKey(loc.key)
  if (
    (inferControlKind(rawObj, ext) === 'screen' || isBaseScreenExtends(ext)) &&
    newParentPath !== '/'
  ) {
    throw new Error('画布节点只能位于文档顶层')
  }
  const insertIndex = adjustSameParentIndex({
    text,
    targetPath: mutation.targetPath,
    newParentPath,
    baseName,
    index: mutation.index
  })
  const removed =
    loc.arrayEntryStart !== null && loc.arrayEntryEnd !== null
      ? removeSpanWithComma(text, loc.arrayEntryStart, loc.arrayEntryEnd)
      : removeSpanWithComma(text, loc.keyStart, loc.objEnd)
  if (newParentPath === '/') return moveNodeToRoot({ removed, baseName, ext, rawObj })
  return moveNodeToParent({ removed, newParentPath, baseName, ext, rawObj, insertIndex })
}
