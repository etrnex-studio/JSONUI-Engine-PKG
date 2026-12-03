/**
 * 架构边界与零循环依赖静态守卫（pnpm check:deps）：
 * 1. 全量扫描 src/ 内的静态 import/export，确保整个模块图无任何环；
 * 2. 校验严格单向分层：core -> document/raster -> pack/templates -> layout -> paint -> host -> index；
 * 3. 校验 document 与纯 core 模块零 node:* 与第三方包依赖，保证 ./document 子路径可纯 JS 独立运行。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const SRC_ROOT = resolve(process.cwd(), 'src')

const ALLOWED_LAYERS = {
  core: new Set(['core']),
  document: new Set(['core', 'document']),
  raster: new Set(['core', 'raster']),
  pack: new Set(['core', 'raster', 'pack']),
  templates: new Set(['core', 'templates']),
  layout: new Set(['core', 'raster', 'pack', 'templates', 'layout']),
  paint: new Set(['core', 'raster', 'pack', 'templates', 'layout', 'paint']),
  host: new Set(['core', 'document', 'raster', 'pack', 'templates', 'layout', 'paint', 'host']),
  index: new Set([
    'core',
    'document',
    'raster',
    'pack',
    'templates',
    'layout',
    'paint',
    'host',
    'index'
  ])
}

const PURE_BROWSER_SAFE_FILES = new Set([
  'core/types.ts',
  'core/control-kind.ts',
  'core/jsonc.ts',
  'core/index.ts'
])

function collectTsFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) collectTsFiles(full, out)
    else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full)
    }
  }
  return out
}

function layerOf(relPosix) {
  if (relPosix === 'host.ts') return 'host'
  if (relPosix === 'index.ts') return 'index'
  return relPosix.split('/')[0]
}

const SPECIFIER_RE = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g

function extractSpecifiers(code) {
  const specs = []
  // 去掉单行/多行注释再扫 import/export，避免误判注释文本
  const stripped = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\r\n]*/g, '')
  for (const match of stripped.matchAll(SPECIFIER_RE)) {
    if (match[1]) specs.push(match[1])
  }
  return specs
}

function resolveLocal(fromFile, spec) {
  const base = resolve(dirname(fromFile), spec)
  for (const candidate of [`${base}.ts`, join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return null
}

const files = collectTsFiles(SRC_ROOT).sort()
const graph = new Map()
const violations = []

for (const file of files) {
  const rel = relative(SRC_ROOT, file).replaceAll('\\', '/')
  const fromLayer = layerOf(rel)
  const allowed = ALLOWED_LAYERS[fromLayer]
  if (!allowed) {
    violations.push(`未登记的顶层目录或文件：src/${rel}`)
    continue
  }
  const code = readFileSync(file, 'utf8')
  const deps = []
  const isPureDoc = fromLayer === 'document' || PURE_BROWSER_SAFE_FILES.has(rel)

  for (const spec of extractSpecifiers(code)) {
    if (!spec.startsWith('.')) {
      if (isPureDoc) {
        violations.push(`纯文档/纯核心模块 src/${rel} 禁止引入外部或 Node 模块：'${spec}'`)
      }
      continue
    }
    const target = resolveLocal(file, spec)
    if (!target) {
      violations.push(`无法解析相对导入：src/${rel} -> '${spec}'`)
      continue
    }
    const targetRel = relative(SRC_ROOT, target).replaceAll('\\', '/')
    const toLayer = layerOf(targetRel)
    if (isPureDoc && targetRel === 'core/safe-path.ts') {
      violations.push(`纯文档/纯核心模块 src/${rel} 禁止依赖 Node 文件系统模块 src/${targetRel}`)
    }
    if (!allowed.has(toLayer)) {
      violations.push(`越层依赖：src/${rel} (${fromLayer}) -> src/${targetRel} (${toLayer})`)
    }
    deps.push(targetRel)
  }
  graph.set(rel, deps)
}

// DFS 检测全图环路
const state = new Map()
const stack = []

function visit(node) {
  state.set(node, 1)
  stack.push(node)
  for (const next of graph.get(node) ?? []) {
    const s = state.get(next) ?? 0
    if (s === 1) {
      const idx = stack.indexOf(next)
      const cycle = [...stack.slice(idx), next].map((p) => `src/${p}`).join(' -> ')
      violations.push(`检测到循环依赖：${cycle}`)
    } else if (s === 0) {
      visit(next)
    }
  }
  stack.pop()
  state.set(node, 2)
}

for (const node of graph.keys()) {
  if ((state.get(node) ?? 0) === 0) visit(node)
}

if (violations.length > 0) {
  console.error('架构边界检查失败：')
  for (const v of violations) console.error(`  - ${v}`)
  process.exit(1)
}

console.log(
  `check:deps 通过（${files.length} 个源文件，零循环依赖，分层边界与 ./document 纯净性校验通过）`
)
