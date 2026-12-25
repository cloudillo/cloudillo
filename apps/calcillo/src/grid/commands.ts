// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// What the grid does on a key, a clipboard event or a call of its owner (`GridHandle`).

import { isContextMenuKey } from '@cloudillo/react'

import { clearCells } from '../crdt/mutations'
import type { UndoMeta } from '../crdt/undo'
import {
	clearClip,
	copySelection,
	currentClip,
	cutSelection,
	pasteData,
	pasteFromEvent,
	readClipboard,
	writeClipboard,
	writeEvent
} from '../io/clipboard'
import { DEFAULT_ROW_HEIGHT } from '../layout/geometry'
import { userStep } from '../session/user-step'
import type { Draw } from './draw'
import { COMMIT_MOVES } from './Editor'
import type { GridHandle } from './Grid'
import { applyNav, isTypedKey, keyAction, tabRelease } from './keyboard'
import {
	currentRange,
	focusOf,
	initialSelection,
	restoreSelection,
	type Selection
} from './selection'
import { rangeSel } from './sheet-layout'
import { dropCell, type GridState } from './state'
import { type View, viewOf } from './view'
import { COL_TAIL, HEADER_H, ROW_TAIL } from './viewport'
import { clampZoom } from './zoom'

export type Commands = ReturnType<typeof createCommands>

