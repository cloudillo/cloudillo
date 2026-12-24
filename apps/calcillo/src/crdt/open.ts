// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** What opening a synced document may write into it: the only load-time writes of the app. */

import { checkDocSchema, needsSwap, stampDocSchema } from '@cloudillo/crdt'
import type * as Y from 'yjs'

import { hasLegacy } from '../io/legacy-v1'
import { CALCILLO_MIN_SCHEMA, CALCILLO_SCHEMA, CALCILLO_SWAP_BELOW } from '../schema'
import { ensureWorkbook, getWorkbook } from './doc'
import { healOnLoad } from './repair'

/**
 * Still in the old layout. An old client can write to the old roots of a document created here, so
 * the schema decides first. A document whose new layout has sheets is never legacy: an old and a
 * new client filling an empty document at once can leave the stamp at 1, and `openWorkbook` heals
 * and restamps it.
 */
export const isLegacy = (yDoc: Y.Doc, m: Y.Map<unknown>): boolean =>
	needsSwap(m, CALCILLO_SWAP_BELOW) &&
	getWorkbook(yDoc).sheetOrder.length === 0 &&
	hasLegacy(yDoc)

/** Whether an xlsx may be imported into it: a legacy document is never upgraded without asking */
export const mayImport = (o: { writer: boolean; yDoc: Y.Doc; m: Y.Map<unknown> }): boolean =>
	o.writer &&
	checkDocSchema(o.m, CALCILLO_SCHEMA, CALCILLO_MIN_SCHEMA) === 'rw' &&
	!isLegacy(o.yDoc, o.m)

/**
 * Prepare a synced document for editing: heal, give an empty document its first sheet, stamp the
 * schema. For writers only. Does nothing to a legacy document, which only `convertDocument` can
 * upgrade, or outside the supported schema range. Safe to run again. `opts` as in `healOnLoad`.
 */
export function openWorkbook(
	yDoc: Y.Doc,
	m: Y.Map<unknown>,
	locale: string,
	opts?: { dropBlank?: boolean }
): void {
	if (checkDocSchema(m, CALCILLO_SCHEMA, CALCILLO_MIN_SCHEMA) !== 'rw') return
	if (isLegacy(yDoc, m)) return
	healOnLoad(yDoc, opts)
	ensureWorkbook(yDoc, locale)
	stampDocSchema(m, CALCILLO_SCHEMA)
}

// vim: ts=4
