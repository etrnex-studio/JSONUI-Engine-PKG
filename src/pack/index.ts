/** 资源包叠层、纹理/字库度量与预览状态出口（依赖 core 与 raster）。 */
export { discoverDefaultBasePacks, type DefaultBasePackDiscoveryOptions } from './discovery'
export {
  FontMetricsStore,
  GLYPH_GAP_RATIO,
  pageKeyForCodePoint,
  SPACE_ADVANCE_RATIO
} from './font-metrics'
export {
  loadLangTable,
  loadPreviewState,
  PreviewStateStore,
  type LoadPreviewStateOptions,
  type PreviewStateData
} from './preview-state'
export {
  createResourcePackStack,
  ResourcePackStack,
  type ResourcePackStackInput
} from './resource-pack-stack'
export { MAX_TILES } from './texture-layout'
export { TextureStore } from './textures'
