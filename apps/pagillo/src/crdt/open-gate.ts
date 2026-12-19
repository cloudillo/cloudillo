// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** What this build may write into a publication when it opens it. */

import { getAppBus } from '@cloudillo/core'
import { checkDocSchema, stampDocSchema } from '@cloudillo/crdt'
import * as React from 'react'
import type * as Y from 'yjs'

import { type LayoutState, newerEngine } from '../layout/useLayout'
import { PAGILLO_MIN_SCHEMA, PAGILLO_SCHEMA } from '../schema'
import { NORMALIZE_ORIGIN, registerNormalizer } from './normalize'
import type { YPagilloDocument } from './stored-types'

/** Whether the schema and the layout engine of a synced document allow this build to write it */
function mayWriteDoc(doc: YPagilloDocument): boolean {
	return !newerEngine(doc) && checkDocSchema(doc.m, PAGILLO_SCHEMA, PAGILLO_MIN_SCHEMA) === 'rw'
}

/** The on-open migration. Call it only when the document may be written. */
function normalizeAndStamp(yDoc: Y.Doc, doc: YPagilloDocument, normalizer: { run(): void }): void {
	normalizer.run()
	yDoc.transact(() => stampDocSchema(doc.m, PAGILLO_SCHEMA), NORMALIZE_ORIGIN)
}

export interface OpenNormalizerOptions {
	yDoc: Y.Doc
	doc: YPagilloDocument
	synced: boolean
	writer: boolean
	readOnlyReason: LayoutState['readOnlyReason']
}

/** Keeps the stories of an open document normalised; whether the on-open migration has run */
export function useOpenNormalizer({
	yDoc,
	doc,
	synced,
	writer,
	readOnlyReason
}: OpenNormalizerOptions): boolean {
	// Story normaliser (bids): writers only, and never while an older engine is read-only.
	const canNormalize = React.useRef(false)
	canNormalize.current = writer && !readOnlyReason
	// `readOnlyReason` lands a render after sync: re-check both gates synchronously.
	const mayNormalize = () => canNormalize.current && mayWriteDoc(doc)
	const normalizer = React.useRef<{ run(): void } | undefined>(undefined)
	React.useEffect(() => {
		if (!synced) return
		const n = registerNormalizer(yDoc, doc, mayNormalize)
		normalizer.current = n
		return () => {
			n.dispose()
			normalizer.current = undefined
		}
	}, [yDoc, doc, synced])
	const [normalizedOnce, setNormalizedOnce] = React.useState(false)
	React.useEffect(() => {
		// First write access, access upgrade or skew cleared: fix whatever piled up meanwhile.
		// `run` is a silent no-op when `mayNormalize` is false, so nothing is stamped then.
		if (!normalizer.current || !mayNormalize()) return
		normalizeAndStamp(yDoc, doc, normalizer.current)
		setNormalizedOnce(true)
	}, [writer, readOnlyReason])

	const migrateMode = getAppBus().embedMode === 'migrate'
	React.useEffect(() => {
		// Never normalized here, so `useMigrateMode` would wait forever
		if (migrateMode && synced && newerEngine(doc)) {
			getAppBus().answerMigrate({ ok: false, error: 'newer layout engine' })
		}
	}, [synced, migrateMode, doc])
	return normalizedOnce
}

// vim: ts=4
