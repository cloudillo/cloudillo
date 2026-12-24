// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Key → grid action, and the selection-only actions applied to a `Selection`. Side effects
// (clear, undo, redo, format) are returned to the caller, which owns the session.

import {
	cycle,
	move,
	moveTo,
	type Nav,
	page,
	type Selection,
	selectAll,
	selectCol,
	selectRow
} from './selection'

export type GridAction =
	| { type: 'move'; dr: number; dc: number; extend: boolean; jump: boolean }
	| { type: 'page'; dir: 1 | -1; extend: boolean }
	| { type: 'home'; doc: boolean }
	| { type: 'end' }
	| { type: 'cycle'; dr: number; dc: number }
	| { type: 'selectAll' }
	| { type: 'selectRow' }
	| { type: 'selectCol' }
	| { type: 'clear' }
	| { type: 'undo' }
	| { type: 'redo' }
	/** Ctrl+B/I/U, Ctrl+Shift+X: toggled by the toolbar's owner (the grid only claims the key) */
	| { type: 'format'; style: 'bold' | 'italic' | 'underline' | 'strike' }
	/** Ctrl+F / Ctrl+H: find & replace panel; Ctrl+K: hyperlink dialog (owner acts) */
	| { type: 'find' }
	| { type: 'link' }
	/** Alt+ArrowDown: the active cell's validation list */
	| { type: 'dropdown' }

const FORMAT_KEYS: Record<string, 'bold' | 'italic' | 'underline'> = {
	b: 'bold',
	i: 'italic',
	u: 'underline'
}

type KeyInput = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>

const ARROWS: Record<string, [number, number]> = {
	ArrowUp: [-1, 0],
	ArrowDown: [1, 0],
	ArrowLeft: [0, -1],
	ArrowRight: [0, 1]
}

export function keyAction(e: KeyInput): GridAction | null {
	const mod = e.ctrlKey || e.metaKey
	const shift = e.shiftKey
	const arrow = ARROWS[e.key]
	if (arrow && !e.altKey)
		return { type: 'move', dr: arrow[0], dc: arrow[1], extend: shift, jump: mod }
	if (e.altKey) {
		return e.key === 'ArrowDown' && !mod && !shift ? { type: 'dropdown' } : null
	}
	const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
	if (mod) {
		if (key === 'z') return { type: shift ? 'redo' : 'undo' }
		if (key === 'y') return { type: 'redo' }
		if (key === 'a') return { type: 'selectAll' }
		if (key === ' ') return { type: 'selectCol' }
		if (key === 'Home') return { type: 'home', doc: true }
		if (key === 'End') return { type: 'end' }
		if (!shift && (key === 'f' || key === 'h')) return { type: 'find' }
		if (!shift && key === 'k') return { type: 'link' }
		if (shift && key === 'x') return { type: 'format', style: 'strike' }
		const style = !shift && FORMAT_KEYS[key]
		if (style) return { type: 'format', style }
		return null
	}
	switch (key) {
		case 'Tab':
			return { type: 'cycle', dr: 0, dc: shift ? -1 : 1 }
		case 'Enter':
			return { type: 'cycle', dr: shift ? -1 : 1, dc: 0 }
		case 'PageDown':
			return { type: 'page', dir: 1, extend: shift }
		case 'PageUp':
			return { type: 'page', dir: -1, extend: shift }
		case 'Home':
			return { type: 'home', doc: false }
		case 'Delete':
		case 'Backspace':
			return { type: 'clear' }
		case ' ':
			return shift ? { type: 'selectRow' } : null
		default:
			return null
	}
}

export const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/**
 * The key types a character, which starts an edit. AltGr counts (Windows reports it as Ctrl+Alt),
 * and Option on a Mac; Alt alone elsewhere is a menu key, Ctrl alone a shortcut
 */
export function isTypedKey(
	e: Pick<KeyInput, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'> & {
		getModifierState?(key: 'AltGraph'): boolean
	},
	mac = IS_MAC
): boolean {
	if (e.key.length !== 1 || e.metaKey) return false
	if (e.ctrlKey === e.altKey || e.getModifierState?.('AltGraph')) return true
	return mac && e.altKey
}

/**
 * Keyboard way out of the grid, where Tab moves between cells: Escape, then Tab or Shift+Tab.
 * Feed it every key; true = leave this Tab to the browser
 */
export function tabRelease(): (e: Pick<KeyboardEvent, 'key'>) => boolean {
	let armed = false
	return ({ key }) => {
		if (key === 'Shift') return false
		const release = armed && key === 'Tab'
		armed = key === 'Escape'
		return release
	}
}

/** Apply a selection-only action; `lastRow`/`lastCol` = last materialized ranks (Ctrl+End) */
export function applyNav(
	sel: Selection,
	a: GridAction,
	nav: Nav,
	pageRows: number,
	lastRow: number,
	lastCol: number
): Selection {
	switch (a.type) {
		case 'move':
			return move(sel, nav, a.dr, a.dc, a.extend, a.jump)
		case 'page':
			return page(sel, nav, a.dir, pageRows, a.extend)
		case 'home':
			return moveTo(sel, nav, a.doc ? 0 : sel.active.r, 0)
		case 'end':
			// the materialized extent, not Excel's last *used* cell
			return moveTo(sel, nav, Math.max(0, lastRow), Math.max(0, lastCol))
		case 'cycle':
			return cycle(sel, nav, a.dr, a.dc)
		case 'selectAll':
			return selectAll(sel, nav)
		case 'selectRow':
			return selectRow(sel, nav, sel.active.r)
		case 'selectCol':
			return selectCol(sel, nav, sel.active.c)
		default:
			return sel
	}
}

// vim: ts=4
