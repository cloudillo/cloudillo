// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The dialogs of the workbook that work on its cells (link, sort, PDF export), and the list of
// values a validation rule allows.

import { Menu, MenuItem } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { getSheet, numFmtAt, readLink } from '../crdt/doc'
import { removeHyperlink, setHyperlink } from '../crdt/mutations'
import type { GridHandle } from '../grid/Grid'
import { currentRange, type Selection } from '../grid/selection'
import type { SheetRange } from '../grid/sheet-range'
import { movedRank, type RankMap } from '../model/axis'
import { type ColId, cellKey, type RowId, type SheetId } from '../model/ids'
import type { Hyperlink } from '../model/records'
import type { SheetSession } from '../session/session'
import { userStep } from '../session/user-step'
import { itemInput, listItems, ruleAt } from '../session/validate'
import { HyperlinkDialog } from './HyperlinkDialog'
import { activeCell } from './menus'
import { PdfExportDialog } from './PdfExportDialog'
import { SortDialog } from './SortDialog'
import { type SortKey, sortRows } from './sort'
import { useNotice } from './useNotice'

export interface SheetDialogsOptions {
	session: SheetSession
	sheetId: SheetId
	readOnly: boolean
	/** The live selection */
	selRef: React.RefObject<Selection | undefined>
	gridRef: React.RefObject<GridHandle | null>
	getSelection(): SheetRange | null
}

export function useSheetDialogs({
	session,
	sheetId,
	readOnly,
	selRef,
	gridRef,
	getSelection
}: SheetDialogsOptions) {
	const { t } = useTranslation()
	const showNotice = useNotice()
	/** Hyperlink dialog target */
	const [linkCell, setLinkCell] = React.useState<{ row: RowId; col: ColId } | null>(null)
	/** Sort dialog: the selection it was opened on, and the columns its keys count in */
	const [sort, setSort] = React.useState<{ sel: Selection; cols: RankMap<ColId> } | null>(null)
	/** PDF export dialog, open with the selection it was opened on */
	const [pdf, setPdf] = React.useState<{ sel: SheetRange | null } | null>(null)
	/** Validation list of a cell, kept by ids so a peer's insert can't move the pick */
	const [list, setList] = React.useState<{
		row: RowId
		col: ColId
		pos: { x: number; y: number }
		items: string[]
	} | null>(null)
	// the list and the sort do not follow a sheet switch
	React.useEffect(() => {
		setList(null)
		setSort(null)
	}, [sheetId])
	// nothing may write once the document turns read-only
	React.useEffect(() => {
		if (!readOnly) return
		setList(null)
		setLinkCell(null)
		setSort(null)
	}, [readOnly])

	const openSort = () => {
		const cols = session.axis(sheetId)?.cols
		if (cols && selRef.current) setSort({ sel: selRef.current, cols })
	}
	/** Sorts the current selection: a peer may have moved its rows and columns since the opening */
	const applySort = (keys: SortKey[], header: boolean) => {
		const now = session.axis(sheetId)?.cols
		const s = selRef.current
		if (sort && now && s?.sheet === sheetId && !readOnly) {
			const live = keys
				.map((k) => ({ ...k, col: movedRank(sort.cols, now, k.col) }))
				.filter((k) => k.col >= 0)
			showNotice(sortRows(session, sheetId, s, currentRange(s), live, header))
		}
		setSort(null)
		gridRef.current?.focus()
	}
	const openList = (cell: { r: number; c: number }, pos: { x: number; y: number }) => {
		const axis = session.axis(sheetId)
		const row = axis?.rows.idAt(cell.r)
		const col = axis?.cols.idAt(cell.c)
		if (!row || !col) return
		const rule = ruleAt(session, sheetId, row, col)
		const items = rule && listItems(session, sheetId, row, col, rule)
		if (items?.length) setList({ row, col, pos, items })
	}
	const pickItem = (row: RowId, col: ColId, item: string) => {
		if (readOnly) return
		const text = itemInput(item, numFmtAt(session.yDoc, sheetId, row, col))
		const res = userStep(session, sheetId, selRef.current ?? null, () =>
			session.commitInput(sheetId, row, col, text, { validate: true })
		)
		showNotice(res?.notice)
	}
	/** Opens the hyperlink dialog on the active cell; undefined for a virtual-tail cell (no ids) */
	function linkOpener(s: Selection) {
		const cell = activeCell(session, sheetId, s)
		return cell && (() => setLinkCell(cell))
	}
	const saveLink = (link: Hyperlink | null) => {
		if (linkCell && !readOnly) {
			const { row, col } = linkCell
			userStep(session, sheetId, selRef.current ?? null, () => {
				if (link) setHyperlink(session.yDoc, sheetId, row, col, link)
				else removeHyperlink(session.yDoc, sheetId, row, col)
			})
		}
		setLinkCell(null)
		gridRef.current?.focus()
	}

	const openPdf = () => setPdf({ sel: getSelection() })

	const linkSheet = linkCell && getSheet(session.yDoc, sheetId)

	const dialogs = (
		<>
			{linkCell && (
				<HyperlinkDialog
					link={
						linkSheet
							? readLink(linkSheet, cellKey(linkCell.row, linkCell.col))
							: undefined
					}
					onSave={saveLink}
					onClose={() => {
						setLinkCell(null)
						gridRef.current?.focus()
					}}
				/>
			)}
			{sort && (
				<SortDialog
					range={currentRange(sort.sel)}
					onSort={applySort}
					onClose={() => {
						setSort(null)
						gridRef.current?.focus()
					}}
				/>
			)}
			{pdf && (
				<PdfExportDialog
					session={session}
					sheetId={sheetId}
					selection={pdf.sel}
					onClose={() => {
						setPdf(null)
						gridRef.current?.focus()
					}}
				/>
			)}
			{/* not <ContextMenu>: it translates its labels, and these are document text */}
			{list && (
				<Menu
					position={list.pos}
					aria-label={t('Allowed values')}
					style={{ maxHeight: '16rem', overflowY: 'auto' }}
					onClose={() => {
						setList(null)
						gridRef.current?.focus()
					}}
				>
					{list.items.map((item) => (
						<MenuItem
							key={item}
							label={item}
							onClick={() => pickItem(list.row, list.col, item)}
						/>
					))}
				</Menu>
			)}
		</>
	)
	return { linkOpener, openSort, openPdf, openList, dialogs }
}

// vim: ts=4
