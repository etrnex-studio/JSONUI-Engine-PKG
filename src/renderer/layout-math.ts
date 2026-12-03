/** Bedrock 布局轴表达式、锚点映射与颜色校验（含模型高频错误诊断）。 */
import type { AnchorName, ControlKind, SceneDiagnostic } from '../types'
import type { RgbaColor } from './raster'

export const ANCHOR_FACTORS: Readonly<Record<AnchorName, readonly [number, number]>> = {
  top_left: [0, 0],
  top_middle: [0.5, 0],
  top_right: [1, 0],
  left_middle: [0, 0.5],
  center: [0.5, 0.5],
  right_middle: [1, 0.5],
  bottom_left: [0, 1],
  bottom_middle: [0.5, 1],
  bottom_right: [1, 1]
}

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

export function resolveAnchor(
  raw: unknown,
  nodePath: string,
  diagnostics: SceneDiagnostic[]
): AnchorName {
  if (raw === undefined || raw === null) return 'center'
  if (typeof raw === 'string' && Object.hasOwn(ANCHOR_FACTORS, raw)) return raw as AnchorName
  diagnostics.push({
    severity: 'error',
    code: 'invalid_anchor_enum',
    nodePath,
    message: `无效锚点枚举 '${String(raw)}'，已回退为 center`
  })
  return 'center'
}

const WHITE_RGBA: RgbaColor = [255, 255, 255, 255]

export function resolveColor(
  raw: unknown,
  nodePath: string,
  diagnostics: SceneDiagnostic[]
): RgbaColor {
  if (raw === undefined || raw === null) return WHITE_RGBA
  if (
    !Array.isArray(raw) ||
    raw.length < 3 ||
    raw.slice(0, 3).some((v) => !Number.isFinite(Number(v)))
  ) {
    diagnostics.push({
      severity: 'warning',
      code: 'invalid_color_value',
      nodePath,
      message: `color '${String(raw)}' 不是合法的三元数值数组`
    })
    return WHITE_RGBA
  }
  const nums = raw.slice(0, 3).map(Number)
  if (nums.some((n) => n > 1 || n < 0)) {
    diagnostics.push({
      severity: 'error',
      code: 'color_out_of_unit_range',
      nodePath,
      message: `color [${nums.join(', ')}] 超出 0..1 区间；Bedrock 使用 0.0~1.0 浮点 RGB`
    })
  }
  const channels = nums.map((n) => Math.max(0, Math.min(255, Math.trunc(n * 255))))
  return [channels[0] ?? 255, channels[1] ?? 255, channels[2] ?? 255, 255]
}

const AXIS_TERM = /([+-]?)\s*((?:\d+(?:\.\d*)?|\.\d+))\s*(%cm|%sm|%c|%x|%y|%|px)?/g

export interface AxisInput {
  readonly value: unknown
  readonly parent: number
  readonly content: number
  readonly contentMax: number
  readonly selfW: number
  readonly selfH: number
  readonly siblingMax: number
  readonly defaultValue: number
}

export function evalAxis(input: AxisInput): number {
  const { value } = input
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'string') return 0
  if (value === 'default') return input.defaultValue
  if (value === 'fill') return input.parent
  if (value.startsWith('$')) return Math.trunc(input.parent)
  let total = 0
  for (const match of value.matchAll(AXIS_TERM)) {
    const sign = match[1] === '-' ? -1 : 1
    const amount = Number(match[2]) * sign
    total += unitPixels(amount, match[3] ?? 'px', input)
  }
  return total
}

function unitPixels(amount: number, unit: string, i: AxisInput): number {
  if (unit === '%') return (i.parent * amount) / 100
  if (unit === '%c') return (i.content * amount) / 100
  if (unit === '%cm') return (i.contentMax * amount) / 100
  if (unit === '%sm') return (i.siblingMax * amount) / 100
  if (unit === '%x') return (i.selfW * amount) / 100
  if (unit === '%y') return (i.selfH * amount) / 100
  return amount
}

export function stripFormattingCodes(text: string): string {
  return text.replace(/§./gu, '')
}
