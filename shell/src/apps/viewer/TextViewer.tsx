// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { readCapped } from '@cloudillo/core'
import {
	Button,
	CodeBlock,
	EmptyState,
	ImmersiveOverlay,
	LoadingSpinner,
	Table,
	TableCell,
	TableRow,
	Text,
	VBox
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

/** The text preview reads at most this many bytes of the file. */
const TEXT_PREVIEW_BYTES = 2 * 1024 * 1024
/** The CSV preview shows at most this many rows (header included). */
const CSV_PREVIEW_ROWS = 10_000

/**
 * Quote-aware CSV/TSV split: `"…""…"` quoting, CRLF/LF line ends, at most `maxRows` rows.
 * Returns the rows and whether the row cap cut the input short.
 */
export function parseCsv(
	text: string,
	delimiter: string,
	maxRows = CSV_PREVIEW_ROWS
): { rows: string[][]; truncated: boolean } {
	const rows: string[][] = []
	let row: string[] = []
	let cell = ''
	let quoted = false
	let i = 0
	while (i < text.length) {
		const ch = text[i]
		if (quoted) {
			if (ch === '"') {
				if (text[i + 1] === '"') {
					cell += '"'
					i++
				} else quoted = false
			} else cell += ch
		} else if (ch === '"' && cell === '') {
			quoted = true
		} else if (ch === delimiter) {
			row.push(cell)
			cell = ''
		} else if (ch === '\n' || ch === '\r') {
			if (ch === '\r' && text[i + 1] === '\n') i++
			row.push(cell)
			rows.push(row)
			row = []
			cell = ''
			if (rows.length >= maxRows) return { rows, truncated: i + 1 < text.length }
		} else cell += ch
		i++
	}
	if (cell !== '' || row.length) {
		row.push(cell)
		rows.push(row)
	}
	return { rows, truncated: false }
}

interface TextViewerProps {
	url: string
	fileName: string
	/** CSV/TSV mode: render a table instead of the raw text */
	csv?: boolean
	onBack: () => void
	/** The overlay toolbar, built by MediaViewer */
	controls: React.ReactNode
}

interface Loaded {
	text: string
	/** The byte cap cut the file short */
	truncated: boolean
}

export function TextViewer({ url, fileName, csv, onBack, controls }: TextViewerProps) {
	const { t } = useTranslation()
	const [loaded, setLoaded] = React.useState<Loaded | undefined>()
	const [error, setError] = React.useState<string | undefined>()
	// A language change must not re-download the file
	const tRef = React.useRef(t)
	tRef.current = t

	React.useEffect(
		function loadText() {
			// Aborting cancels the body stream too, so `readCapped` stops
			const ctrl = new AbortController()
			setLoaded(undefined)
			setError(undefined)
			;(async function () {
				try {
					const res = await fetch(url, {
						headers: { Range: `bytes=0-${TEXT_PREVIEW_BYTES - 1}` },
						signal: ctrl.signal
					})
					// 416: the range starts past the end of an empty file
					if (res.status === 416) {
						if (!ctrl.signal.aborted) setLoaded({ text: '', truncated: false })
						return
					}
					// 206 when the server honours the range, 200 (whole file) when it does not
					if (res.status !== 200 && res.status !== 206) {
						throw new Error(`HTTP ${res.status}`)
					}
					// A 200 is cut at the cap instead of downloading the whole file
					const { bytes: buf, truncated: cut } = await readCapped(res, TEXT_PREVIEW_BYTES)
					const total = Number(res.headers.get('Content-Range')?.split('/')[1])
					const truncated =
						cut ||
						(res.status === 206 &&
							(Number.isFinite(total)
								? total > TEXT_PREVIEW_BYTES
								: buf.length >= TEXT_PREVIEW_BYTES))
					// Only a cap-cut read holds back (`stream: true`) a multi-byte character split by
					// the cap instead of emitting U+FFFD for it; a complete file keeps its tail
					const text = new TextDecoder('utf-8').decode(buf, { stream: truncated })
					if (!ctrl.signal.aborted) setLoaded({ text, truncated })
				} catch (err) {
					if (!ctrl.signal.aborted) {
						console.error('[TextViewer] Failed to load file:', err)
						setError(tRef.current('Failed to load file'))
					}
				}
			})()
			return () => ctrl.abort()
		},
		[url]
	)

	const table = React.useMemo(() => {
		if (!csv || !loaded) return undefined
		const delimiter = /\.tsv$/i.test(fileName) ? '\t' : guessDelimiter(loaded.text)
		const { rows, truncated } = parseCsv(loaded.text, delimiter)
		// `Table` keys its headers by label: blank or repeated labels get their column number
		const seen = new Set<string>()
		const columns = (rows[0] ?? []).map((col, i) => {
			const label = col.trim() && !seen.has(col) ? col : `${col.trim() || '#'} (${i + 1})`
			seen.add(label)
			return label
		})
		return { columns, body: rows.slice(1), truncated }
	}, [csv, loaded, fileName])

	const truncated = !!loaded?.truncated || !!table?.truncated

	return (
		<ImmersiveOverlay open onClose={onBack} aria-label={fileName} controls={controls}>
			{error ? (
				<EmptyState
					inverse
					color="error"
					title={error}
					actions={<Button onClick={onBack}>{t('Go back')}</Button>}
				/>
			) : !loaded ? (
				<LoadingSpinner size="lg" inverse label={t('Loading...')} />
			) : (
				<VBox
					className="w-100 h-100 overflow-auto p-3 g-2"
					// Plain text reads at a page width; a CSV table keeps the full width
					style={table ? undefined : { maxWidth: '100ch', marginInline: 'auto' }}
				>
					{truncated && (
						<Text size="sm" color="warning">
							{t('Preview truncated — download the file to see all of it')}
						</Text>
					)}
					{table ? (
						<Table columns={table.columns} variant="compact" aria-label={fileName}>
							{table.body.map((row, r) => (
								<TableRow key={r}>
									{row.map((cell, c) => (
										<TableCell key={c}>{cell}</TableCell>
									))}
								</TableRow>
							))}
						</Table>
					) : (
						<CodeBlock copyable>{loaded.text}</CodeBlock>
					)}
				</VBox>
			)}
		</ImmersiveOverlay>
	)
}

/** `text/csv` files are not always comma-separated: pick tab or semicolon if the header uses it. */
export function guessDelimiter(text: string): string {
	const header = text.slice(0, text.search(/\r?\n|$/))
	const count = (d: string) => header.split(d).length
	return [',', '\t', ';'].reduce((a, b) => (count(b) > count(a) ? b : a))
}

// vim: ts=4
