// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Functions whose result can change without any precedent changing: recomputed every pass */
export const VOLATILE_FUNCS: ReadonlySet<string> = new Set([
	'NOW',
	'TODAY',
	'RAND',
	'RANDBETWEEN',
	'OFFSET',
	'INDIRECT',
	'SUBTOTAL' // skips hidden rows and nested SUBTOTALs: neither is a precedent's value
])

// vim: ts=4
