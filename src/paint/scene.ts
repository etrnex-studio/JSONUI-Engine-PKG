/** 场景渲染合成：将布局求解结果交付绘制管线并组装 RenderSceneResult。 */
import type { RenderSceneResult, SceneDiagnostic } from '../core'
import { solveSceneLayout, toSceneNode } from '../layout'
import type { FontMetricsStore, PreviewStateData, TextureStore } from '../pack'
import { Raster } from '../raster'
import type { UiIndex } from '../templates'
import { paintLayoutOps, RENDER_SCALE } from './paint'

function appendMissingTextureDiagnostics(
  textures: TextureStore,
  rootName: string,
  diagnostics: SceneDiagnostic[]
): void {
  for (const name of [...textures.missing].sort()) {
    diagnostics.push({
      severity: 'warning',
      code: 'missing_texture',
      nodePath: `/${rootName}`,
      message: `未找到纹理：${name}`
    })
  }
}

export interface RenderResolvedOptions {
  readonly index: UiIndex
  readonly textures: TextureStore
  readonly fonts: FontMetricsStore
  readonly state: PreviewStateData
  readonly lang: Record<string, string>
  readonly namespace: string
  readonly ref: string
  readonly refs: readonly string[]
  readonly width: number
  readonly height: number
  readonly includeHeadlessLabels?: boolean
  readonly isolateNodePath?: string
  readonly skipRaster?: boolean
}

export function renderResolvedScene(options: RenderResolvedOptions): RenderSceneResult {
  const started = performance.now()
  const { ctx, paintOps, rootName, diagnostics } = solveSceneLayout(options)
  const canvas = options.skipRaster
    ? null
    : new Raster(options.width * RENDER_SCALE, options.height * RENDER_SCALE)
  const { labels, drawOps } = paintLayoutOps(
    canvas,
    { ...ctx, ops: [...paintOps] },
    Boolean(options.includeHeadlessLabels)
  )
  appendMissingTextureDiagnostics(options.textures, rootName, diagnostics)
  const rgba = canvas
    ? new Uint8Array(canvas.data.buffer, canvas.data.byteOffset, canvas.data.byteLength)
    : new Uint8Array(0)
  return {
    rgba,
    width: options.width,
    height: options.height,
    scale: RENDER_SCALE,
    namespace: options.namespace,
    ref: options.ref,
    refs: options.refs,
    scenarios: options.state.scenarios,
    nodes: paintOps.map(toSceneNode),
    labels,
    drawOps,
    diagnostics,
    renderMs: Math.max(1, Math.round(performance.now() - started))
  }
}
