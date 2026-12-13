// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	EmptyState,
	LoadingSpinner,
	Tab,
	Table,
	TableCell,
	TableRow,
	Tabs,
	Text
} from '@cloudillo/react'
import type ExcelJS from 'exceljs'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

export const XLSX_MAX_ROWS = 2_000
export const XLSX_MAX_COLS = 200

interface Sheet {
	name: string
	columns: string[]
	rows: string[][]
	truncated: boolean
}

/** 1 → A, 27 → AA */
export function columnLetter(n: number): string {
	let s = ''
	for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s
	return s
}

// Cached values only (`cell.text`): formulas are not evaluated, merges are ignored.
export function readSheet(ws: ExcelJS.Worksheet): Sheet {
	const rowCount = Math.min(ws.rowCount, XLSX_MAX_ROWS)
	const colCount = Math.min(ws.columnCount, XLSX_MAX_COLS)
	const rows: string[][] = []
	for (let r = 1; r <= rowCount; r++) {
		const row = ws.getRow(r)
		const cells = [String(r)]
		for (let c = 1; c <= colCount; c++) cells.push(row.getCell(c).text)
		rows.push(cells)
	}
	const columns = ['#']
	for (let c = 1; c <= colCount; c++) columns.push(columnLetter(c))
	return {
		name: ws.name,
		columns,
		rows,
		truncated: ws.rowCount > XLSX_MAX_ROWS || ws.columnCount > XLSX_MAX_COLS
	}
}

export function XlsxView({ data }: { data: ArrayBuffer }) {
	const { t } = useTranslation()
	const [sheets, setSheets] = React.useState<Sheet[] | 'error' | undefined>()
	const [active, setActive] = React.useState('0')

	React.useEffect(() => {
		let cancelled = false
		setSheets(undefined)
		setActive('0')
		;(async () => {
			try {
				// Lazy chunk; esbuild (platform: browser) resolves exceljs's `browser` build.
				// It parses hostile input: contained only by the opaque sandbox (pinned version).
				const { default: Excel } = await import('exceljs')
				const workbook = new Excel.Workbook()
				// No inflate cap (accepted): a crafted xlsx/docx can exhaust the sandboxed
				// frame's memory. Download is capped at MAX_FILE_PREVIEW_BYTES; ZIP is left to JSZip.
				await workbook.xlsx.load(data as unknown as ExcelJS.Buffer)
				const visible = workbook.worksheets.filter((ws) => ws.state === 'visible')
				if (!cancelled) setSheets(visible.map(readSheet))
			} catch {
				if (!cancelled) setSheets('error')
			}
		})()
		return () => {
			cancelled = true
		}
	}, [data])

	if (!sheets) return <LoadingSpinner fill label={t('Rendering spreadsheet…')} />
	if (sheets === 'error') {
		return (
			<EmptyState fill color="error" title={t('This spreadsheet could not be displayed')} />
		)
	}
	if (!sheets.length) return <EmptyState fill title={t('This spreadsheet is empty')} />

	const sheet = sheets[Number(active)] ?? sheets[0]

	return (
		<div className="c-vbox flex-fill viewillo-xlsx">
			{sheets.length > 1 && (
				<Tabs className="viewillo-sheet-tabs" wrap value={active} onTabChange={setActive}>
					{sheets.map((s, i) => (
						<Tab key={s.name} value={String(i)}>
							{s.name}
						</Tab>
					))}
				</Tabs>
			)}
			<div className="viewillo-scroll flex-fill p-2">
				{sheet.truncated && (
					<Text size="sm" color="warning">
						{t('Preview truncated — download the file to see all of it')}
					</Text>
				)}
				<Table columns={sheet.columns} variant="compact" aria-label={sheet.name}>
					{sheet.rows.map((row) => (
						<TableRow key={row[0]}>
							{row.map((cell, c) => (
								<TableCell key={sheet.columns[c]}>{cell}</TableCell>
							))}
						</TableRow>
					))}
				</Table>
			</div>
		</div>
	)
}

// vim: ts=4
