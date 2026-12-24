// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Which document the UI shows: the real one, or, while that is still in the old layout, an
// in-memory conversion that follows it.

import * as React from 'react'
import * as Y from 'yjs'

import { isLegacy } from '../crdt/open'
import { checkConversion } from '../io/legacy-check'
import { convertLegacy } from '../io/legacy-v1'

export interface DocView {
	/** Undefined on `error` */
	doc?: Y.Doc
	/** The source is still in the old layout: `doc`, if any, is a scratch copy, so read-only */
	legacy: boolean
	/** What the conversion lost, in English (i18n keys); only when `legacy` */
	warnings?: string[]
	/** The conversion failed */
	error?: Error
}

export interface ViewDoc {
	current(): DocView
	dispose(): void
}

export interface ViewDocOptions {
	locale: string
	/** Rebuild the scratch copy this long after the last change of the source (ms) */
	delay?: number
}

/**
 * Track a synced document. Never writes to it. `onChange` is called when `current()` changes,
 * never before this returns.
 */
export function createViewDoc(
	yDoc: Y.Doc,
	m: Y.Map<unknown>,
	{ locale, delay = 500 }: ViewDocOptions,
	onChange: () => void
): ViewDoc {
	let scratch: Y.Doc | undefined
	let timer: ReturnType<typeof setTimeout> | undefined
	let warned = false

	const convert = (): DocView => {
		scratch?.destroy()
		scratch = new Y.Doc()
		try {
			const { warnings } = convertLegacy(yDoc, scratch, locale)
			if (!warned) {
				for (const w of warnings) console.warn('[Upgrade]', w)
				// Only logged here: `convertDocument` runs the check that stops an upgrade
				for (const f of checkConversion(yDoc, scratch, warnings)) {
					console.error('[Upgrade] check:', f)
				}
			}
			warned = true
			return { doc: scratch, legacy: true, warnings }
		} catch (err) {
			console.error('[Upgrade] conversion failed:', err)
			return { legacy: true, error: err instanceof Error ? err : new Error(String(err)) }
		}
	}
	const read = (): DocView => {
		if (!isLegacy(yDoc, m)) {
			scratch?.destroy()
			scratch = undefined
			return { doc: yDoc, legacy: false }
		}
		return convert()
	}

	let view = read()
	const refresh = () => {
		view = read()
		onChange()
	}
	const onUpdate = () => {
		const legacy = isLegacy(yDoc, m)
		// the usual case: an edit of a document in the current layout
		if (!legacy && !view.legacy) return
		clearTimeout(timer)
		if (!legacy) refresh()
		else timer = setTimeout(refresh, delay)
	}
	yDoc.on('update', onUpdate)

	return {
		current: () => view,
		dispose: () => {
			clearTimeout(timer)
			yDoc.off('update', onUpdate)
			scratch?.destroy()
			scratch = undefined
		}
	}
}

const NOT_READY: DocView = { legacy: false }

/** `createViewDoc` as a hook; no `doc` until `synced` */
export function useViewDoc(
	yDoc: Y.Doc,
	m: Y.Map<unknown>,
	synced: boolean,
	locale: string
): DocView {
	const [view, setView] = React.useState(NOT_READY)
	React.useEffect(() => {
		if (!synced) return
		const v = createViewDoc(yDoc, m, { locale }, () => setView(v.current()))
		setView(v.current())
		return () => {
			v.dispose()
			setView(NOT_READY)
		}
	}, [yDoc, m, synced, locale])
	return view
}

// vim: ts=4
