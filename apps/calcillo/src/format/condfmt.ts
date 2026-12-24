// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Conditional formatting evaluation: rules in priority order turn one cell's
// value into a derived style patch, a data bar or an icon. Nothing here is ever written to Yjs;
// formula evaluation, rank ranges and the per-rule number cache come from the caller.

import { hexToRgb, rgbToHex } from '@cloudillo/core'

import { compare, interpolate, isErr, type Scalar, toBool, toText } from '../engine/value'
import type { ColId, RowId, SheetId } from '../model/ids'
import { type RankRange, rangeContains } from '../model/range'
import type { CfThreshold, CondFormatPatch, CondFormatRule } from '../model/records'
import type { Style } from '../model/style'

export type CfIcon =
	'arrowDown' | 'arrowSide' | 'arrowUp' | 'lightRed' | 'lightYellow' | 'lightGreen'

export interface CfResult {
	patch?: Partial<Style>
	/** ratio in [0, 1] of the cell width */
	bar?: { ratio: number; color: string }
	icon?: CfIcon
}

export interface CfCell {
	sheet: SheetId
	row: RowId
	col: ColId
	/** Ranks of the cell */
	r: number
	c: number
	value: Scalar
}

export interface CfContext {
	/** `rule.ranges` as rank ranges, index-aligned; null where an end id is gone */
	ranges(rule: CondFormatRule): readonly (RankRange | null)[]
	/** Token-text expression with its relative refs shifted by (dRow, dCol), evaluated at `cell` */
	evaluate(expr: string, cell: CfCell, dRow: number, dCol: number): Scalar
	/** Ascending numbers in all of the rule's ranges (the caller caches and invalidates) */
	numbers(rule: CondFormatRule): readonly number[]
}

/** Icons of a set, lowest values first */
export const ICONS: Record<'3arrows' | '3trafficLights', [CfIcon, CfIcon, CfIcon]> = {
	'3arrows': ['arrowDown', 'arrowSide', 'arrowUp'],
	'3trafficLights': ['lightRed', 'lightYellow', 'lightGreen']
}

/** Excel PERCENTILE.INC over ascending `nums` (non-empty) */
function percentile(nums: readonly number[], p: number): number {
	return interpolate(nums, Math.min(Math.max(p, 0), 1) * (nums.length - 1))
}

/** A threshold's value over ascending `nums` (non-empty) */
export function thresholdValue(t: CfThreshold, nums: readonly number[]): number {
	const min = nums[0] ?? 0
	const max = nums[nums.length - 1] ?? 0
	const v = t.value ?? 0
	switch (t.type) {
		case 'min':
			return min
		case 'max':
			return max
		case 'num':
			return v
		case 'percent':
			return min + ((max - min) * v) / 100
		case 'percentile':
			return percentile(nums, v / 100)
	}
}

/** Linear RGB blend, `t` in [0, 1]; falls back to `a` when either colour is not hex */
export function mixColor(a: string, b: string, t: number): string {
	const x = hexToRgb(a.trim())
	const y = hexToRgb(b.trim())
	if (!x || !y) return a
	const ch = (k: 'r' | 'g' | 'b') => x[k] + (y[k] - x[k]) * t
	return rgbToHex(ch('r'), ch('g'), ch('b'))
}

function scaleColor(
	rule: Extract<CondFormatRule, { kind: 'colorScale' }>,
	v: number,
	nums: readonly number[]
) {
	const stops = rule.stops.map((s) => ({ at: thresholdValue(s.at, nums), color: s.color }))
	const first = stops[0]
	if (!first || v <= first.at) return first?.color
	for (let i = 1; i < stops.length; i++) {
		const lo = stops[i - 1]
		const hi = stops[i]
		if (!lo || !hi) break
		if (v <= hi.at)
			return hi.at > lo.at
				? mixColor(lo.color, hi.color, (v - lo.at) / (hi.at - lo.at))
				: hi.color
	}
	return stops[stops.length - 1]?.color
}

