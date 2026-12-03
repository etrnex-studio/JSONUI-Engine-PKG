# @etrnex-studio/jsonui-engine

离线 Bedrock JSON UI 引擎：JSONC 解析与 Span 保留式结构改写、资源包叠层与纹理缓存、模板继承与静态表达式展开、控件布局求解、2x 光栅化渲染与常驻渲染宿主。只依赖 Node 内置模块与纯 JS `pngjs`，不依赖 Electron、平台客户端与界面。

## 目录结构

源码按严格单向无环分层组织（由 `pnpm check:deps` 守卫）：

- `src/core/`：核心类型（`types.ts`）、JSONC 解析与 Span 工具（`jsonc.ts`）、控件枚举归一（`control-kind.ts`）、安全路径校验（`safe-path.ts`）。
- `src/document/`：纯文档树与 Span 保留式结构改写（`control-presets.ts`、`tree-ops.ts`、`node-move.ts`、`document-tree.ts`）；**零 `node:fs` 与零第三方依赖**，同时作为 `@etrnex-studio/jsonui-engine/document` 子路径导出。
- `src/raster/`：纯 RGBA 光栅缓冲与缩放算法（`raster.ts`、`resize.ts`）。
- `src/pack/`：资源包叠层（`resource-pack-stack.ts`）、显式环境探测辅助（`discovery.ts`）、纹理与九宫格（`texture-layout.ts`、`textures.ts`）、字库度量（`font-metrics.ts`、`ttf-metrics.ts`）、实例级预览状态缓存与 `.lang` 本地化（`preview-state.ts`）。
- `src/templates/`：静态表达式求值（`expression.ts`）、继承链与 `modifications`（`template-origin.ts`）、模板索引与延迟加载（`ui-files.ts`、`templates.ts`）。
- `src/layout/`：布局轴表达式与颜色（`layout-math.ts`）、两趟绑定（`bindings.ts`）、布局上下文（`context.ts`）、尺寸度量（`measure.ts`）、布局求解器（`solver.ts`）。
- `src/paint/`：无头字库光栅化（`font-raster.ts`）、原生控件与渐变（`widgets.ts`）、文本标签采集（`labels.ts`）、绘制管线与场景合成（`paint.ts`、`scene.ts`）。
- `src/host.ts`：常驻离线渲染宿主（可配置缓存容量、实例级隔离与 `dispose()`）。

## 公开接口

- 主入口 `@etrnex-studio/jsonui-engine`：完整引擎（文档编辑 + 资源包叠层 + 离线布局/光栅渲染宿主）。
- 子路径 `@etrnex-studio/jsonui-engine/document`：纯 JS 文档子集（零 `node:*` 与 `pngjs` 依赖，可直接用于浏览器/前端）。

| 领域     | 接口                                                                                                                         |
| -------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 文档树   | `parseJsonc`、`parseDocumentTree`、`applyNodeMutation`、`toControlKind`、`isBaseScreenRefName`                               |
| 资源包   | `createResourcePackStack`、`ResourcePackStack`、`discoverDefaultBasePacks`、`PreviewStateStore`                              |
| 渲染宿主 | `createJsonUiEngineHost`、`JsonUiEngineHost`、`JsonUiEngineHostOptions`、`ANCHOR_FACTORS`、`RENDER_SCALE`                    |
| 类型     | `AnchorName`、`ControlKind`、`DirtyDocOverlay`、`EditableNode`、`NodeMutation`、`RenderSceneOptions`、`RenderSceneResult` 等 |

## 安装

```bash
pnpm add @etrnex-studio/jsonui-engine
```

## 开发与验证

```bash
pnpm install
pnpm check        # 格式检查、分层/零循环依赖检查、类型检查、构建、单元测试
pnpm verify:pack  # 验证发布包（.tgz）内容、./document 零依赖与 ESM 入口导出
```

涉及文件系统的测试在系统临时目录中生成夹具，结束后自动删除。

## 发布到 npmjs

### 首次发布（本地手动）

```bash
npm login --registry=https://registry.npmjs.org
# 预发布版本建议显式指定 tag（例如 beta）；正式版省略 --tag 默认发到 latest
npm publish --registry=https://registry.npmjs.org --access public --tag beta
```

发布前会自动触发 `prepublishOnly`（运行 `pnpm check`）确保 `dist/` 为最新且全部测试通过。

### 后续自动发布（GitHub Actions）

首次发布后，可在 [npmjs 包设置](https://www.npmjs.com/package/@etrnex-studio/jsonui-engine/access) 中配置 **Trusted Publisher（GitHub Actions）**：

- **Repository owner**: `etrnex-studio`
- **Repository name**: `JSONUI-Engine-PKG`
- **Workflow filename**: `release.yml`

配置完成后无需维护 `NPM_TOKEN`（也可改用仓库机密 `NPM_TOKEN`）。在 GitHub Actions 中手动触发 **Release** 工作流，填入目标版本号即可自动完成版本写入、跨平台 CI 校验、带 provenance 证明的 npm 发布与 GitHub Release 创建（可先勾选 `dry_run` 演练）。

## 许可证

MIT
