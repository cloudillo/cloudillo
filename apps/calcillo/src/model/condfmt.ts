// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Runtype validators for the conditional-formatting records of `model/records.ts`: for rules
// arriving from outside the document (import, paste, embeds). Ids are checked for shape only.

import * as T from '@symbion/runtype'

import type { CondFormatPatch, CondFormatRule } from './records'
import { safeColor } from './style'

const tId = T.string

const tIdRange = T.struct({ sheet: tId, r0: tId, c0: tId, r1: tId, c1: tId })

export const tCondFormatPatch = T.struct({
	fill: T.optional(T.string),
	color: T.optional(T.string),
	bold: T.optional(T.boolean),
	italic: T.optional(T.boolean),
	strike: T.optional(T.boolean)
})

export const tCompareOp = T.literal('gt', 'lt', 'ge', 'le', 'eq', 'ne', 'between')

export const tCfThreshold = T.struct({
	type: T.literal('min', 'max', 'num', 'percent', 'percentile'),
	value: T.optional(T.number)
})

const base = {
	id: tId,
	ranges: T.array(tIdRange),
	anchor: T.optional(T.struct({ row: T.optional(tId), col: T.optional(tId) })),
	stopIfTrue: T.optional(T.boolean)
}

const tStop = T.struct({ at: tCfThreshold, color: T.string })

export const tCondFormatRule = T.union(
	T.struct({
		...base,
		kind: T.literal('value'),
		op: tCompareOp,
		a: T.string,
		b: T.optional(T.string),
		patch: tCondFormatPatch
	}),
	T.struct({
		...base,
		kind: T.literal('text'),
		op: T.literal('contains', 'begins', 'ends'),
		text: T.string,
		patch: tCondFormatPatch
	}),
	T.struct({ ...base, kind: T.literal('formula'), f: T.string, patch: tCondFormatPatch }),
	T.struct({
		...base,
		kind: T.literal('colorScale'),
		stops: T.union(T.tuple(tStop, tStop), T.tuple(tStop, tStop, tStop))
	}),
	T.struct({
		...base,
		kind: T.literal('dataBar'),
		color: T.string,
		min: T.optional(tCfThreshold),
		max: T.optional(tCfThreshold)
	}),
	T.struct({
		...base,
		kind: T.literal('iconSet'),
		icons: T.literal('3arrows', '3trafficLights'),
		thresholds: T.tuple(tCfThreshold, tCfThreshold),
		reverse: T.optional(T.boolean)
	})
)

/** A bad colour is left out, not set to undefined: patches are spread over the cell's style */
function safePatch({ fill, color, ...rest }: CondFormatPatch): CondFormatPatch {
	const out: CondFormatPatch = rest
	const f = safeColor(fill, undefined)
	const c = safeColor(color, undefined)
	if (f) out.fill = f
	if (c) out.color = c
	return out
}

/** The colours come from peers and end up in CSS, where a `url(…)` would load something */
function safeColors(rule: CondFormatRule): CondFormatRule {
	switch (rule.kind) {
		case 'colorScale': {
			const stops = rule.stops.map((s) => ({ ...s, color: safeColor(s.color, '#000000') }))
			return { ...rule, stops: stops as typeof rule.stops }
		}
		case 'dataBar':
			return { ...rule, color: safeColor(rule.color, '#638ec6') }
		case 'iconSet':
			return rule
		default:
			return { ...rule, patch: safePatch(rule.patch) }
	}
}

/**
 * The rule when `u` is a well-formed CF rule (branded ids are shape-checked only), else null. An
 * unsafe colour is dropped, or replaced where the rule needs one.
 */
export function decodeCondFormatRule(u: unknown): CondFormatRule | null {
	const r = T.decode(tCondFormatRule, u, { unknownFields: 'drop' })
	return T.isOk(r) ? safeColors(r.ok as unknown as CondFormatRule) : null
}

// vim: ts=4
