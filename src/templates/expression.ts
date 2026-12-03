/** Bedrock JSON UI 静态表达式与条件求值：支持逻辑、比较、四则运算与字符串减法。 */
import { isRecord } from '../document/jsonc'
import type { JsonUiRecord } from '../types'

const MAX_EXPR_LENGTH = 2048
const MAX_EXPR_DEPTH = 64

const TOKEN_RE =
  /\(|\)|<=|>=|<>|!=|==|=|<|>|\+|-|\*|\/|'[^']*'|\d+(?:\.\d+)?|\$[\w.]+|#[\w.]+|[\w.]+/g

export function pyTruthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0
  if (isRecord(value)) return Object.keys(value).length > 0
  return Boolean(value)
}

function compareValues(op: string, left: unknown, right: unknown): boolean {
  if (op === '=' || op === '==' || op === '!=' || op === '<>') {
    const eq = JSON.stringify(left) === JSON.stringify(right)
    return op === '=' || op === '==' ? eq : !eq
  }
  const ln = Number(left)
  const rn = Number(right)
  if (!Number.isFinite(ln) || !Number.isFinite(rn)) return false
  if (op === '<') return ln < rn
  if (op === '<=') return ln <= rn
  if (op === '>') return ln > rn
  return ln >= rn
}

function applyAddSub(op: string, left: unknown, right: unknown): unknown {
  if (op === '-') {
    if (typeof left === 'string' && typeof right === 'string') return left.replace(right, '')
    const ln = Number(left)
    const rn = Number(right)
    return Number.isFinite(ln) && Number.isFinite(rn) ? ln - rn : left
  }
  if (typeof left === 'string' || typeof right === 'string') {
    return `${String(left)}${String(right)}`
  }
  const ln = Number(left)
  const rn = Number(right)
  return Number.isFinite(ln) && Number.isFinite(rn) ? ln + rn : left
}

function applyMulDiv(op: string, left: unknown, right: unknown): unknown {
  const ln = Number(left)
  const rn = Number(right)
  if (!Number.isFinite(ln) || !Number.isFinite(rn)) return left
  if (op === '*') return ln * rn
  return rn === 0 ? 0 : ln / rn
}

const COMPARE_OPS = new Set(['=', '==', '!=', '<>', '<', '<=', '>', '>='])

class ExpressionParser {
  private readonly tokens: string[]
  private at = 0
  private depth = 0
  private readonly scope: JsonUiRecord

  constructor(expr: string, scope: JsonUiRecord) {
    this.tokens = expr.match(TOKEN_RE) ?? []
    this.scope = scope
  }

  parse(): unknown {
    return this.orExpr()
  }

  private orExpr(): unknown {
    let left = this.andExpr()
    while (this.tokens[this.at] === 'or') {
      this.at += 1
      left = pyTruthy(this.andExpr()) || pyTruthy(left)
    }
    return left
  }

  private andExpr(): unknown {
    let left = this.notExpr()
    while (this.tokens[this.at] === 'and') {
      this.at += 1
      left = pyTruthy(this.notExpr()) && pyTruthy(left)
    }
    return left
  }

  private notExpr(): unknown {
    if (this.tokens[this.at] === 'not') {
      if (this.depth >= MAX_EXPR_DEPTH) return false
      this.at += 1
      this.depth += 1
      const inner = this.notExpr()
      this.depth -= 1
      return !pyTruthy(inner)
    }
    return this.compareExpr()
  }

  private compareExpr(): unknown {
    const left = this.addExpr()
    const op = this.tokens[this.at]
    if (op !== undefined && COMPARE_OPS.has(op)) {
      this.at += 1
      return compareValues(op, left, this.addExpr())
    }
    return left
  }

  private addExpr(): unknown {
    let left = this.mulExpr()
    while (true) {
      const op = this.tokens[this.at]
      if (op !== '+' && op !== '-') break
      this.at += 1
      left = applyAddSub(op, left, this.mulExpr())
    }
    return left
  }

  private mulExpr(): unknown {
    let left = this.unaryExpr()
    while (true) {
      const op = this.tokens[this.at]
      if (op !== '*' && op !== '/') break
      this.at += 1
      left = applyMulDiv(op, left, this.unaryExpr())
    }
    return left
  }

  private unaryExpr(): unknown {
    const tok = this.tokens[this.at]
    if (tok === '-' || tok === '+') {
      if (this.depth >= MAX_EXPR_DEPTH) return ''
      this.at += 1
      this.depth += 1
      const val = this.unaryExpr()
      this.depth -= 1
      const num = Number(val)
      if (!Number.isFinite(num)) return val
      return tok === '-' ? -num : num
    }
    return this.atom()
  }

  private atom(): unknown {
    const tok = this.tokens[this.at]
    if (tok === undefined) return ''
    this.at += 1
    if (tok === '(') {
      if (this.depth >= MAX_EXPR_DEPTH) return ''
      this.depth += 1
      const val = this.orExpr()
      this.depth -= 1
      if (this.tokens[this.at] === ')') this.at += 1
      return val
    }
    if (tok.startsWith('$') || tok.startsWith('#')) return this.scope[tok] ?? ''
    if (tok.startsWith("'")) return tok.slice(1, -1)
    if (tok === 'true') return true
    if (tok === 'false') return false
    if (/^\d+(?:\.\d+)?$/.test(tok)) return Number(tok)
    return tok
  }
}

export function evalExpression(value: unknown, scope: JsonUiRecord): unknown {
  if (typeof value !== 'string') return value
  if (value.length > MAX_EXPR_LENGTH) return ''
  return new ExpressionParser(value, scope).parse()
}

export function evalCondition(value: unknown, scope: JsonUiRecord): boolean {
  if (typeof value !== 'string') return pyTruthy(value)
  if (value.length > MAX_EXPR_LENGTH) return false
  return pyTruthy(evalExpression(value, scope))
}
