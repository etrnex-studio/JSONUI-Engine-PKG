import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.cwd()
const tempDir = mkdtempSync(join(tmpdir(), 'jsonui-engine-pack-'))

try {
  // 使用 pnpm pack 生成与发布一致的压缩包（仅包含 package.json 中 files 声明的内容）
  const packArgs = ['pack', '--pack-destination', tempDir]
  const execPath = process.env.npm_execpath
  if (execPath && /\.(?:m?js|cjs)$/i.test(execPath)) {
    execFileSync(process.execPath, [execPath, ...packArgs], { cwd: root, stdio: 'pipe' })
  } else if (execPath && /\.exe$/i.test(execPath)) {
    execFileSync(execPath, packArgs, { cwd: root, stdio: 'pipe' })
  } else if (process.platform === 'win32') {
    execFileSync('cmd.exe', ['/d', '/s', '/c', 'pnpm.cmd', ...packArgs], {
      cwd: root,
      stdio: 'pipe'
    })
  } else {
    execFileSync('pnpm', packArgs, { cwd: root, stdio: 'pipe' })
  }

  const tarballs = readdirSync(tempDir).filter((name) => name.endsWith('.tgz'))
  assert.equal(tarballs.length, 1, `期望产出 1 个 .tgz，实际找到 ${tarballs.length} 个`)
  const tarball = join(tempDir, tarballs[0])

  execFileSync('tar', ['-xzf', tarball, '-C', tempDir], { stdio: 'pipe' })
  const pkgDir = join(tempDir, 'package')

  for (const required of [
    'package.json',
    'README.md',
    'LICENSE',
    'dist/index.js',
    'dist/index.d.ts',
    'dist/document.js',
    'dist/document.d.ts'
  ]) {
    assert.ok(existsSync(join(pkgDir, required)), `发布包缺少必要文件：${required}`)
  }
  assert.ok(!existsSync(join(pkgDir, 'src')), '发布包不应包含源码目录 src/')
  assert.ok(!existsSync(join(pkgDir, 'tests')), '发布包不应包含测试目录 tests/')
  assert.ok(!existsSync(join(pkgDir, 'scripts')), '发布包不应包含脚本目录 scripts/')

  // 校验 ./document 子路径及其共享 chunk 构建产物零 node:* 与零 pngjs 依赖（浏览器可直接引入）
  const distFiles = readdirSync(join(pkgDir, 'dist')).filter(
    (name) => name === 'document.js' || /^document-.*\.js$/.test(name)
  )
  for (const name of distFiles) {
    const docCode = readFileSync(join(pkgDir, 'dist', name), 'utf8')
    assert.ok(!docCode.includes('node:'), `dist/${name} 不应包含 node:* 依赖`)
    assert.ok(!docCode.includes('pngjs'), `dist/${name} 不应包含 pngjs 依赖`)
  }

  const docMod = await import(pathToFileURL(join(pkgDir, 'dist', 'document.js')).href)
  for (const symbol of [
    'parseJsonc',
    'parseDocumentTree',
    'applyNodeMutation',
    'toControlKind',
    'isBaseScreenRefName'
  ]) {
    assert.ok(symbol in docMod && docMod[symbol] !== undefined, `./document 缺少符号：${symbol}`)
  }
  assert.equal(docMod.parseJsonc('{ /* c */ "namespace": "doc_smoke", }')?.namespace, 'doc_smoke')

  // 挂入运行时依赖 pngjs，验证完整主入口可正常加载并导出全部核心接口
  const pngjsSrc = resolve(root, 'node_modules', 'pngjs')
  const pngjsDest = join(pkgDir, 'node_modules', 'pngjs')
  cpSync(pngjsSrc, pngjsDest, { recursive: true, dereference: true })

  const mod = await import(pathToFileURL(join(pkgDir, 'dist', 'index.js')).href)
  for (const symbol of [
    'parseJsonc',
    'parseDocumentTree',
    'applyNodeMutation',
    'createResourcePackStack',
    'discoverDefaultBasePacks',
    'PreviewStateStore',
    'ResourcePackStack',
    'createJsonUiEngineHost',
    'ANCHOR_FACTORS',
    'RENDER_SCALE'
  ]) {
    assert.ok(symbol in mod && mod[symbol] !== undefined, `发布包主入口缺少符号：${symbol}`)
  }

  const parsed = mod.parseJsonc('{ /* comment */ "namespace": "smoke", }')
  assert.equal(parsed?.namespace, 'smoke')

  console.log(
    `verify:pack 通过（${tarballs[0]}，含主入口与零依赖 ./document 子路径，全部核心导出正常）`
  )
} finally {
  rmSync(tempDir, { recursive: true, force: true })
}
