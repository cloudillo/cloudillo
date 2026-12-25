// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The height a text box has on screen when it grows to fit its text.
 *
 * It follows from the text, so it is only for reading. A write to `wh` uses the stored height
 * (`getResolvedWh`), unless the user changed the height.
 */

import { type DeltaOp, measureRichTextHeight } from '@cloudillo/canvas-text'

import { buildBulletIconUrl } from '../data/bullet-icons'
import type { ObjectId } from './ids'
import { getResolvedWh, resolveRichText } from './prototype-ops'
import type { StoredObject, YPrezilloDocument } from './stored-types'
import { resolveTextStyle } from './style-ops'
import { expandTextFit } from './type-converters'

/** Whether a stored object is a text box that grows, by itself or through its prototype */
export function isGrowingText(doc: YPrezilloDocument, stored: StoredObject | undefined): boolean {
	if (stored?.t !== 'T') return false
	const proto = stored.proto ? doc.o.get(stored.proto) : undefined
	return expandTextFit(stored.tf ?? (proto?.t === 'T' ? proto.tf : undefined)) === 'grow'
}

/**
 * The stored or inherited height, or the height the text needs if that is more and the box grows.
 * `width` previews another width. Undefined for an object without a size.
 */
export function effectiveHeight(
	doc: YPrezilloDocument,
	objectId: ObjectId,
	stored: StoredObject,
	width?: number
): number | undefined {
	const wh = getResolvedWh(doc, stored)
	if (!wh) return undefined
	const yText = isGrowingText(doc, stored) ? resolveRichText(doc, objectId) : undefined
	if (!yText) return wh[1]

	const style = resolveTextStyle(doc, stored)
	const needed = measureRichTextHeight(yText.toDelta() as DeltaOp[], width ?? wh[0], style, {
		bulletIconUrl: buildBulletIconUrl(style.listBullet)
	})
	return Math.max(wh[1], needed)
}

// vim: ts=4
