// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Scroll host + spacer + sticky canvas. React renders the host once; the
// canvas is repainted imperatively on the next frame after a scroll, resize, session or
// selection change. Selection lives in a ref, never in React state.
//
// The main effect makes one `GridState` (state.ts) per sheet and the parts that work on it:
// view.ts (layout, zoom, scroll, selection changes), draw.ts, commands.ts (keys, clipboard, undo,
// the handle) and pointer.ts (mouse and touch; drag.ts is its state). It adds the listeners and
// cleans up.

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { observeWorkbook } from '../crdt/observe'
import { currentClip } from '../io/clipboard'
import type { SheetId } from '../model/ids'
import type { RankRange } from '../model/range'
import type { SheetSession } from '../session/session'
import { createCommands } from './commands'
import { createDraw } from './draw'
import type { CommitMove } from './Editor'
import type { Mark } from './overlay'
import { readTheme } from './paint'
import { createPointer } from './pointer'
import { type CellPos, initialSelection, reanchor, type Selection } from './selection'
import type { GridState } from './state'
import { coarseQuery } from './touch'
import { createView } from './view'
import { COL_TAIL, ROW_TAIL } from './viewport'
import { clampZoom } from './zoom'

export interface GridProps {
	session: SheetSession
	sheetId: SheetId
	/** Only a re-read trigger for the theme colours: changes with the theme or dark mode */
	themeKey: string
	/** Disables Delete, cut, paste, fill and drag-move (no writes); copy stays */
	readOnly?: boolean
	/**
	 * Undo/redo or `select` landed on another sheet; the owner should switch `sheetId` to it.
	 * false: refused, the sheet stays
	 */
	onSheetChange?: (sheetId: SheetId) => boolean
	/** Every selection change (name box, presence) */
	onSelect?: (sel: Selection) => void
	/** Start editing the active cell: typing (`seed` = the key), F2, Enter, double-click */
	onEdit?: (pos: CellPos, seed?: string) => void
	/** An edit is open on the active cell: `children` (the editor) is shown over it */
	editing?: boolean
	/** Clicks/drags on cells call `onPoint` instead of selecting (formula operand position) */
	pointing?: boolean
	onPoint?: (range: RankRange) => void
	/** A cell click while editing (not pointing): commit first; false keeps the selection */
	onLeaveEdit?: () => boolean
	/** Formula-reference colours and remote presence ranges */
	marks?: readonly Mark[]
	/** Right-click on a cell or header; the selection was first moved onto it when outside */
	onContextMenu?: (
		zone: 'cell' | 'row' | 'col',
		pos: { x: number; y: number },
		sel: Selection
	) => void
	/**
	 * The active cell's list arrow was clicked or tapped, or Alt+ArrowDown pressed; `at` is the
	 * viewport px of the cell's bottom-left. Absent or `readOnly` = no arrow is shown
	 */
	onDropdown?: (pos: CellPos, at: { x: number; y: number }) => void
	/** A paste or move was refused: the sheet cannot grow that far */
	onPastEnd?(): void
	/** Scale of the whole grid, headers included; view state, default 1 */
	zoom?: number
	/** A gesture on the grid asks for another zoom; the owner passes it back as `zoom` */
	onZoom?: (zoom: number) => void
	children?: React.ReactNode
	ref?: React.Ref<GridHandle>
}

export interface GridHandle {
	focus(): void
	/** Move the active cell after a commit (Enter/Tab from the editor) */
	commitMove(move: CommitMove): void
	/** Clipboard on the current range through the async Clipboard API (menu items) */
	cut(): void
	copy(): void
	paste(): void
	/** Undo/redo that also restores the step's selection (toolbar buttons) */
	undo(): void
	redo(): void
	/** Select `range` on `sheetId` (switching sheet through the owner) and focus the grid */
	select(sheetId: SheetId, range: RankRange): void
}

