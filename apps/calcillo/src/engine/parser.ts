// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Precedence-climbing parser (Excel precedence: `:` > prefix `-` > `%` > `^` > `* /` > `+ -` >
// `&` > comparisons; all binary operators left-associative). Recursive descent with a depth
// and operator limit; never evaluates anything.

import { N_ } from '../n'
import { type AstNode, BIN_PREC, type BinOp } from './ast'
import { type A1Resolver, FormulaError, lex, type Tok } from './lexer'

/**
 * Excel allows 64 nested functions. A nested call uses two levels here (the call and its
 * argument), three with an operator in front of it.
 */
export const MAX_DEPTH = 200
/**
 * A hard cap on loop-built operators. `1+1+…` nests one level per operator without
 * recursing here, but every tree walk (print, shift, evaluate) recurses over it; make those
 * iterative if real formulas need more
 */
export const MAX_OPS = 1000

export type ParseResult = { ast: AstNode } | { error: string }

/**
 * Parse a formula. An optional leading `=` is ignored. Token mode (stored text) unless an A1
 * resolver is given (user input / import).
 */
export function parse(src: string, resolver?: A1Resolver): ParseResult {
	try {
		const toks = lex(src.startsWith('=') ? src.slice(1) : src, resolver)
		const p = new Parser(toks)
		const ast = p.expr(0)
		if (p.pos < toks.length) throw new FormulaError(N_('Unexpected token'))
		return { ast }
	} catch (e) {
		if (e instanceof FormulaError) return { error: e.message }
		throw e
	}
}

class Parser {
	pos = 0
	private depth = 0
	private ops = 0

	constructor(private readonly toks: Tok[]) {}

	private enter() {
		if (++this.depth > MAX_DEPTH) throw new FormulaError(N_('Formula is nested too deeply'))
	}

	private countOp() {
		if (++this.ops > MAX_OPS) throw new FormulaError(N_('Formula is too long'))
	}

	private isOp(v: string): boolean {
		const t = this.toks[this.pos]
		return t?.t === 'op' && t.v === v
	}

	expr(minPrec: number): AstNode {
		this.enter()
		let left = this.unary()
		for (;;) {
			const t = this.toks[this.pos]
			if (t?.t !== 'op' || t.v === ':' || !Object.hasOwn(BIN_PREC, t.v)) break
			const op = t.v as BinOp
			const prec = BIN_PREC[op]
			if (prec < minPrec) break
			this.pos++
			this.countOp()
			left = { kind: 'bin', op, left, right: this.expr(prec + 1) }
		}
		this.depth--
		return left
	}

	private unary(): AstNode {
		const t = this.toks[this.pos]
		if (t?.t === 'op' && (t.v === '+' || t.v === '-')) {
			this.pos++
			this.enter()
			const arg = this.unary()
			this.depth--
			return { kind: 'unary', op: t.v, arg }
		}
		let node = this.primary()
		while (this.isOp(':')) {
			this.pos++
			this.countOp()
			node = { kind: 'bin', op: ':', left: node, right: this.primary() }
		}
		while (this.isOp('%')) {
			this.pos++
			this.countOp()
			node = { kind: 'unary', op: '%', arg: node }
		}
		return node
	}

	private primary(): AstNode {
		const t = this.toks[this.pos++]
		if (!t) throw new FormulaError(N_('Unexpected end of formula'))
		switch (t.t) {
			case 'node':
				return t.node
			case 'func': {
				this.enter()
				const args: AstNode[] = []
				if (this.toks[this.pos]?.t === ')') this.pos++
				else
					for (;;) {
						const next = this.toks[this.pos]?.t
						args.push(
							next === ',' || next === ')'
								? { kind: 'lit', value: null }
								: this.expr(0)
						)
						const sep = this.toks[this.pos++]?.t
						if (sep === ')') break
						if (sep !== ',') throw new FormulaError(N_('Expected , or )'))
					}
				this.depth--
				return { kind: 'call', name: t.name, args }
			}
			case '(': {
				const e = this.expr(0)
				if (this.toks[this.pos++]?.t !== ')') throw new FormulaError(N_('Expected )'))
				return e
			}
			case '{':
				return this.array()
			default:
				throw new FormulaError(N_('Unexpected token'))
		}
	}

	private array(): AstNode {
		let row: AstNode[] = []
		const rows = [row]
		for (;;) {
			row.push(this.arrayItem())
			const sep = this.toks[this.pos++]?.t
			if (sep === '}') break
			if (sep === ';') {
				row = []
				rows.push(row)
			} else if (sep !== ',') throw new FormulaError(N_('Expected , ; or } in array'))
		}
		if (rows.some((r) => r.length !== row.length))
			throw new FormulaError(N_('Array rows differ in length'))
		return { kind: 'array', rows }
	}

	private arrayItem(): AstNode {
		let t = this.toks[this.pos++]
		let sign = 0
		if (t?.t === 'op' && (t.v === '-' || t.v === '+')) {
			sign = t.v === '-' ? -1 : 1
			t = this.toks[this.pos++]
		}
		if (t?.t === 'node') {
			const n = t.node
			if (n.kind === 'lit' && typeof n.value === 'number' && sign)
				return { kind: 'lit', value: sign * n.value }
			if (!sign && (n.kind === 'lit' || n.kind === 'err')) return n
		}
		throw new FormulaError(N_('Array items must be constants'))
	}
}

// vim: ts=4
