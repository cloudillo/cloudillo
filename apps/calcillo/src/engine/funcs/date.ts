// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Date functions, all ours: formulajs returns JS `Date`s in the local zone, while the engine works
// on 1900-system serials (`value.ts`).

import { parseDate, parseTime } from 'numfmt'

import { type Arg, charge, type FuncDef } from '../eval'
import {
	dateToSerial,
	ERR,
	type ErrValue,
	isErr,
	msToSerial,
	serialToDate,
	serialToTime,
	toBool,
	toText,
	type Value
} from '../value'
import { num, numbers } from './formulajs'

/** A non-negative serial argument, truncated to the day */
function day(a: Arg | undefined): number | ErrValue {
	const n = num(a)
	if (isErr(n)) return n
	return n < 0 ? ERR['#NUM!'] : Math.floor(n)
}

function part(f: (serial: number) => number): FuncDef {
	return {
		minArgs: 1,
		maxArgs: 1,
		impl: ([a]) => {
			const n = num(a)
			if (isErr(n)) return n
			return n < 0 ? ERR['#NUM!'] : f(n)
		}
	}
}

const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate()
/** Monday = 0 … Sunday = 6 (serial 1 = Sunday 1900-01-01, as Excel has it) */
const weekday0 = (serial: number): number => (((Math.floor(serial) + 5) % 7) + 7) % 7

const MAX_SERIAL = 2_958_465 // 9999-12-31

/** First day of the week for a WEEKDAY / WEEKNUM type (Monday = 0); -1 when unknown */
const weekStart = (t: number): number =>
	t === 1 || t === 17 ? 6 : t === 2 ? 0 : t >= 11 && t <= 16 ? t - 11 : -1

/** ISO 8601: a week belongs to the year of its Thursday */
function isoWeek(serial: number): number {
	const thursday = Math.floor(serial) - weekday0(serial) + 3
	const jan1 = dateToSerial(serialToDate(thursday).year, 1, 1)
	return Math.floor((thursday - jan1) / 7) + 1
}

const isLeap = (y: number): boolean => daysInMonth(y, 2) === 29

/** Days between two dates in a 360-day year, US (NASD) or European */
function days360(s: number, e: number, european: boolean, febEnd = false): number {
	const a = serialToDate(s)
	const b = serialToDate(e)
	const lastOfFeb = (d: typeof a) => d.month === 2 && d.day === daysInMonth(d.year, 2)
	let [d1, d2] = [a.day, b.day]
	if (european) {
		d1 = Math.min(d1, 30)
		d2 = Math.min(d2, 30)
	} else {
		if (febEnd && lastOfFeb(a) && lastOfFeb(b)) d2 = 30
		if (lastOfFeb(a) || d1 === 31) d1 = 30
		if (d2 === 31 && d1 === 30) d2 = 30
	}
	return (b.year - a.year) * 360 + (b.month - a.month) * 30 + d2 - d1
}

/** Year length used by YEARFRAC basis 1 (actual / actual), as Excel does it */
function actualYear(s: number, e: number): number {
	const a = serialToDate(s)
	const b = serialToDate(e)
	if (a.year === b.year) return isLeap(a.year) ? 366 : 365
	const withinYear =
		b.year === a.year + 1 && (b.month < a.month || (b.month === a.month && b.day <= a.day))
	if (withinYear) {
		const leapDay = isLeap(a.year)
			? dateToSerial(a.year, 2, 29)
			: isLeap(b.year)
				? dateToSerial(b.year, 2, 29)
				: -1
		return leapDay >= s && leapDay <= e ? 366 : 365
	}
	const span = dateToSerial(b.year + 1, 1, 1) - dateToSerial(a.year, 1, 1)
	return span / (b.year - a.year + 1)
}

function datedif(s: number, e: number, unit: string): number | ErrValue {
	if (s > e) return ERR['#NUM!']
	const a = serialToDate(s)
	const b = serialToDate(e)
	const months = (b.year - a.year) * 12 + b.month - a.month - (b.day < a.day ? 1 : 0)
	switch (unit.toUpperCase()) {
		case 'Y':
			return Math.floor(months / 12)
		case 'M':
			return months
		case 'D':
			return e - s
		case 'YM':
			return months % 12
		case 'MD':
			return b.day >= a.day ? b.day - a.day : e - dateToSerial(b.year, b.month - 1, a.day)
		case 'YD': {
			let anniv = dateToSerial(b.year, a.month, a.day)
			if (anniv > e) anniv = dateToSerial(b.year - 1, a.month, a.day)
			return e - anniv
		}
		default:
			return ERR['#NUM!']
	}
}

