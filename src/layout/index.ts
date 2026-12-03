/** 布局求解层出口（依赖 core、raster、pack、templates，不依赖 paint 与 host）。 */
export {
  evalControlBindings,
  isControlHidden,
  resolveSiblingBindings,
  type BindingScopeStore
} from './bindings'
export {
  resolveControlText,
  resolveLabelFontScale,
  toSceneNode,
  type LayoutContext,
  type LayoutOp
} from './context'
export {
  ANCHOR_FACTORS,
  evalAxis,
  resolveAnchor,
  resolveColor,
  stripFormattingCodes,
  type AxisInput
} from './layout-math'
export { axisPx, directChildren, measureControl, resolveGridDims, sizePairOf } from './measure'
export { solveSceneLayout, type SolvedLayout, type SolveLayoutOptions } from './solver'
