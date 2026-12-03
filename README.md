# @etrnex-studio/jsonui-engine

离线 Bedrock JSON UI 引擎：JSONC 解析与 Span 保留式结构改写、资源包叠层与纹理缓存、模板继承与静态表达式展开、控件布局求解、2x 光栅化渲染与常驻渲染宿主。只依赖 Node 内置模块与纯 JS `pngjs`，不依赖 Electron、平台客户端与界面。

## 目录结构

- `src/document/`：JSONC 解析与 Span 改写（`jsonc.ts`）、控件预设（`control-presets.ts`）、节点定位与树操作（`tree-ops.ts`、`document-tree.ts`、`node-move.ts`）。
- `src/pack/`：资源包叠层查找（`resource-pack-stack.ts`）、统一字库度量与 TTF 水平字宽表（`font-metrics.ts`、`ttf-metrics.ts`）、纹理与九宫格切片缓存（`texture-layout.ts`、`textures.ts`）、预览状态与 `.lang` 本地化（`preview-state.ts`）。
- `src/templates/`：静态条件/算术表达式求值（`expression.ts`）、模板来源合并与数组 `modifications`（`template-origin.ts`）、模板索引与展开（`templates.ts`、`ui-files.ts`）。
- `src/renderer/`：纯 RGBA 光栅缓冲（`raster.ts`、`raster-resize.ts`）、无头字库光栅化（`font-raster.ts`）、布局轴与颜色计算（`layout-math.ts`）、两趟绑定求值（`renderer-bindings.ts`）、尺寸度量（`renderer-measure.ts`）、渐变与绘制管线（`renderer-widgets.ts`、`renderer-labels.ts`、`renderer-paint.ts`、`renderer.ts`）、常驻宿主（`host.ts`）。

## 公开接口

| 领域     | 接口                                                                                                      |
| -------- | --------------------------------------------------------------------------------------------------------- |
| 文档树   | `parseJsonc`、`parseDocumentTree`、`applyNodeMutation`                                                    |
| 资源包   | `createResourcePackStack`、`ResourcePackStack`、`ResourcePackStackInput`                                  |
| 渲染宿主 | `createJsonUiEngineHost`、`JsonUiEngineHost`、`ANCHOR_FACTORS`、`RENDER_SCALE`                            |
| 类型     | `AnchorName`、`ControlKind`、`EditableNode`、`NodeMutation`、`RenderSceneOptions`、`RenderSceneResult` 等 |

## 开发与验证

```bash
pnpm install
pnpm typecheck
pnpm build
pnpm test
```

涉及文件系统的测试在系统临时目录中生成夹具，结束后自动删除。

## 许可证

MIT
