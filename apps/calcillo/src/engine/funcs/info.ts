// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Information functions: type tests on the (top-left) value, which do not propagate errors, and a
// few that describe a value or a cell.

import { type FuncDef, isRef } from '../eval'
import { ERR, isErr, isMatrix, type Scalar, toNumber, topLeft, type Value } from '../value'

const test = (p: (x: Scalar) => boolean): FuncDef => ({
	minArgs: 1,
	maxArgs: 1,
	impl: ([v]) => p(topLeft(v as Value))
})

const parity = (odd: number): FuncDef => ({
	minArgs: 1,
	maxArgs: 1,
	impl: ([v]) => {
		const x = topLeft(v as Value)
		if (typeof x === 'boolean') return ERR['#VALUE!']
		const n = toNumber(x)
		return isErr(n) ? n : Math.abs(Math.trunc(n) % 2) === odd
	}
})

/** ERROR.TYPE numbers */
const ERROR_TYPES: Readonly<Record<string, number>> = {
	'#NULL!': 1,
	'#DIV/0!': 2,
	'#VALUE!': 3,
	'#REF!': 4,
	'#NAME?': 5,
	'#NUM!': 6,
	'#N/A': 7,
	'#SPILL!': 9
}

export const INFO_FUNCS: Readonly<Record<string, FuncDef>> = {
	ISBLANK: test((x) => x === null),
	ISNUMBER: test((x) => typeof x === 'number'),
	ISTEXT: test((x) => typeof x === 'string'),
	ISERROR: test(isErr),
	ISNA: test((x) => isErr(x) && x.err === '#N/A'),
	ISERR: test((x) => isErr(x) && x.err !== '#N/A'),
	ISLOGICAL: test((x) => typeof x === 'boolean'),
	ISNONTEXT: test((x) => typeof x !== 'string'),
	ISEVEN: parity(0),
	ISODD: parity(1),
	ISFORMULA: {
		minArgs: 1,
		maxArgs: 1,
		refArgs: [0],
		impl: ([a], cx) => {
			if (isErr(a)) return a
			if (!isRef(a)) return ERR['#VALUE!']
			const ax = cx.ctx.axes(a.sheet)
			const row = ax?.rows.idAt(a.r0)
			const col = ax?.cols.idAt(a.c0)
			return !!row && !!col && cx.ctx.getFormula(a.sheet, row, col) !== undefined
		}
	},
	N: {
		minArgs: 1,
		maxArgs: 1,
		impl: ([v]) => {
			const x = topLeft(v as Value)
			return typeof x === 'string' ? 0 : toNumber(x)
		}
	},
	TYPE: {
		minArgs: 1,
		maxArgs: 1,
		impl: ([a]) => {
			const v = a as Value
			if (isMatrix(v)) return 64
			return isErr(v) ? 16 : typeof v === 'string' ? 2 : typeof v === 'boolean' ? 4 : 1
		}
	},
	'ERROR.TYPE': {
		minArgs: 1,
		maxArgs: 1,
		impl: ([v]) => {
			const x = topLeft(v as Value)
			return (isErr(x) && ERROR_TYPES[x.err]) || ERR['#N/A']
		}
	},
	NA: { minArgs: 0, maxArgs: 0, impl: () => ERR['#N/A'] }
}

// vim: ts=4
