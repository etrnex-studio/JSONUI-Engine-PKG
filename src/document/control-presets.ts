/** 原生控件库默认模板定义：优先继承原版 common/common_* 模板并使用 MODPC 原版贴图路径。 */
import type { ControlKind, JsonUiRecord } from '../types'

const BASE_ANCHOR = {
  offset: [8, 8],
  anchor_from: 'top_left',
  anchor_to: 'top_left'
} as const

const VANILLA_TEMPLATE_BASE: Partial<Record<ControlKind, string>> = {
  base_screen: 'common.base_screen',
  button: 'common_buttons.light_text_button',
  edit_box: 'common.text_edit_box',
  slider: 'common.slider',
  toggle: 'common_toggles.switch_toggle_collection',
  scroll_view: 'common.scrolling_panel',
  selection_wheel: 'common_selection_wheels.base_selection_wheel'
}

export const CONTROL_PRESETS: Readonly<Record<ControlKind, JsonUiRecord>> = {
  screen: { type: 'screen' },
  base_screen: { type: 'screen', $screen_content: '' },
  panel: { type: 'panel', size: [80, 40], ...BASE_ANCHOR },
  stack_panel: { type: 'stack_panel', orientation: 'vertical', size: [96, 40], ...BASE_ANCHOR },
  input_panel: {
    type: 'input_panel',
    size: [80, 40],
    modal: true,
    prevent_touch_input: true,
    ...BASE_ANCHOR
  },
  button: {
    size: [80, 24],
    $button_text: '按钮',
    ...BASE_ANCHOR
  },
  image: {
    type: 'image',
    texture: 'textures/ui/White',
    fill: true,
    size: [24, 24],
    ...BASE_ANCHOR
  },
  label: {
    type: 'label',
    text: '新文本',
    font_type: 'default',
    font_size: 'normal',
    localize: false,
    color: [1, 1, 1],
    size: ['default', 'default'],
    ...BASE_ANCHOR
  },
  edit_box: {
    size: [140, 24],
    max_length: 64,
    $place_holder_text: '请输入文本',
    ...BASE_ANCHOR
  },
  slider: {
    size: [120, 16],
    $slider_direction: 'horizontal',
    $background_default_control: 'common.slider_background',
    $progress_default_control: 'common.slider_progress',
    $slider_box_layout: 'common.slider_button_layout',
    $slider_box_size: [10, 16],
    ...BASE_ANCHOR
  },
  toggle: {
    size: [38, 20],
    $default_texture: 'textures/ui/toggle_off',
    $hover_texture: 'textures/ui/toggle_on',
    $pressed_texture: 'textures/ui/toggle_off_hover',
    $pressed_no_hover_texture: 'textures/ui/toggle_on_hover',
    ...BASE_ANCHOR
  },
  paper_doll: {
    type: 'custom',
    renderer: 'paper_doll_renderer',
    size: [48, 64],
    modelsize: 1,
    ...BASE_ANCHOR
  },
  netease_paper_doll: {
    type: 'custom',
    renderer: 'netease_paper_doll_renderer',
    size: [48, 64],
    screen_scale: 1,
    ...BASE_ANCHOR
  },
  item_renderer: {
    type: 'custom',
    renderer: 'inventory_item_renderer',
    size: [18, 18],
    property_bag: { itemName: 'minecraft:diamond', auxValue: 0, isEnchanted: false },
    ...BASE_ANCHOR
  },
  gradient: {
    type: 'custom',
    renderer: 'gradient_renderer',
    gradient_direction: 'vertical',
    size: [80, 40],
    color1: [0, 0, 0, 0.7],
    color2: [0, 0, 0, 0],
    ...BASE_ANCHOR
  },
  progress_bar: {
    type: 'panel',
    size: [100, 10],
    ...BASE_ANCHOR,
    controls: [
      {
        empty_progress_bar: {
          type: 'image',
          texture: 'textures/ui/empty_progress_bar',
          fill: true,
          size: ['100%', '100%'],
          layer: 1
        }
      },
      {
        filled_progress_bar: {
          type: 'image',
          texture: 'textures/ui/filled_progress_bar',
          fill: true,
          size: ['100%', '100%'],
          clip_direction: 'left',
          clip_ratio: 0.5,
          layer: 2
        }
      }
    ]
  },
  scroll_view: {
    size: [120, 80],
    $scrolling_content: '',
    ...BASE_ANCHOR
  },
  grid: { type: 'grid', grid_dimensions: [3, 3], size: [60, 60], ...BASE_ANCHOR },
  selection_wheel: {
    size: [96, 96],
    slice_count: 6,
    inner_radius: 0,
    outer_radius: 1,
    initial_button_slice: -1,
    $content: 'common_selection_wheels.base_content',
    ...BASE_ANCHOR
  },
  custom: { type: 'custom', size: [32, 32], ...BASE_ANCHOR },
  unknown: { type: 'panel', size: [64, 32], ...BASE_ANCHOR }
}

export function presetEntryKey(name: string, kind: ControlKind): string {
  const base = VANILLA_TEMPLATE_BASE[kind]
  return base ? `${name}@${base}` : name
}
