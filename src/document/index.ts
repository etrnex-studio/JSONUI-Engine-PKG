/** 纯文档子路径出口（零 Node fs 与第三方依赖，可在浏览器与 Node 环境通用）。 */
export {
  isBaseScreenRefName,
  parseJsonc,
  toControlKind,
  type AnchorName,
  type ControlKind,
  type DocumentTreeResult,
  type EditableNode,
  type JsonUiRecord,
  type NodeMutation
} from '../core'
export { applyNodeMutation, parseDocumentTree } from './document-tree'
