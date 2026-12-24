// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The function registry. `eval.ts` consults its own `CONTROL_FUNCS` first, then
// this. Own implementations are spread last, so they override a formulajs entry of the same name.

import type { FuncDef } from '../eval'
import { DATE_FUNCS } from './date'
import { FINANCE_FUNCS } from './finance'
import { ALL_ARGS, FORMULAJS_FUNCS } from './formulajs'
import { INFO_FUNCS } from './info'
import { LOGIC_FUNCS } from './logic'
import { LOOKUP_FUNCS } from './lookup'
import { MATH_FUNCS } from './math'
import { STATS_FUNCS } from './stats'
import { TEXT_FUNCS } from './text'

export const FUNCS: Record<string, FuncDef> = {
	...FORMULAJS_FUNCS,
	...FINANCE_FUNCS,
	...MATH_FUNCS,
	...STATS_FUNCS,
	...LOGIC_FUNCS,
	...LOOKUP_FUNCS,
	...TEXT_FUNCS,
	...DATE_FUNCS,
	...INFO_FUNCS
}

/** Our own functions of single values (`fj` sets `scalarArgs` by itself) */
const SCALAR_FUNCS =
	'ABS NOT N ISBLANK ISNUMBER ISTEXT ISERROR ISNA ISERR ISLOGICAL ISNONTEXT ISEVEN ISODD ' +
	'LEFT RIGHT MID CODE UNICODE CLEAN T LEN UPPER LOWER EXACT SUBSTITUTE SEARCH TEXT VALUE ' +
	'CONCATENATE DATE TIME DATEVALUE TIMEVALUE DAYS DAYS360 YEARFRAC DAY MONTH YEAR HOUR MINUTE ' +
	'SECOND ISOWEEKNUM WEEKNUM WEEKDAY EDATE EOMONTH'
for (const name of SCALAR_FUNCS.split(' ')) {
	const def = FUNCS[name]
	if (def && !def.lazy) FUNCS[name] = { ...def, scalarArgs: ALL_ARGS }
}

// vim: ts=4