/** Higher-priority rules already set their properties; only the unset ones are filled */
function addPatch(out: CfResult, patch: CondFormatPatch) {
	const p: Partial<Style> = { ...out.patch }
	for (const k of Object.keys(patch) as (keyof CondFormatPatch)[]) {
		if (p[k] === undefined && patch[k] !== undefined) p[k] = patch[k] as never
	}
	if (Object.keys(p).length) out.patch = p
}

/** Applies one rule whose range holds the cell; true when it matched (for `stopIfTrue`) */
function applyRule(
	rule: CondFormatRule,
	cell: CfCell,
	anchor: RankRange | null,
	ctx: CfContext,
	out: CfResult
): boolean {
	const v = cell.value
	const ev = (expr: string) =>
		anchor ? ctx.evaluate(expr, cell, cell.r - anchor.r0, cell.c - anchor.c0) : null
	switch (rule.kind) {
		case 'value': {
			const a = compare(v, ev(rule.a))
			if (isErr(a)) return false
			let hit: boolean
			if (rule.op === 'between') {
				const b = compare(v, rule.b === undefined ? null : ev(rule.b))
				if (isErr(b)) return false
				hit = (a >= 0 && b <= 0) || (a <= 0 && b >= 0) // either operand order
			} else {
				hit = { gt: a > 0, lt: a < 0, ge: a >= 0, le: a <= 0, eq: a === 0, ne: a !== 0 }[
					rule.op
				]
			}
			if (hit) addPatch(out, rule.patch)
			return hit
		}
		case 'text': {
			const t = toText(v)
			if (isErr(t)) return false
			const s = t.toLowerCase()
			const n = rule.text.toLowerCase()
			const hit =
				rule.op === 'contains'
					? s.includes(n)
					: rule.op === 'begins'
						? s.startsWith(n)
						: s.endsWith(n)
			if (hit) addPatch(out, rule.patch)
			return hit
		}
		case 'formula': {
			const hit = toBool(ev(rule.f)) === true
			if (hit) addPatch(out, rule.patch)
			return hit
		}
		default: {
			if (typeof v !== 'number') return false
			const nums = ctx.numbers(rule)
			if (!nums.length) return false
			if (rule.kind === 'colorScale') {
				const fill = scaleColor(rule, v, nums)
				if (fill) addPatch(out, { fill })
			} else if (rule.kind === 'dataBar') {
				const lo = thresholdValue(rule.min ?? { type: 'min' }, nums)
				const hi = thresholdValue(rule.max ?? { type: 'max' }, nums)
				const ratio = hi > lo ? Math.min(Math.max((v - lo) / (hi - lo), 0), 1) : 1
				out.bar ??= { ratio, color: rule.color }
			} else {
				const [t1, t2] = rule.thresholds.map((t) => thresholdValue(t, nums))
				const i = v >= (t2 ?? 0) ? 2 : v >= (t1 ?? 0) ? 1 : 0
				out.icon ??= ICONS[rule.icons][rule.reverse ? 2 - i : i]
			}
			return true
		}
	}
}

/**
 * Evaluate `rules` (array order = priority) for one cell; undefined when nothing applies.
 * Relative refs in `a`/`b`/`f` are relative to the top-left of `ranges[0]`.
 */
export function evaluateCF(
	rules: readonly CondFormatRule[],
	cell: CfCell,
	ctx: CfContext
): CfResult | undefined {
	const out: CfResult = {}
	for (const rule of rules) {
		const rr = ctx.ranges(rule)
		if (!rr.some((x) => x && rangeContains(x, cell.r, cell.c))) continue
		if (applyRule(rule, cell, rr[0] ?? null, ctx, out) && rule.stopIfTrue) break
	}
	return out.patch || out.bar || out.icon ? out : undefined
}

// vim: ts=4