export function createCommands(st: GridState, view: View, paint: Draw) {
	const { host, session, sheetId } = st
	const { applyZoom, revealBelow, setSel, selectWritten } = view
	const { schedule, placeSlot, startAnts } = paint
	/** The menu key was pressed: the coming contextmenu event is its, whatever it reports */
	let menuKey = false

	const copy = (cut: boolean) => {
		const g = currentRange(st.selRef.current)
		const data = cut ? cutSelection(session, sheetId, g) : copySelection(session, sheetId, g)
		startAnts()
		return data
	}
	/** Clipboard events reach the document: act only while the grid itself has focus */
	const ours = () => document.activeElement === host && !st.props().editing
	const onCopy = (e: ClipboardEvent) => {
		if (ours()) writeEvent(e, copy(false))
	}
	const onCut = (e: ClipboardEvent) => {
		if (ours() && !st.props().readOnly) writeEvent(e, copy(true))
	}
	const onPaste = (e: ClipboardEvent) => {
		if (!ours() || st.props().readOnly) return
		selectWritten(pasteFromEvent(session, sheetId, st.selRef.current, e))
	}

	/** Selects on another sheet, through the owner, who may refuse */
	const switchTo = (next: Selection) => {
		const before = st.selRef.current
		st.selRef.current = next // picked up when the effect re-runs for the new sheet
		if (st.props().onSheetChange?.(next.sheet) === false) st.selRef.current = before
	}

	const handle: GridHandle & { sync(): void } = {
		select: (s, g) => {
			const next = rangeSel(s, g)
			host.focus({ preventScroll: true })
			if (s === sheetId) return setSel(next, next.active)
			switchTo(next)
		},
		undo: () => history('undo'),
		redo: () => history('redo'),
		sync: () => {
			const next = clampZoom(st.props().zoom ?? 1)
			if (next !== st.zoom) applyZoom(next)
			if (st.layout && st.props().editing) placeSlot(viewOf(st, st.layout))
			schedule()
		},
		focus: () => host.focus({ preventScroll: true }),
		commitMove: (m) => {
			const [dr, dc] = COMMIT_MOVES[m]
			if (!st.layout || (!dr && !dc)) return schedule()
			const { geom, nav } = st.layout
			const a = { type: 'move', dr, dc, extend: false, jump: false } as const
			const next = applyNav(
				st.selRef.current,
				a,
				nav,
				1,
				geom.rows.length - 1,
				geom.cols.length - 1
			)
			setSel(next, next.active)
		},
		// the async Clipboard API can be denied (permissions, sandboxed iframe); the failure
		// is silent and Ctrl+C/X/V keep working
		copy: () => {
			writeClipboard(copy(false)).catch(() => {})
		},
		cut: () => {
			if (!st.props().readOnly) writeClipboard(copy(true)).catch(() => {})
		},
		paste: () => {
			if (st.props().readOnly) return
			readClipboard()
				.then((d) => {
					// the permission prompt can stay open for long: is this still what was asked for?
					const p = st.props()
					const sel = st.selRef.current
					if (st.disposed || p.readOnly || p.editing || sel.sheet !== sheetId) return
					selectWritten(pasteData(session, sheetId, sel, d))
				})
				.catch(() => {})
		}
	}
	const isEditKey = (e: KeyboardEvent) =>
		isTypedKey(e) || (e.key === 'F2' && !e.ctrlKey && !e.metaKey && !e.altKey)
	/** Enter edits a single cell (or merge); in a range it keeps cycling */
	const singleCell = (sel: Selection) => {
		if (sel.ranges.length !== 1) return false
		const g = currentRange(sel)
		const m = st.layout?.nav.mergeAt(sel.active.r, sel.active.c)
		return (
			(g.r0 === g.r1 && g.c0 === g.c1) ||
			(!!m && m.r0 === g.r0 && m.c0 === g.c0 && m.r1 === g.r1 && m.c1 === g.c1)
		)
	}
	/** Undo/redo meta → selection, switching sheet through the owner when needed */
	const restore = (meta: UndoMeta | null) => {
		// the sheet can be gone: the undo of its insert, the redo of its delete
		if (!meta) return
		const axes = session.axis(meta.sheetId)
		if (!axes) return
		const s = meta.selection as Selection | null | undefined
		const has = !!s && typeof s === 'object' && 'active' in s
		if (!has && meta.sheetId === sheetId) return
		const tail = { rows: ROW_TAIL, cols: COL_TAIL }
		const next = !has
			? initialSelection(meta.sheetId)
			: meta.ids
				? restoreSelection(s, meta.ids, axes, tail)
				: s
		if (meta.sheetId === sheetId) return setSel(next, next.active)
		switchTo(next)
	}

	const history = (step: 'undo' | 'redo') => {
		if (!st.props().readOnly) restore(session.undo[step]())
	}

	const releaseTab = tabRelease()
	const onKey = (e: KeyboardEvent) => {
		// while pointing, focus can sit on the host for a moment: the open edit owns the keys
		if (e.target !== host || !st.layout || st.props().editing) return
		menuKey = isContextMenuKey(e)
		if (releaseTab(e)) return // the browser moves the focus on
		if (e.key === 'Escape' && currentClip()) {
			clearClip()
			schedule()
		}
		const sel = st.selRef.current
		const p = st.props()
		const a = keyAction(e)
		const edit = !p.readOnly && p.onEdit && !e.isComposing
		if (edit && !a && isEditKey(e)) {
			e.preventDefault()
			return p.onEdit?.(sel.active, e.key === 'F2' ? undefined : e.key)
		}
		if (edit && a?.type === 'cycle' && e.key === 'Enter' && !e.shiftKey && singleCell(sel)) {
			e.preventDefault()
			return p.onEdit?.(sel.active)
		}
		if (!a) return
		e.preventDefault()
		switch (a.type) {
			case 'clear':
				if (st.props().readOnly) return
				userStep(session, sheetId, sel, () => {
					for (const g of sel.ranges) clearCells(session.yDoc, sheetId, g)
				})
				return
			case 'undo':
			case 'redo':
				return history(a.type)
			case 'dropdown':
				return openDropdown()
		}
		const { geom, frozenRows, nav } = st.layout
		const pageRows = Math.floor(
			(st.height - HEADER_H - geom.rows.offsetOf(frozenRows)) / DEFAULT_ROW_HEIGHT
		)
		const next = applyNav(sel, a, nav, pageRows, geom.rows.length - 1, geom.cols.length - 1)
		if (a.type === 'selectAll' || a.type === 'selectRow' || a.type === 'selectCol') {
			return setSel(next, null)
		}
		const extend = (a.type === 'move' || a.type === 'page') && a.extend
		setSel(next, extend ? focusOf(next) : next.active)
	}

	const openDropdown = () => {
		const g = dropCell(st)
		const at = g && revealBelow(g)
		if (at) st.props().onDropdown?.({ r: g.r0, c: g.c0 }, at)
	}
	/** Whether the menu key was pressed since the last call */
	const takeMenuKey = () => {
		const was = menuKey
		menuKey = false
		return was
	}

	return { handle, onKey, onCopy, onCut, onPaste, openDropdown, takeMenuKey }
}

// vim: ts=4
