/** 纯核心层出口（零 Node fs 与第三方依赖，可供纯文档子路径与各上层安全复用）。 */
export { isBaseScreenRefName, toControlKind } from './control-kind'
export {
  blockEnd,
  formatIndentedJson,
  isForbiddenKey,
  isRecord,
  lineIndent,
  parseJsonc,
  patchObjectProperty,
  removeObjectProperty,
  removeSpanWithComma,
  scanArrayElements,
  scanObjectProperties,
  skipTrivia,
  splitControlKey,
  type ObjectPropertySpan
} from './jsonc'
export type {
  AnchorName,
  ControlKind,
  DirtyDocOverlay,
  DocumentTreeResult,
  EditableNode,
  JsonUiRecord,
  NodeMutation,
  PreviewPreset,
  RenderSceneResult,
  SceneDiagnostic,
  SceneDrawOp,
  SceneLabelDraw,
  SceneNodeBox
} from './types'
