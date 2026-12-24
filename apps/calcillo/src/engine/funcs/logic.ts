// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Logic. The lazy control-flow functions (IF IFS IFERROR IFNA AND OR SWITCH CHOOSE) live in
// `eval.ts` `CONTROL_FUNCS`, which the evaluator consults first; they are re-exported here.

import type { FuncDef } from '../eval'
import { ERR, flatten, isErr, toBool, type Value } from '../value'
import { ALL_ARGS, argValue } from './formulajs'

export { CONTROL_FUNCS } from '../eval'

export const LOGIC_FUNCS: Readonly<Record<string, FuncDef>> = {
	NOT: {
		minArgs: 1,
		maxArgs: 1,
		impl: ([v]) => {
			const b = toBool(v as Value)
			return isErr(b) ? b : !b
		}
	},
	XOR: {
		minArgs: 1,
		maxArgs: 255,
		refArgs: ALL_ARGS,
		impl: (args, cx) => {
			let seen = false
			let acc = false
			for (const a of args) {
				const { v, fromRef } = argValue(a, cx)
				for (const x of flatten(v)) {
					if (isErr(x)) return x
					if (x === null || (fromRef && typeof x === 'string')) continue
					const b = toBool(x)
					if (isErr(b)) return b
					seen = true
					acc = acc !== b
				}
			}
			return seen ? acc : ERR['#VALUE!']
		}
	},
	TRUE: { minArgs: 0, maxArgs: 0, impl: () => true },
	FALSE: { minArgs: 0, maxArgs: 0, impl: () => false }
}

// vim: ts=4
