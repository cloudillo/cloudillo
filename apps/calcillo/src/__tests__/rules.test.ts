// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { readCodecCtx } from '../crdt/doc'
import { addCFRule } from '../crdt/mutations'
import { formulaFromInput } from '../engine/codec'
import { createRules } from '../session/rules'
import type { Scheduler } from '../session/session'
import { openSheet } from './helpers'

/** A rule on 100 cells that takes more steps than one pass has, and the runs it schedules */
function setup() {
	const { yDoc, s, sheet, ids } = openSheet()
	const { row, col } = ids(0, 0)
	const last = ids(99, 0).row
	// 2500 cells and more per evaluation
	const f = formulaFromInput('SUMPRODUCT(($A$1:$Y$100=0)*1)>0', readCodecCtx(yDoc, sheet))
	if ('error' in f) throw new Error(f.error)
	addCFRule(yDoc, sheet, {
		kind: 'formula',
		f: f.f,
		patch: { bold: true },
		ranges: [{ sheet, r0: row, c0: col, r1: last, c1: col }]
	})
	const queue = new Set<() => void>()
	let scheduled = 0
	const schedule: Scheduler = (fn) => {
		scheduled++
		queue.add(fn)
		return () => queue.delete(fn)
	}
	let repaints = 0
	const rules = createRules({
		yDoc,
		src: {
			sheetIds: s.sheetIds,
			sheetName: () => 'S',
			axes: s.axis,
			cells: () => [],
			input: () => undefined,
			names: () => new Map()
		},
		engine: s.engine,
		schedule,
		repaint: () => {
			repaints++
		}
	})
	/** How many cells of the column show the format */
	const paint = () =>
		Array.from({ length: 100 }, (_, r) => {
			const at = ids(r, 0)
			return rules.condFormat(sheet, at.row, at.col)
		}).filter((cf) => cf?.patch?.bold).length
	const run = () => {
		for (const fn of [...queue]) {
			queue.delete(fn)
			fn()
		}
	}
	return { rules, paint, run, queue, count: () => ({ scheduled, repaints }) }
}

it('continues an evaluation that ran out of steps with one repaint', () => {
	const { rules, paint, run, count } = setup()
	const first = paint()
	expect(first).toBeGreaterThan(0)
	expect(first).toBeLessThan(100)
	expect(count()).toEqual({ scheduled: 1, repaints: 0 })
	run()
	expect(count()).toEqual({ scheduled: 1, repaints: 1 })
	expect(paint()).toBeGreaterThan(first)
	rules.dispose()
})

it('cancels that repaint when disposed', () => {
	const { rules, paint, run, queue, count } = setup()
	paint()
	expect(queue.size).toBe(1)
	rules.dispose()
	expect(queue.size).toBe(0)
	run()
	expect(count()).toEqual({ scheduled: 1, repaints: 0 })
})

// vim: ts=4
