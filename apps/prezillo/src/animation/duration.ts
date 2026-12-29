// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getEntries, getSteps, type StepPosition, type YPrezilloDocument } from '../crdt'
import { endOf, isTimed } from './keyframes'

/** How long a step plays, in ms. Endless effects count once. */
export function stepDuration(doc: YPrezilloDocument, stepId: string): number {
	const { changes, effects, camera } = getEntries(doc, stepId)
	return Math.max(
		0,
		camera ? endOf(camera) : 0,
		...[...changes.values()].map(endOf),
		...[...effects.values()].flatMap((list) =>
			list.filter(({ effect }) => isTimed(effect)).map(({ effect }) => endOf(effect))
		)
	)
}

/**
 * How long a slide plays on entering a position from the one before it, in ms; 0 if that only
 * reveals a paragraph. The same with reduced motion, so that all viewers of a show share one clock.
 */
export function positionDuration(
	doc: YPrezilloDocument,
	viewId: string,
	positions: StepPosition[],
	position: number
): number {
	const steps = positions[position]?.steps
	if (!steps || steps === positions[position - 1]?.steps) return 0
	const step = getSteps(doc, viewId)[steps - 1]
	return step ? stepDuration(doc, step.id) : 0
}

/**
 * When the step after a position starts by itself; `endsAt` is when the position has played.
 * `undefined` = by click, which the next paragraph of a step always waits for.
 */
export function autoStartAt(
	doc: YPrezilloDocument,
	viewId: string,
	positions: StepPosition[],
	position: number,
	endsAt: number
): number | undefined {
	const next = positions[position + 1]?.steps
	if (next === undefined || next === positions[position]?.steps) return undefined
	const step = getSteps(doc, viewId)[next - 1]?.step
	return step?.auto ? endsAt + (step.w ?? 0) : undefined
}

// vim: ts=4
