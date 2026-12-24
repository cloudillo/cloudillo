// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Status-bar aggregate of the selection's current range: Sum · Avg · Count over its numbers.

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { formatValue } from '../format/numfmt'
import type { Selection } from '../grid/selection'
import { currentRange } from '../grid/selection'
import type { SheetId } from '../model/ids'
import type { SheetSession } from '../session/session'
import { rangeStats } from './hints'

export const StatusSum = React.memo(function StatusSum({
	session,
	sheetId,
	sel
}: {
	session: SheetSession
	sheetId: SheetId
	sel: Selection
	/** Bumped on document changes: only forces a re-render, as the other props stay the same */
	rev: number
}) {
	const { t } = useTranslation()
	const range = currentRange(sel)
	if (session.calculating()) {
		// a single cell has no sum, and every edit calculates for a moment: do not flash there
		if (range.r0 === range.r1 && range.c0 === range.c1) return null
		return <span className="calcillo-status-sum">{t('Calculating…')}</span>
	}
	const stats = rangeStats(session, sheetId, range)
	if (stats && stats.count < 2) return null
	const axis = session.axis(sheetId)
	const row = axis?.rows.idAt(sel.active.r)
	const col = axis?.cols.idAt(sel.active.c)
	const pattern = (row && col && session.display(sheetId, row, col).style.numFmt) || 'General'
	const locale = session.locale()
	const fmt = (n: number) => {
		try {
			return formatValue(pattern, n, locale)
		} catch {
			return formatValue('General', n, locale)
		}
	}
	// a plain span, not <output>: announcing on every selection move would drown the grid's own announcements
	return (
		<span className="calcillo-status-sum">
			{stats
				? `${t('Sum')}: ${fmt(stats.sum)} · ${t('Avg')}: ${fmt(stats.sum / stats.count)} · ${t('Count')}: ${stats.count}`
				: '—'}
		</span>
	)
})

// vim: ts=4
