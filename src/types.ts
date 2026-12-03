/** JSON UI 引擎的核心数据类型：控件模型、场景快照、诊断与节点编辑命令。 */

export type AnchorName =
  | 'top_left'
  | 'top_middle'
  | 'top_right'
  | 'left_middle'
  | 'center'
  | 'right_middle'
  | 'bottom_left'
  | 'bottom_middle'
  | 'bottom_right'

export type ControlKind =
  | 'screen'
  | 'base_screen'
  | 'panel'
  | 'stack_panel'
  | 'input_panel'
  | 'button'
  | 'image'
  | 'label'
  | 'edit_box'
  | 'slider'
  | 'toggle'
  | 'paper_doll'
  | 'netease_paper_doll'
  | 'item_renderer'
  | 'gradient'
  | 'progress_bar'
  | 'scroll_view'
  | 'grid'
  | 'selection_wheel'
  | 'custom'
  | 'unknown'

export type JsonUiRecord = Record<string, unknown>

export interface EditableNode {
  readonly id: string
  readonly path: string
  readonly key: string
  readonly name: string
  readonly extendsRef: string
  readonly type: ControlKind
  readonly visible: boolean
  readonly props: JsonUiRecord
  readonly children: readonly EditableNode[]
}

export interface SceneNodeBox {
  readonly id: string
  readonly path: string
  readonly parentPath: string | null
  readonly name: string
  readonly type: ControlKind
  readonly rect: readonly [number, number, number, number]
  readonly clip: readonly [number, number, number, number] | null
  readonly layer: number
  readonly anchorFrom: AnchorName
  readonly anchorTo: AnchorName
  readonly offset: readonly [number, number]
  readonly visible: boolean
  readonly inheritedFrom: string
  readonly sourceRef?: string
  readonly sourceFile?: string
  readonly sourcePath?: string
  readonly sourceWritable?: boolean
  readonly templateFile?: string
  readonly templateWritable?: boolean
  readonly texture?: string
  readonly text?: string
}

export interface SceneLabelDraw {
  readonly nodePath: string
  readonly text: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly color: readonly [number, number, number, number]
  readonly align: 'left' | 'center' | 'right'
  readonly shadow: boolean
  readonly fontScale: number
  readonly fontType: string
  readonly resolvedFontType?: string
  readonly linePadding: number
  readonly clip: readonly [number, number, number, number] | null
  readonly layer: number
}

export type SceneDrawOp =
  | {
      readonly kind: 'image'
      readonly texture: string
      readonly src: readonly [number, number, number, number]
      readonly dst: readonly [number, number, number, number]
      readonly flipX?: boolean
      readonly flipY?: boolean
      readonly tint: readonly [number, number, number, number] | null
      readonly alpha: number
      readonly clip: readonly [number, number, number, number] | null
    }
  | {
      readonly kind: 'gradient'
      readonly dst: readonly [number, number, number, number]
      readonly color1: readonly [number, number, number, number]
      readonly color2: readonly [number, number, number, number]
      readonly horizontal: boolean
      readonly clip: readonly [number, number, number, number] | null
    }
  | {
      readonly kind: 'label'
      readonly labelIndex: number
    }

export interface SceneDiagnostic {
  readonly severity: 'error' | 'warning' | 'info'
  readonly code: string
  readonly nodePath: string
  readonly message: string
}

interface DirtyDocOverlay {
  readonly filePath: string
  readonly text: string
}

export interface RenderSceneOptions {
  readonly sourceText: string
  readonly filePath: string
  readonly packRoot?: string
  readonly projectPackRoots?: readonly string[]
  readonly baseUiDir?: string
  readonly devPackPath?: string | null
  readonly ref?: string
  readonly width?: number
  readonly height?: number
  readonly preset?: '' | 'desktop' | 'mobile' | 'mobile_safezone'
  readonly safezoneInsets?: readonly [number, number]
  readonly scenario?: string
  readonly dirtyDocs?: readonly DirtyDocOverlay[]
  readonly includeHeadlessLabels?: boolean
  readonly isolateNodePath?: string
  readonly skipRaster?: boolean
}

export interface RenderSceneResult {
  readonly rgba: Uint8Array
  readonly width: number
  readonly height: number
  readonly scale: number
  readonly namespace: string
  readonly ref: string
  readonly refs: readonly string[]
  readonly scenarios: readonly string[]
  readonly nodes: readonly SceneNodeBox[]
  readonly labels: readonly SceneLabelDraw[]
  readonly drawOps?: readonly SceneDrawOp[]
  readonly diagnostics: readonly SceneDiagnostic[]
  readonly resolvedTypes?: Readonly<Record<string, ControlKind>>
  readonly baseScreenPaths?: readonly string[]
  readonly renderMs: number
}

export type NodeMutation =
  | { readonly kind: 'add'; readonly parentPath: string; readonly controlType: ControlKind }
  | { readonly kind: 'delete'; readonly targetPath: string }
  | { readonly kind: 'duplicate'; readonly targetPath: string }
  | { readonly kind: 'rename'; readonly targetPath: string; readonly nextName: string }
  | { readonly kind: 'setProps'; readonly targetPath: string; readonly patch: JsonUiRecord }
  | { readonly kind: 'toggleVisible'; readonly targetPath: string }
  | { readonly kind: 'setBaseScreen'; readonly targetPath: string; readonly inherit: boolean }
  | {
      readonly kind: 'paste'
      readonly parentPath: string
      readonly key: string
      readonly control: JsonUiRecord
    }
  | {
      readonly kind: 'move'
      readonly targetPath: string
      readonly newParentPath: string
      readonly index?: number
    }

export interface DocumentTreeResult {
  readonly namespace: string
  readonly refs: readonly string[]
  readonly nodes: readonly EditableNode[]
}
