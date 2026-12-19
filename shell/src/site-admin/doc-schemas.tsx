// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type DocSchemaCount, errorMessage } from '@cloudillo/core'
import {
	Alert,
	Badge,
	EmptyState,
	LoadingSpinner,
	Panel,
	Table,
	TableCell,
	TableRow,
	useApi,
	VBox
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { contentTypeLabel } from '../apps/files/utils.js'

interface SchemaRow extends DocSchemaCount {
	/** Documents the server has not read yet: their `docSchema` means nothing */
	unread?: boolean
}

/** Shows the documents of a row the server has not read yet as a row of their own */
export function splitUnread(row: DocSchemaCount): SchemaRow[] {
	const { unreadCount = 0 } = row
	if (!unreadCount) return [row]
	const unread = { ...row, count: unreadCount, unread: true }
	const read = row.count - unreadCount
	return read > 0 ? [{ ...row, count: read }, unread] : [unread]
}

function SchemaStatusBadge({ row }: { row: SchemaRow }) {
	const { t } = useTranslation()
	if (row.unread) return <Badge>{t('Not read yet')}</Badge>
	if (row.minDocSchema !== undefined && row.docSchema < row.minDocSchema)
		return <Badge color="error">{t('Below floor')}</Badge>
	if (row.currentDocSchema === undefined) return null
	if (row.docSchema < row.currentDocSchema) return <Badge color="warning">{t('Outdated')}</Badge>
	return <Badge color="success">{t('Up to date')}</Badge>
}

export function DocSchemas() {
	const { t } = useTranslation()
	const { api } = useApi()
	const [rows, setRows] = React.useState<DocSchemaCount[] | undefined>()
	const [error, setError] = React.useState<string | undefined>()

	React.useEffect(() => {
		if (!api) return
		let live = true
		api.admin
			.docSchemaCounts()
			.then((res) => {
				if (!live) return
				setRows(res)
				setError(undefined)
			})
			.catch((err) => {
				console.error('Failed to load document formats:', err)
				if (live) setError(errorMessage(err))
			})
		return () => {
			live = false
		}
	}, [api])

	if (!rows && !error) return <LoadingSpinner className="auto-bg" />

	return (
		<VBox gap={3}>
			{error && <Alert color="error">{error}</Alert>}

			{rows && (
				<Panel title={t('Document formats')}>
					{!rows.length ? (
						<EmptyState title={t('No documents yet')} />
					) : (
						<Table
							stack
							aria-label={t('Document formats')}
							columns={[
								t('Document type'),
								t('Format version'),
								t('Current version'),
								t('Documents'),
								t('Status')
							]}
						>
							{rows.flatMap(splitUnread).map((row) => (
								<TableRow
									key={`${row.contentType} ${row.unread ? 'unread' : row.docSchema}`}
								>
									<TableCell>
										{contentTypeLabel(t, row.contentType) ?? row.contentType}
									</TableCell>
									<TableCell>{row.unread ? '—' : row.docSchema}</TableCell>
									<TableCell>{row.currentDocSchema ?? '—'}</TableCell>
									<TableCell>{row.count}</TableCell>
									<TableCell>
										<SchemaStatusBadge row={row} />
									</TableCell>
								</TableRow>
							))}
						</Table>
					)}
				</Panel>
			)}
		</VBox>
	)
}

// vim: ts=4
