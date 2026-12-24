// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Render mode: answer the host's `embed:render.req` with SVG pages. The bus buffers requests
// that arrive before the handler and answers with whatever it returns (or the thrown error).

import { type EmbedRenderReqPayload, getAppBus } from '@cloudillo/core'

import { sheetGeometry } from '../layout/sheet-geometry'
import type { SheetSession } from '../session/session'
import { renderRangeSvg } from './svg'
import { naturalSize, rankOf, resolveEmbedNav } from './view'

/** Longest wait for the calculation */
const RENDER_CALC_MS = 10_000
/** Time left before the host's deadline to draw and answer */
const RENDER_DRAW_MS = 1000

export function renderEmbed(
	session: SheetSession,
	req: Pick<EmbedRenderReqPayload, 'nav' | 'page'>
): { pages: string[]; natural: { w: number; h: number } } {
	const target = resolveEmbedNav(session, req.nav)
	const rank = target && rankOf(session, target.range)
	const geom = target && sheetGeometry(session, target.range.sheet)
	if (!target || !rank || !geom) throw new Error(`View not found: ${req.nav ?? '(default)'}`)
	return {
		pages: renderRangeSvg(session, target.range, req.page),
		natural: naturalSize(geom, rank)
	}
}

/** `renderEmbed` once everything is calculated; throws when that takes too long */
export async function renderSettled(
	session: SheetSession,
	req: Pick<EmbedRenderReqPayload, 'nav' | 'page' | 'deadline'>
): Promise<ReturnType<typeof renderEmbed>> {
	const limit = Math.min(RENDER_CALC_MS, req.deadline - Date.now() - RENDER_DRAW_MS)
	let timer: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<never>((_, reject) => {
		const fail = () => reject(new Error('Calculation took too long'))
		timer = setTimeout(fail, Math.max(0, limit))
	})
	try {
		await Promise.race([session.settled(), timeout])
	} finally {
		clearTimeout(timer)
	}
	// disposed meanwhile: the rest will never be calculated
	if (session.calculating()) throw new Error('Closed before the calculation finished')
	return renderEmbed(session, req)
}

/** Registers the render handler; returns the unsubscribe */
export function registerRender(session: SheetSession): () => void {
	return getAppBus().onRenderRequest((req) => renderSettled(session, req))
}

// vim: ts=4
