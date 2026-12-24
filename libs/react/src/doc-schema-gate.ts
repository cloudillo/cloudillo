// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getAppBus } from '@cloudillo/core'
import { checkDocSchema, docSchemaCapReason, finishMigrate } from '@cloudillo/crdt'
import * as React from 'react'
import type * as Y from 'yjs'

import type { useCloudilloEditor } from './hooks.js'

type Editor = ReturnType<typeof useCloudilloEditor>

/**
 * Lock a Yjs document read-only while its schema is unknown (not yet synced), newer than
 * `supported` or older than `min`, or while the server converts the document. The returned
 * editor reports `access: 'read'`; once synced and out of range, the bus is also capped to
 * `'comment'` so the doc bar, comments and every other `getAppBus().access` reader agree —
 * comments live in RTDB and never rewrite the document.
 */
export function useDocSchemaGate(
	editor: Editor,
	m: Y.Map<unknown>,
	supported: number,
	min = 0
): Editor {
	const subscribe = React.useCallback(
		(cb: () => void) => {
			m.observe(cb)
			return () => m.unobserve(cb)
		},
		[m]
	)
	const schema = React.useSyncExternalStore(subscribe, () => checkDocSchema(m, supported, min))
	const ro = !editor.synced || editor.converting || schema !== 'rw'
	// The bus cap drives the doc bar's read-only badge, so it waits for the sync: an
	// unsynced doc is read-only too, but showing that badge on every open would be a lie.
	const capReason = editor.synced ? docSchemaCapReason(schema) : undefined

	React.useEffect(() => {
		if (!capReason) return
		getAppBus().capAccess('comment', capReason)
		return () => getAppBus().capAccess(undefined)
	}, [capReason])

	return React.useMemo(() => (ro ? { ...editor, access: 'read' as const } : editor), [editor, ro])
}

/**
 * Headless migration (`embedMode === 'migrate'`): once the document is synced and the app's
 * on-open migration has run (`ready`), report the result to the shell, once. A document outside
 * this app's range is never migrated, and one that could not be opened never syncs: both fail at
 * once. A no-op in every other mode. Call it after `useDocSchemaGate`, whose cap it reads.
 */
export function useMigrateMode(editor: Editor, ready: boolean, m: Y.Map<unknown>): void {
	const done = React.useRef(false)
	const { provider, synced, error } = editor

	React.useEffect(() => {
		const bus = getAppBus()
		if (done.current || bus.embedMode !== 'migrate') return
		if (error) {
			done.current = true
			const text = `open failed: ${error.code} ${error.reason ?? ''}`.trim()
			bus.answerMigrate({ ok: false, error: text })
			return
		}
		if (!synced) return
		if (bus.accessCapReason) {
			done.current = true
			bus.answerMigrate({ ok: false, error: `unsupported schema: ${bus.accessCapReason}` })
			return
		}
		if (!ready) return
		done.current = true
		void finishMigrate(provider, m)
	}, [provider, synced, error, ready, m])
}

// vim: ts=4
