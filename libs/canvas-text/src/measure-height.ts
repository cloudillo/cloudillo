// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The height rich text needs at a given width, as RichTextDisplay draws it.
 *
 * A measured height follows from the text and the loaded fonts, so it is only for display: never
 * store it in a document.
 */

import * as React from 'react'

import { deltaToLines } from './delta-parser'
import { resolveRunStyle } from './measure'
import { lineAttrs, resolvedToCSS, runText, textBlockCSS } from './text-css'
import type { BaseTextStyle, DeltaOp } from './types'

export interface MeasureTextOptions {
	padding?: number
	/** As for RichTextDisplay: a custom bullet is not as wide as the default one */
	bulletIconUrl?: string
}

/** Budget on the total key length, as each key holds a whole text: about 16 MB */
const CACHE_MAX_CHARS = 8_000_000
const cache = new Map<string, number>()
let cacheChars = 0

function clearCache(): void {
	cache.clear()
	cacheChars = 0
}

let revision = 0
const listeners = new Set<() => void>()

/** Forget every measurement, e.g. after a font arrived, and re-render useTextMeasureRev callers */
export function clearTextMeasurements(): void {
	clearCache()
	revision++
	for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener)
	return () => {
		listeners.delete(listener)
	}
}

/** Changes when earlier measurements are no longer valid; a dependency for memos that measure */
export function useTextMeasureRev(): number {
	return React.useSyncExternalStore(subscribe, () => revision)
}

let host: HTMLDivElement | undefined

function getHost(): HTMLDivElement | undefined {
	if (typeof document === 'undefined' || !document.body) return undefined
	if (!host) {
		host = document.createElement('div')
		Object.assign(host.style, {
			position: 'absolute',
			left: '-99999px',
			top: '0',
			visibility: 'hidden',
			pointerEvents: 'none'
		})
		// Absent in jsdom
		document.fonts?.addEventListener('loadingdone', clearTextMeasurements)
	}
	if (!host.isConnected) document.body.appendChild(host)
	return host
}

/**
 * Height in pixels, rounded up. 0 when it cannot be measured (no layout, no usable width), so
 * callers take `Math.max(stored, measured)`.
 */
export function measureRichTextHeight(
	delta: DeltaOp[],
	width: number,
	baseStyle: BaseTextStyle,
	{ padding = 0, bulletIconUrl }: MeasureTextOptions = {}
): number {
	if (!(width > 0 && Number.isFinite(width))) return 0

	const key = JSON.stringify([
		delta,
		width,
		padding,
		bulletIconUrl,
		baseStyle.fontFamily,
		baseStyle.fontSize,
		baseStyle.fontWeight,
		baseStyle.fontItalic,
		baseStyle.lineHeight,
		baseStyle.letterSpacing
	])
	const hit = cache.get(key)
	if (hit !== undefined) return hit

	const root = getHost()
	if (!root) return 0

	const block = document.createElement('div')
	Object.assign(block.style, textBlockCSS(baseStyle), {
		width: `${width}px`,
		padding: `${padding}px`,
		boxSizing: 'border-box'
	})
	if (bulletIconUrl) {
		block.className = 'custom-bullet'
		block.style.setProperty('--bullet-icon', bulletIconUrl)
	}

	for (const line of deltaToLines(delta)) {
		const lineEl = document.createElement('div')
		const { style, className, 'data-index': index } = lineAttrs(line, baseStyle)
		if (className) lineEl.className = className
		Object.assign(lineEl.style, style)
		if (index !== undefined) lineEl.dataset.index = String(index)
		for (const run of line.runs) {
			const span = document.createElement('span')
			Object.assign(span.style, resolvedToCSS(resolveRunStyle(run.style, baseStyle)))
			span.textContent = runText(run)
			lineEl.appendChild(span)
		}
		block.appendChild(lineEl)
	}

	root.replaceChildren(block)
	const height = Math.ceil(block.getBoundingClientRect().height)
	root.replaceChildren()

	if (height > 0) {
		// A key over the whole budget is still kept, or its text would be measured on every render
		if (cacheChars + key.length > CACHE_MAX_CHARS) clearCache()
		cache.set(key, height)
		cacheChars += key.length
	}
	return height
}

// vim: ts=4
