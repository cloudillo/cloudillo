// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// *Export to PDF*: scope (current sheet, whole workbook, a multi-cell selection or a named
// range), paper, orientation, fit width and repeated first row.

import {
	ActionBar,
	Button,
	Checkbox,
	Dialog,
	Field,
	NativeSelect,
	RadioGroup,
	useToast
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { getSheet, readNames } from '../crdt/doc'
import { formatNav } from '../embed/nav'
import { MAX_RENDER_CELLS, RangeTooLargeError } from '../embed/svg'
import { resolveEmbedNav, shownRange, usedRange } from '../embed/view'
import { type SheetRange, toIdRange } from '../grid/sheet-range'
import { exportRangePdf, type PdfOrientation, type PdfPaper } from '../io/pdf'
import type { SheetId } from '../model/ids'
import type { IdRange } from '../model/range'
import type { SheetSession } from '../session/session'

export interface PdfExportDialogProps {
	session: SheetSession
	/** Active sheet */
	sheetId: SheetId
	/** Current selection (`openEnds`) when the dialog was opened, if any */
	selection: SheetRange | null
	onClose(): void
}

/** Scope select value: 'sheet', 'workbook', 'selection' or a `name:<id>` nav */
type Scope = string

export function PdfExportDialog({ session, sheetId, selection, onClose }: PdfExportDialogProps) {
	const { t } = useTranslation()
	const toast = useToast()
	const names = React.useMemo(
		() =>
			[...readNames(session.yDoc)]
				.map(([id, nr]) => ({ id, name: nr.name }))
				.sort((a, b) => a.name.localeCompare(b.name)),
		[session]
	)
	// a single cell (just the cursor) is no selection; one wholly in the virtual tail has no ids
	const selRange = React.useMemo(() => {
		const r = selection?.range
		if (!selection || !r || (r.r0 === r.r1 && r.c0 === r.c1)) return null
		const range = toIdRange(session, selection)
		return range && shownRange(session, range)
	}, [session, selection])
	const [scope, setScope] = React.useState<Scope>(() => (selRange ? 'selection' : 'sheet'))
	const [paper, setPaper] = React.useState<PdfPaper>('a4')
	const [orientation, setOrientation] = React.useState<PdfOrientation>('portrait')
	const [fitWidth, setFitWidth] = React.useState(true)
	const [repeatHead, setRepeatHead] = React.useState(false)
	const [busy, setBusy] = React.useState(false)

	const sheetName = (id: SheetId) => getSheet(session.yDoc, id)?.name ?? ''
	function resolveScope(): { ranges: IdRange[]; fileName: string } | null {
		if (scope === 'workbook') {
			const ranges = session
				.sheetIds()
				.filter((id) => getSheet(session.yDoc, id)?.cells.size)
				.map((id) => usedRange(session, id))
				.filter((r): r is IdRange => !!r)
			return ranges.length ? { ranges, fileName: '' } : null
		}
		if (scope === 'sheet') {
			const range = usedRange(session, sheetId)
			return range ? { ranges: [range], fileName: sheetName(sheetId) } : null
		}
		if (scope === 'selection') {
			return selRange ? { ranges: [selRange], fileName: sheetName(selRange.sheet) } : null
		}
		const target = resolveEmbedNav(session, scope)
		return target ? { ranges: [target.range], fileName: target.name ?? '' } : null
	}

	async function submit() {
		const target = resolveScope()
		if (!target) {
			toast.error(t('The selected range no longer exists'))
			return
		}
		setBusy(true)
		try {
			await exportRangePdf(session, { ...target, paper, orientation, fitWidth, repeatHead })
			onClose()
		} catch (err) {
			if (err instanceof RangeTooLargeError) {
				toast.error(
					t('The range is too large for PDF export (limit: {{limit}} cells)', {
						limit: MAX_RENDER_CELLS.toLocaleString()
					})
				)
			} else {
				console.error('PDF export failed', err)
				toast.error(t('PDF export failed'))
			}
		} finally {
			setBusy(false)
		}
	}

	return (
		<Dialog
			open
			title={t('Export to PDF')}
			size="sm"
			dismissable={!busy}
			onClose={onClose}
			onSubmit={submit}
			footer={
				<ActionBar>
					<Button onClick={onClose} disabled={busy}>
						{t('Cancel')}
					</Button>
					<Button type="submit" color="primary" disabled={busy || !scope}>
						{busy ? t('Exporting…') : t('Export')}
					</Button>
				</ActionBar>
			}
		>
			<div className="c-vbox g-2">
				<Field label={t('Range')}>
					<NativeSelect value={scope} onChange={(e) => setScope(e.target.value)}>
						<option value="sheet">{t('Current sheet')}</option>
						<option value="workbook">{t('Whole workbook')}</option>
						{selRange && <option value="selection">{t('Current selection')}</option>}
						{names.map((nm) => (
							<option key={nm.id} value={formatNav({ nameId: nm.id })}>
								{nm.name}
							</option>
						))}
					</NativeSelect>
				</Field>
				<Field label={t('Paper')}>
					<NativeSelect
						value={paper}
						onChange={(e) => setPaper(e.target.value as PdfPaper)}
					>
						<option value="a4">A4</option>
						<option value="letter">{t('Letter')}</option>
					</NativeSelect>
				</Field>
				<Field label={t('Orientation')}>
					<RadioGroup<PdfOrientation>
						orientation="horizontal"
						value={orientation}
						onChange={setOrientation}
						options={[
							{ value: 'portrait', label: t('Portrait') },
							{ value: 'landscape', label: t('Landscape') }
						]}
					/>
				</Field>
				<Checkbox
					label={t('Fit to page width')}
					checked={fitWidth}
					onChange={(e) => setFitWidth(e.target.checked)}
				/>
				<Checkbox
					label={t('Repeat first row')}
					checked={repeatHead}
					onChange={(e) => setRepeatHead(e.target.checked)}
				/>
			</div>
		</Dialog>
	)
}

// vim: ts=4
