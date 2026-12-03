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

## 安装

```bash
pnpm add @etrnex-studio/jsonui-engine
```

## 开发与验证

```bash
pnpm install
pnpm check        # 格式检查、类型检查、构建、单元测试
pnpm verify:pack  # 验证发布包（.tgz）内容与 ESM 入口导出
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
