/** Bedrock 控件类型枚举归一与基础屏幕引用识别（纯逻辑，零 I/O 依赖）。 */
import type { ControlKind } from './types'

const VALID_KINDS = new Set<ControlKind>([
  'screen',
  'panel',
  'stack_panel',
  'input_panel',
  'button',
  'image',
  'label',
  'edit_box',
  'slider',
  'toggle',
  'scroll_view',
  'grid',
  'selection_wheel',
  'custom'
])

export function toControlKind(raw: unknown): ControlKind {
  return typeof raw === 'string' && VALID_KINDS.has(raw as ControlKind)
    ? (raw as ControlKind)
    : 'panel'
}

const KNOWN_BASE_SCREEN_REFS = new Set([
  'common.base_screen',
  'common.inventory_screen_common',
  'common.inventory_screen',
  'common.fullscreen_modal_screen'
])

export function isBaseScreenRefName(ref: string): boolean {
  const lower = ref.trim().toLowerCase()
  return (
    lower === 'base_screen' || lower.endsWith('.base_screen') || KNOWN_BASE_SCREEN_REFS.has(lower)
  )
}
