/** 文件系统安全路径校验：解析符号链接后确认候选路径严格位于根目录内。 */
import { realpathSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'

const normalizeFsPath = (p: string): string => (process.platform === 'win32' ? p.toLowerCase() : p)

/** 校验目标文件的真实路径（解析符号链接后）严格位于根目录之内。 */
export function isRealPathInside(root: string, candidate: string): boolean {
  try {
    const realRoot = normalizeFsPath(realpathSync(root))
    const realCandidate = normalizeFsPath(realpathSync(candidate))
    const rel = relative(realRoot, realCandidate)
    return rel !== '' && !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
  } catch {
    return false
  }
}