export function Grid(props: GridProps) {
	const { session, sheetId, themeKey, readOnly, editing, marks, children, ref } = props
	const { t } = useTranslation()
	const hostRef = React.useRef<HTMLDivElement>(null)
	const canvasRef = React.useRef<HTMLCanvasElement>(null)
	const spacerRef = React.useRef<HTMLDivElement>(null)
	const slotRef = React.useRef<HTMLDivElement>(null)
	const liveRef = React.useRef<HTMLDivElement>(null)
	const selRef = React.useRef<Selection>(initialSelection(sheetId))
	// read by the handlers without re-running the effect
	const propsRef = React.useRef(props)
	propsRef.current = props
	// set by the effect: imperative handle + repaint trigger for prop-only changes
	const apiRef = React.useRef<(GridHandle & { sync(): void }) | null>(null)

	React.useImperativeHandle(
		ref,
		() => ({
			focus: () => apiRef.current?.focus(),
			commitMove: (m) => apiRef.current?.commitMove(m),
			cut: () => apiRef.current?.cut(),
			copy: () => apiRef.current?.copy(),
			paste: () => apiRef.current?.paste(),
			undo: () => apiRef.current?.undo(),
			redo: () => apiRef.current?.redo(),
			select: (s, g) => apiRef.current?.select(s, g)
		}),
		[]
	)
	// layout effect: the editor slot must sit on the cell before the editor's own effects focus it
	// repaint when the overlay inputs change
	React.useLayoutEffect(() => {
		apiRef.current?.sync()
	}, [editing, marks, readOnly, props.zoom])

	React.useEffect(() => {
		const host = hostRef.current
		const canvas = canvasRef.current
		const spacer = spacerRef.current
		const live = liveRef.current
		const slot = slotRef.current
		const ctx = canvas?.getContext('2d')
		if (!host || !canvas || !spacer || !live || !slot || !ctx) return
		// selection resets on a sheet switch; keep one per sheet if users miss it
		if (selRef.current.sheet !== sheetId) selRef.current = initialSelection(sheetId)

		const st: GridState = {
			host,
			canvas,
			spacer,
			slot,
			live,
			ctx,
			session,
			sheetId,
			t,
			props: () => propsRef.current,
			selRef,
			layout: null,
			zoom: clampZoom(propsRef.current.zoom ?? 1),
			width: 0,
			height: 0,
			touchMode: coarseQuery()?.matches ?? false,
			drag: null,
			disposed: false
		}
		void themeKey // re-read the theme on change
		const paint = createDraw(st, readTheme(host))
		const { schedule } = paint
		const view = createView(st, schedule)
		const commands = createCommands(st, view, paint)
		const pointer = createPointer(st, view, paint, commands)
		apiRef.current = commands.handle
		// a devicePixelRatio change without a resize (browser zoom) keeps the old backing size
		// until the next resize; add a matchMedia(resolution) listener if it blurs
		const ro = new ResizeObserver(() => {
			view.resize()
			schedule()
		})
		const unsub = session.subscribe((dirty) => {
			if (dirty.structure) {
				view.rebuild()
				view.loadFonts() // a new style may bring a new family
			}
			schedule()
		})
		// A peer's insert or delete moves the selection with its lines, at once: the next key press
		// must not hit other data (`session.subscribe` is batched). Local edits keep the ranks
		let axes = session.axis(sheetId)
		const unobserve = observeWorkbook(session.yDoc, (cs, _origin, local) => {
			const changed = cs.sheets.get(sheetId)?.axis
			if (!changed?.rows && !changed?.cols) return
			const before = axes
			axes = session.axis(sheetId)
			if (local || !before || !axes) return
			// only a row's cells came or went: the order is the same
			if (before.rows === axes.rows && before.cols === axes.cols) return
			st.drag = null // a drag holds ranks too
			const tail = { rows: ROW_TAIL, cols: COL_TAIL }
			view.setSel(reanchor(st.selRef.current, before, axes, tail), null, false)
		})
		const listeners = new AbortController()
		const { signal } = listeners
		host.addEventListener('scroll', schedule, { passive: true, signal })
		host.addEventListener('keydown', commands.onKey, { signal })
		host.addEventListener('pointerdown', pointer.onDown, { signal })
		host.addEventListener('touchstart', pointer.onTouchStart, { passive: false, signal })
		host.addEventListener('touchmove', pointer.onTouchMove, { passive: false, signal })
		host.addEventListener('touchend', pointer.setPinch, { signal })
		host.addEventListener('touchcancel', pointer.setPinch, { signal })
		host.addEventListener('wheel', pointer.onWheel, { passive: false, signal })
		host.addEventListener('pointermove', pointer.onMove, { signal })
		host.addEventListener('pointerup', pointer.onUp, { signal })
		host.addEventListener('pointercancel', pointer.onUp, { signal })
		host.addEventListener('click', pointer.onClick, { signal })
		host.addEventListener('dblclick', pointer.onDbl, { signal })
		host.addEventListener('contextmenu', pointer.onCtx, { signal })
		document.addEventListener('copy', commands.onCopy, { signal })
		document.addEventListener('cut', commands.onCut, { signal })
		document.addEventListener('paste', commands.onPaste, { signal })
		view.rebuild()
		view.loadFonts()
		ro.observe(host)
		if (currentClip()) paint.startAnts()
		st.props().onSelect?.(st.selRef.current)

		return () => {
			st.disposed = true
			ro.disconnect()
			unsub()
			unobserve()
			listeners.abort()
			pointer.stop()
			paint.stop()
			apiRef.current = null
		}
	}, [session, sheetId, themeKey, t])

	return (
		<>
			{/* `application`: the canvas has no rows or cells to expose, as `grid` would promise */}
			<div
				ref={hostRef}
				className="calcillo-grid"
				role="application"
				aria-label={t('Spreadsheet')}
				aria-description={t('Press Escape, then Tab to leave the spreadsheet')}
				tabIndex={0}
			>
				<canvas ref={canvasRef} />
				<div ref={spacerRef} className="calcillo-grid-spacer" />
				<div
					ref={slotRef}
					style={{
						position: 'absolute',
						zIndex: 1,
						transformOrigin: '0 0',
						display: editing ? undefined : 'none'
					}}
				>
					{editing && children}
				</div>
			</div>
			<div ref={liveRef} aria-live="polite" className="sr-only" />
		</>
	)
}

// vim: ts=4
