/** 可选的本机默认基座资源包探测辅助：仅在调用方显式启用时读取环境变量与用户缓存目录。 */
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

const isDir = (dir: string): boolean => {
  try {
    return statSync(dir).isDirectory()
  } catch {
    return false
  }
}

export interface DefaultBasePackDiscoveryOptions {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly homeDir?: string
}

/**
 * 探测常见本机默认基座资源包路径（按优先级从低到高）：
 * `BEDROCK_SAMPLES/resource_pack`、`~/.cache/bedrock-samples/resource_pack`、`JSONUI_BASE_UI`。
 */
export function discoverDefaultBasePacks(
  options: DefaultBasePackDiscoveryOptions = {}
): readonly string[] {
  const env = options.env ?? process.env
  const home = options.homeDir ?? homedir()
  const out: string[] = []
  const candidates = [
    env['BEDROCK_SAMPLES'] ? join(env['BEDROCK_SAMPLES'], 'resource_pack') : '',
    join(home, '.cache', 'bedrock-samples', 'resource_pack')
  ]
  for (const c of candidates) {
    if (c && isDir(c)) out.push(resolve(c))
  }
  const explicit = env['JSONUI_BASE_UI']
  if (explicit && isDir(explicit)) {
    const packRoot = basename(explicit) === 'ui' ? dirname(explicit) : explicit
    if (isDir(packRoot)) out.push(resolve(packRoot))
  }
  return [...new Set(out)]
}
