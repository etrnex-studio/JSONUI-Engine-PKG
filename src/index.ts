/** 离线 JSON UI 引擎公开出口：文档树编辑、场景快照渲染与常驻宿主。 */
export { applyNodeMutation, parseDocumentTree, parseJsonc } from './document'
export { createResourcePackStack, ResourcePackStack, type ResourcePackStackInput } from './pack'
export {
  ANCHOR_FACTORS,
  createJsonUiEngineHost,
  RENDER_SCALE,
  type JsonUiEngineHost
} from './renderer'
export type {
  AnchorName,
  ControlKind,
  DocumentTreeResult,
  EditableNode,
  JsonUiRecord,
  NodeMutation,
  RenderSceneOptions,
  RenderSceneResult,
  SceneDiagnostic,
  SceneDrawOp,
  SceneLabelDraw,
  SceneNodeBox
} from './types'
