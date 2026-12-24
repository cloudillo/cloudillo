// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Number formatting over `numfmt`. No Yjs, React or DOM here.

import { format, getFormatFromId, getLocale, isDateFormat, formatColor as nfColor } from 'numfmt'

import type { CellType } from '../model/cell'

/** Format a value with a spreadsheet pattern; throws on an invalid pattern */
export function formatValue(
	pattern: string,
	value: number | string | boolean | null,
	locale: string
): string {
	return format(pattern, value, { locale, throws: true })
}

/** Colour a pattern's section assigns to `value` (`[Red]`, `[Color 3]` → hex), or undefined */
export function formatColor(
	pattern: string,
	value: number | string | boolean | null
): string | undefined {
	return nfColor(pattern, value, { throws: false }) as string | undefined
}

/** Pattern a cell of `type` shows when its style sets none (dates: the locale's short date) */
export function defaultFormatFor(type: CellType, locale = 'en'): string {
	return type === 'd' ? getFormatFromId(14, locale) : 'General'
}

/** Full-precision number text that `parseInput` reads back in the same locale */
export function editNumber(v: number, locale: string): string {
	return String(v).replace('.', getLocale(locale)?.decimal ?? '.')
}

/** Edit text of a number in a percent cell (0.15 → `15%`); `parseInput` reads the value back */
export function editPercent(v: number, locale: string): string {
	let n = v * 100
	// the product can be off in its last digits: 0.07 * 100 = 7.000000000000001
	for (const digits of [15, 16, 17]) {
		n = Number((v * 100).toPrecision(digits))
		if (n / 100 === v) break
	}
	return `${editNumber(n, locale)}%`
}

const DAY = 86_400

/**
 * Edit text of a date serial: date, time or both, whichever it holds, whatever the cell shows.
 * `parseInput` reads back the same serial to the second.
 */
export function editDate(v: number, locale: string): string {
	if (v < 0) return editNumber(v, locale) // before the calendar starts
	// below 1 it is a time; it must not round up to a day
	const secs = v < 1 ? Math.min(Math.round(v * DAY), DAY - 1) : Math.round(v * DAY)
	const time = secs % 60 ? 'h:mm:ss' : 'h:mm'
	const date = defaultFormatFor('d', locale)
	const pattern = v < 1 ? time : secs % DAY ? `${date} ${time}` : date
	return formatValue(pattern, secs / DAY, locale)
}

/**
 * Whether the format a typed literal implies replaces the cell's own: only an unset one, or when
 * just one of the two is a date format (a date would show as a number, or the other way round)
 */
export function replacesFormat(implied: string, current: string | undefined): boolean {
	return (
		!current ||
		current.toLowerCase() === 'general' ||
		isDateFormat(implied) !== isDateFormat(current)
	)
}

// vim: ts=4
