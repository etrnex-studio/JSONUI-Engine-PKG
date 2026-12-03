/** 离线 JSON UI 引擎公开出口：文档树编辑、资源包叠层、布局求解与常驻渲染宿主。 */
export {
  isBaseScreenRefName,
  parseJsonc,
  toControlKind,
  type AnchorName,
  type ControlKind,
  type DirtyDocOverlay,
  type DocumentTreeResult,
  type EditableNode,
  type JsonUiRecord,
  type NodeMutation,
  type PreviewPreset,
  type RenderSceneResult,
  type SceneDiagnostic,
  type SceneDrawOp,
  type SceneLabelDraw,
  type SceneNodeBox
} from './core'
export { applyNodeMutation, parseDocumentTree } from './document'
export {
  createJsonUiEngineHost,
  type JsonUiEngineHost,
  type JsonUiEngineHostOptions,
  type RenderSceneOptions
} from './host'
export { ANCHOR_FACTORS } from './layout'
export {
  createResourcePackStack,
  discoverDefaultBasePacks,
  PreviewStateStore,
  ResourcePackStack,
  type DefaultBasePackDiscoveryOptions,
  type ResourcePackStackInput
} from './pack'
export { RENDER_SCALE } from './paint'
