// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The sheet tab colours. A document stores one as `var(--palette-<name>)`; no such CSS variable
// exists, so whatever shows or exports it goes through `resolveTabColor`.

const TAB_PALETTE: Readonly<Record<string, string>> = {
	red: '#D92626',
	orange: '#D98026',
	yellow: '#D9BB26',
	green: '#1FAD4E',
	teal: '#1FADAD',
	blue: '#2662D9',
	purple: '#8026D9',
	pink: '#D92680'
}

/** A stored tab colour as plain CSS: any other value as is, undefined for an unknown palette name */
export function resolveTabColor(css: string): string | undefined {
	const name = /^var\(--palette-([a-z]+)\)$/.exec(css)?.[1]
	if (name === undefined) return css
	return Object.hasOwn(TAB_PALETTE, name) ? TAB_PALETTE[name] : undefined
}

// vim: ts=4
