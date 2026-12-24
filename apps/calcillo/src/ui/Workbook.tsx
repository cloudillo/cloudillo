// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { docRef, getAppBus } from '@cloudillo/core'
import {
	Button,
	IcAppearance,
	IcCheck,
	IcList,
	IcPdf,
	useCopyEmbedLink,
	useDialog,
	useViewReport
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { readNames } from '../crdt/doc'
import { cellText } from '../embed/edit'
import { formatNav } from '../embed/nav'
import { buildPickReport, nameAt, navTarget, rankOf } from '../embed/view'
import { findNameId } from '../engine/deps'
import { Editor } from '../grid/Editor'
import { Grid, type GridHandle } from '../grid/Grid'
import { keyAction } from '../grid/keyboard'
import type { Mark } from '../grid/overlay'
import { type AwarenessLike, usePublishPresence, useRemoteMarks } from '../grid/presence'
import { formulaRefs } from '../grid/ref-pointing'
import { currentRange, type Selection } from '../grid/selection'
import { gridEnds, openEnds, type SheetRange, toIdRange } from '../grid/sheet-range'
import { formatCellA1, formatRangeA1 } from '../model/a1'
import type { NameId, SheetId } from '../model/ids'
import { N_ } from '../n'
import { APP_NAME } from '../schema'
import type { SheetSession } from '../session/session'
import { ContextMenu } from './ContextMenu'
import { FormulaBar } from './FormulaBar'
import { GRID_MENUS, type GridMenuCtx, type GridMenuZone } from './menus'
import { resolveNameBox } from './names'
import { SheetTabs } from './SheetTabs'
import { type SidePanel, SidePanels } from './SidePanels'
import { StatusSum } from './StatusSum'
import { Toolbar, toggleFormat } from './Toolbar'
import { useCellEdit } from './useCellEdit'
import { useNotice } from './useNotice'
import { useSheetDialogs } from './useSheetDialogs'
import { ZoomControl } from './ZoomControl'

export interface WorkbookProps {
	session: SheetSession
	/** Visible sheet order (the tab bar) */
	sheets: SheetId[]
	sheetId: SheetId
	darkMode: boolean
	readOnly: boolean
	/** Embed pick-view: report the live selection as the view */
	pickView?: boolean
	awareness?: AwarenessLike
	onSheetChange(sheetId: SheetId): void
}

/** Formula bar + grid + in-cell editor around one shared edit buffer, and the sheet tabs */
export function Workbook({
	session,
	sheets,
	sheetId,
	darkMode,
	readOnly,
	pickView = false,
	awareness,
	onSheetChange
}: WorkbookProps) {
	const gridRef = React.useRef<GridHandle>(null)
	const [sel, setSel] = React.useState<Selection>()
	/** Grid zoom: view state, shared by all sheets, never stored */
	const [zoom, setZoom] = React.useState(1)
	const [panels, setPanels] = React.useState<Record<SidePanel, boolean>>({
		// pick-view: the panel is how a named range is picked (an embed has no DocBar)
		names: pickView,
		condFormat: false,
		validation: false,
		find: false
	})
	const setPanel = (panel: SidePanel, open: boolean) =>
		setPanels((p) => ({ ...p, [panel]: open }))
	const [menu, setMenu] = React.useState<{
		zone: GridMenuZone
		pos: { x: number; y: number }
		ctx: GridMenuCtx
	} | null>(null)
	const dialog = useDialog()
	const showNotice = useNotice()
	const { t } = useTranslation()
	const selRef = React.useRef(sel)
	selRef.current = sel
	const selectedRange = (s: Selection) =>
		openEnds(session, { sheetId: s.sheet, range: currentRange(s) })
	const getSelection = () => {
		const s = selRef.current
		return s ? selectedRange(s) : null
	}
	const {
		edit,
		editRef,
		change,
		follow,
		start,
		commit,
		cancel,
		barFocus,
		cellFocus,
		point,
		pointing
	} = useCellEdit({ session, sheetId, readOnly, selRef, gridRef })
	const { linkOpener, openSort, openPdf, openList, dialogs } = useSheetDialogs({
		session,
		sheetId,
		readOnly,
		selRef,
		gridRef,
		getSelection
	})
	const readOnlyRef = React.useRef(readOnly)
	readOnlyRef.current = readOnly
	// the idle formula bar shows the active cell's text: re-read on doc changes
	const [rev, setRev] = React.useState(0)
	React.useEffect(
		() =>
			session.subscribe(() => {
				setRev((v) => v + 1)
				follow()
			}),
		[session]
	)
	// an open menu does not follow a sheet switch
	React.useEffect(() => {
		setMenu(null)
	}, [sheetId])

	// Pick-view: the live selection is the view; by name while it sits on the picked name.
	// A virtual-tail selection has no ids → no report (the host keeps the previous one)
	const pickedRef = React.useRef<NameId | null>(null)
	useViewReport(
		pickView && sel
			? buildPickReport(
					t,
					session,
					{ sheetId: sel.sheet, range: currentRange(sel) },
					pickedRef.current
				)
			: null
	)
	/** Commits the open edit first; a rejected input keeps the selection */
	const jumpTo = (r: SheetRange) => {
		if (editRef.current && !commit('none')) return
		// after the commit, which may extend the axes
		const g = gridEnds(session, r)
		gridRef.current?.select(g.sheetId, g.range)
	}
	// the initial nav only positions the UI, once (with none, the grid's A1 gets reported); the
	// session is replaced whenever an old document's in-memory copy is rebuilt
	const positioned = React.useRef(false)
	React.useEffect(() => {
		const nav = getAppBus().getState().navState
		if (!pickView || !nav || positioned.current) return
		const target = navTarget(session, nav)
		const rank = target && rankOf(session, target.range)
		if (!target || !rank) return
		positioned.current = true
		pickedRef.current = target.nameId ?? null
		jumpTo({ sheetId: target.range.sheet, range: rank })
	}, [pickView, session])
	const copyLink = useCopyEmbedLink()
	const { resId } = getAppBus()

	const remote = useRemoteMarks(sheetId)
	const editText = edit?.text
	const marks = React.useMemo<Mark[]>(
		() => [
			...remote,
			...(editText
				? formulaRefs(editText).map((m) => ({ range: m.range, color: m.color }))
				: [])
		],
		[remote, editText]
	)
	const onSheet = sel?.sheet === sheetId ? sel : undefined
	usePublishPresence(
		awareness,
		onSheet
			? {
					sheet: sheetId,
					cell: onSheet.active,
					range: currentRange(onSheet),
					editing: !!edit
				}
			: null
	)

	/** Sheet switch from the UI: commit the open edit first; a rejected input keeps the sheet */
	const switchSheet = (id: SheetId) => {
		if (id !== sheetId && editRef.current && !commit('none')) return false
		onSheetChange(id)
		return true
	}
	/** Toolbar undo/redo: text typed into an open edit is what undo takes back */
	const history = (step: 'undo' | 'redo') => {
		const e = editRef.current
		const typed = !!e && e.text !== e.orig
		if (typed && step === 'redo') return
		if (e) cancel()
		if (!typed) gridRef.current?.[step]()
	}
	const nameBox = edit
		? formatCellA1({ row: edit.r, col: edit.c })
		: onSheet
			? formatRangeA1(currentRange(onSheet))
			: ''

	const isName = (word: string) => !!findNameId(readNames(session.yDoc), word)
	const askNumber = async (title: string, value: number) => {
		const text = await dialog.askText(t(title), t('Size in pixels'), {
			defaultValue: String(value)
		})
		if (readOnlyRef.current) return undefined // turned read-only while the prompt was open
		const n = text === undefined ? Number.NaN : Number(text)
		return Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined
	}
	const clipboard = {
		cut: () => gridRef.current?.cut(),
		copy: () => gridRef.current?.copy(),
		paste: () => gridRef.current?.paste()
	}
	const openMenu = (zone: GridMenuZone, pos: { x: number; y: number }, s: Selection) =>
		setMenu({
			zone,
			pos,
			ctx: {
				session,
				sheetId,
				sel: s,
				clipboard,
				askNumber,
				showNotice,
				openCondFormat: () => setPanel('condFormat', true),
				openValidation: () => setPanel('validation', true),
				openHyperlink: readOnly ? undefined : linkOpener(s),
				openFind: () => setPanel('find', true),
				openSort: readOnly ? undefined : openSort,
				copyEmbedLink: embedLinker(s),
				exportPdf: openPdf
			}
		})
	/** Copies `docRef('calcillo', resId, nav)` of the range; undefined without ids or a resId */
	function embedLinker(s: Selection) {
		const range = toIdRange(session, selectedRange(s))
		return resId && range
			? () => copyLink(docRef(APP_NAME, resId, formatNav({ sheetId: s.sheet, range })))
			: undefined
	}

	// Ctrl+B/I/U, Ctrl+K, Ctrl+F/H: the grid claims the key (keyAction), the action happens here
	const onKeyDown = (e: React.KeyboardEvent) => {
		if (edit || !onSheet) return
		if (!(e.target as HTMLElement).classList.contains('calcillo-grid')) return
		const a = keyAction(e)
		if (a?.type === 'find') return setPanel('find', true) // viewers can find
		if (readOnly) return
		if (a?.type === 'format') toggleFormat(session, sheetId, onSheet, a.style)
		if (a?.type === 'link') linkOpener(onSheet)?.()
	}

	return (
		<div className="c-vbox flex-fill calcillo-workbook" onKeyDown={onKeyDown}>
			<Toolbar
				session={session}
				sheetId={sheetId}
				sel={onSheet}
				readOnly={readOnly}
				onUndo={() => history('undo')}
				onRedo={() => history('redo')}
				extra={
					<>
						<Button
							variant="ghost"
							size="sm"
							icon={<IcList />}
							aria-label={t('Named ranges')}
							pressed={panels.names}
							onClick={() => setPanel('names', !panels.names)}
						/>
						<Button
							variant="ghost"
							size="sm"
							icon={<IcAppearance />}
							aria-label={t('Conditional formatting')}
							pressed={panels.condFormat}
							onClick={() => setPanel('condFormat', !panels.condFormat)}
						/>
						<Button
							variant="ghost"
							size="sm"
							icon={<IcCheck />}
							aria-label={t('Data validation')}
							pressed={panels.validation}
							onClick={() => setPanel('validation', !panels.validation)}
						/>
						<Button
							variant="ghost"
							size="sm"
							icon={<IcPdf />}
							aria-label={t('Export to PDF')}
							onClick={openPdf}
						/>
					</>
				}
			/>
			<FormulaBar
				nameBox={nameBox}
				text={
					edit
						? edit.text
						: onSheet
							? cellText(session, sheetId, onSheet.active.r, onSheet.active.c)
							: ''
				}
				readOnly={readOnly}
				focusAt={edit?.src === 'bar' ? edit.focusAt : undefined}
				caret={edit?.src === 'bar' ? edit.caret : undefined}
				isName={isName}
				onFocus={barFocus}
				onChange={change}
				onCommit={commit}
				onCancel={cancel}
				onNameBox={(text) => {
					const r = resolveNameBox(session, text, sheetId)
					if (r) jumpTo(r)
					return !!r
				}}
			/>
			<div className="c-hbox flex-fill" style={{ minHeight: 0, alignItems: 'stretch' }}>
				<Grid
					ref={gridRef}
					session={session}
					sheetId={sheetId}
					darkMode={darkMode}
					readOnly={readOnly}
					onSheetChange={switchSheet}
					onSelect={setSel}
					onEdit={readOnly ? undefined : start}
					editing={!!edit}
					pointing={pointing}
					onPoint={point}
					onLeaveEdit={() => commit('none')}
					marks={marks}
					onContextMenu={openMenu}
					onDropdown={readOnly ? undefined : openList}
					onPastEnd={() =>
						showNotice({
							style: 'warning',
							message: N_(
								'This does not fit: the sheet cannot grow that much. Nothing was changed.'
							)
						})
					}
					zoom={zoom}
					onZoom={setZoom}
				>
					{edit && (
						<Editor
							text={edit.text}
							error={edit.error}
							focusAt={edit.src === 'cell' ? edit.focusAt : undefined}
							autoFocus={edit.src === 'cell'}
							caret={edit.src === 'cell' ? edit.caret : undefined}
							isName={isName}
							onFocus={cellFocus}
							onChange={change}
							onCommit={commit}
							onCancel={cancel}
						/>
					)}
				</Grid>
				<SidePanels
					open={panels}
					session={session}
					sheetId={sheetId}
					readOnly={readOnly}
					getSelection={getSelection}
					onJump={jumpTo}
					onJumpName={(r) => {
						pickedRef.current = pickView ? nameAt(session, r) : null
						jumpTo(r)
					}}
					onCopyLink={resId ? (nav) => copyLink(docRef(APP_NAME, resId, nav)) : undefined}
					onClose={(panel) => {
						setPanel(panel, false)
						gridRef.current?.focus()
					}}
				/>
			</div>
			<SheetTabs
				session={session}
				sheets={sheets}
				sheetId={sheetId}
				readOnly={readOnly}
				onSelect={switchSheet}
				status={
					<>
						{onSheet && (
							<StatusSum
								session={session}
								sheetId={sheetId}
								sel={onSheet}
								rev={rev}
							/>
						)}
						<ZoomControl zoom={zoom} onZoom={setZoom} />
					</>
				}
			/>
			{menu && (
				<ContextMenu
					items={GRID_MENUS[menu.zone]}
					// a peer's insert or delete moves the selection while the menu is open
					ctx={{ ...menu.ctx, sel: onSheet ?? menu.ctx.sel }}
					readOnly={readOnly}
					position={menu.pos}
					onClose={() => {
						setMenu(null)
						gridRef.current?.focus()
					}}
				/>
			)}
			{dialogs}
		</div>
	)
}

// vim: ts=4
