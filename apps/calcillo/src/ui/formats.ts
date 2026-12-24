// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Number-format presets of the toolbar (locale-aware built-in formats of `numfmt`).

import { getFormatFromId, isValidFormat } from 'numfmt'

export type FormatPreset = 'general' | 'number' | 'currency' | 'percent' | 'date' | 'time' | 'text'

/** Excel built-in format id per preset */
const IDS: Record<FormatPreset, number> = {
	general: 0,
	number: 4,
	currency: 7,
	percent: 10,
	date: 14,
	time: 21,
	text: 49
}

export const FORMAT_PRESETS = Object.keys(IDS) as FormatPreset[]

/** The `numFmt` pattern of a preset in `locale` */
export function presetPattern(preset: FormatPreset, locale: string): string {
	return getFormatFromId(IDS[preset], locale)
}

/** The preset whose pattern is `numFmt` (absent = general), or undefined for a custom one */
export function presetOf(numFmt: string | undefined, locale: string): FormatPreset | undefined {
	if (!numFmt) return 'general'
	return FORMAT_PRESETS.find((p) => presetPattern(p, locale) === numFmt)
}

/** A custom format code the formatter accepts */
export function isValidPattern(pattern: string): boolean {
	return pattern.trim() !== '' && isValidFormat(pattern)
}

// vim: ts=4