export const DATE_FUNCS: Readonly<Record<string, FuncDef>> = {
	TODAY: {
		minArgs: 0,
		maxArgs: 0,
		shows: 'd',
		impl: (_, cx) => Math.floor(msToSerial(cx.ctx.now()))
	},
	NOW: { minArgs: 0, maxArgs: 0, shows: 'dt', impl: (_, cx) => msToSerial(cx.ctx.now()) },
	DATE: {
		minArgs: 3,
		maxArgs: 3,
		shows: 'd',
		impl: (args) => {
			const [y, m, d] = args.map((a) => num(a))
			for (const x of [y, m, d]) if (isErr(x)) return x
			let year = Math.trunc(y as number)
			if (year >= 0 && year < 1900) year += 1900
			if (year < 0 || year > 9999) return ERR['#NUM!']
			const s = dateToSerial(year, Math.trunc(m as number), Math.trunc(d as number))
			return s >= 0 && s <= MAX_SERIAL ? s : ERR['#NUM!'] // also for NaN
		}
	},
	TIME: {
		minArgs: 3,
		maxArgs: 3,
		shows: 't',
		impl: (args) => {
			const [h, m, s] = args.map((a) => num(a))
			for (const x of [h, m, s]) if (isErr(x)) return x
			const secs =
				Math.trunc(h as number) * 3600 +
				Math.trunc(m as number) * 60 +
				Math.trunc(s as number)
			return secs >= 0 && Number.isFinite(secs) ? (secs % 86_400) / 86_400 : ERR['#NUM!']
		}
	},
	DATEVALUE: {
		minArgs: 1,
		maxArgs: 1,
		shows: 'd',
		impl: ([a]) => {
			const t = toText(a as Value)
			if (isErr(t)) return t
			const r = parseDate(t, { locale: 'en' })
			return r ? Math.floor(r.value) : ERR['#VALUE!']
		}
	},
	TIMEVALUE: {
		minArgs: 1,
		maxArgs: 1,
		shows: 't',
		impl: ([a]) => {
			const t = toText(a as Value)
			if (isErr(t)) return t
			const v = (parseTime(t, { locale: 'en' }) ?? parseDate(t, { locale: 'en' }))?.value
			return typeof v === 'number' ? v - Math.floor(v) : ERR['#VALUE!']
		}
	},
	DAYS: {
		minArgs: 2,
		maxArgs: 2,
		impl: ([a, b]) => {
			const e = day(a)
			if (isErr(e)) return e
			const s = day(b)
			return isErr(s) ? s : e - s
		}
	},
	DAYS360: {
		minArgs: 2,
		maxArgs: 3,
		impl: ([a, b, c]) => {
			const s = day(a)
			if (isErr(s)) return s
			const e = day(b)
			if (isErr(e)) return e
			const european = toBool((c ?? false) as Value)
			return isErr(european) ? european : days360(s, e, european)
		}
	},
	YEARFRAC: {
		minArgs: 2,
		maxArgs: 3,
		impl: ([a, b, c]) => {
			const x = day(a)
			if (isErr(x)) return x
			const y = day(b)
			if (isErr(y)) return y
			const n = num(c)
			if (isErr(n)) return n
			const [s, e] = x <= y ? [x, y] : [y, x]
			switch (Math.trunc(n)) {
				case 0:
					return days360(s, e, false, true) / 360
				case 1:
					return (e - s) / actualYear(s, e)
				case 2:
					return (e - s) / 360
				case 3:
					return (e - s) / 365
				case 4:
					return days360(s, e, true) / 360
				default:
					return ERR['#NUM!']
			}
		}
	},
	DAY: part((n) => serialToDate(n).day),
	MONTH: part((n) => serialToDate(n).month),
	YEAR: part((n) => serialToDate(n).year),
	HOUR: part((n) => serialToTime(n).hour),
	MINUTE: part((n) => serialToTime(n).minute),
	SECOND: part((n) => serialToTime(n).second),
	ISOWEEKNUM: part(isoWeek),
	WEEKNUM: {
		minArgs: 1,
		maxArgs: 2,
		impl: ([a, b]) => {
			const s = day(a)
			if (isErr(s)) return s
			const t = num(b, 1)
			if (isErr(t)) return t
			const type = Math.trunc(t)
			if (type === 21) return isoWeek(s)
			const first = weekStart(type)
			if (first < 0) return ERR['#NUM!']
			const jan1 = dateToSerial(serialToDate(s).year, 1, 1)
			return Math.floor((s - jan1 + ((weekday0(jan1) - first + 7) % 7)) / 7) + 1
		}
	},
	WEEKDAY: {
		minArgs: 1,
		maxArgs: 2,
		impl: ([a, b]) => {
			const s = day(a)
			if (isErr(s)) return s
			const t = num(b, 1)
			if (isErr(t)) return t
			// first day of the week, Monday = 0
			const first = t === 3 ? 0 : weekStart(t)
			if (first < 0) return ERR['#NUM!']
			const w = (weekday0(s) - first + 7) % 7
			return t === 3 ? w : w + 1
		}
	},
	EDATE: {
		minArgs: 2,
		maxArgs: 2,
		shows: 'd',
		impl: ([a, b]) => {
			const s = day(a)
			if (isErr(s)) return s
			const k = num(b)
			if (isErr(k)) return k
			const { year, month, day: d } = serialToDate(s)
			const m = month + Math.trunc(k)
			const y = year + Math.floor((m - 1) / 12)
			const mm = ((((m - 1) % 12) + 12) % 12) + 1
			const r = dateToSerial(y, mm, Math.min(d, daysInMonth(y, mm)))
			return r < 0 ? ERR['#NUM!'] : r
		}
	},
	EOMONTH: {
		minArgs: 2,
		maxArgs: 2,
		shows: 'd',
		impl: ([a, b]) => {
			const s = day(a)
			if (isErr(s)) return s
			const k = num(b)
			if (isErr(k)) return k
			const { year, month } = serialToDate(s)
			const r = dateToSerial(year, month + Math.trunc(k) + 1, 0)
			return r < 0 ? ERR['#NUM!'] : r
		}
	},
	DATEDIF: {
		minArgs: 3,
		maxArgs: 3,
		impl: ([a, b, c]) => {
			const s = day(a)
			if (isErr(s)) return s
			const e = day(b)
			if (isErr(e)) return e
			const u = toText(c as Value)
			return isErr(u) ? u : datedif(s, e, u)
		}
	},
	WORKDAY: {
		minArgs: 2,
		maxArgs: 3,
		shows: 'd',
		refArgs: [2],
		impl: ([a, b, c], cx) => {
			const s = day(a)
			if (isErr(s)) return s
			const k = num(b)
			if (isErr(k)) return k
			const n = Math.abs(Math.trunc(k))
			if (n > MAX_SERIAL) return ERR['#NUM!']
			const hol = c === undefined ? [] : numbers([c], cx)
			if (isErr(hol)) return hol
			charge(cx.ctx, n)
			const holidays = new Set(hol.map(Math.floor))
			const step = k < 0 ? -1 : 1
			let d = s
			for (let left = n; left > 0; ) {
				d += step
				if (d < 0 || d > MAX_SERIAL) return ERR['#NUM!']
				if (weekday0(d) < 5 && !holidays.has(d)) left--
			}
			return d
		}
	},
	NETWORKDAYS: {
		minArgs: 2,
		maxArgs: 3,
		refArgs: [2],
		impl: ([a, b, c], cx) => {
			const s = day(a)
			if (isErr(s)) return s
			const e = day(b)
			if (isErr(e)) return e
			const hol = c === undefined ? [] : numbers([c], cx)
			if (isErr(hol)) return hol
			const [lo, hi] = s <= e ? [s, e] : [e, s]
			if (hi > MAX_SERIAL) return ERR['#NUM!']
			const days = hi - lo + 1
			let n = Math.floor(days / 7) * 5
			for (let d = hi - (days % 7) + 1; d <= hi; d++) if (weekday0(d) < 5) n++
			for (const d of new Set(hol.map(Math.floor))) {
				if (d >= lo && d <= hi && weekday0(d) < 5) n--
			}
			return s <= e ? n : 0 - n
		}
	}
}

// vim: ts=4
