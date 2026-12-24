// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// LibreOffice-generated conformance corpus (scripts/gen-fixtures.mjs): every case is evaluated
// through `Engine`. Every case must match, except those marked `knownFailure`, which must not.

import { type CodecCtx, formulaFromInput } from '../engine/codec'
import { Engine, type WorkbookInput } from '../engine/engine'
import type { Value } from '../engine/value'
import { parseCellA1 } from '../model/a1'
import { RankMap } from '../model/axis'
import type { CellInput } from '../model/cell'
import {
	type CellKey,
	type ColId,
	cellKey,
	type RowId,
	toColId,
	toRowId,
	toSheetId
} from '../model/ids'
import type { NamedRange } from '../model/records'
import fixtures from './fixtures/functions.json' with { type: 'json' }

type Expected = number | string | boolean | { err: string }
interface Fixture {
	formula: string
	inputs: Record<string, string | number | boolean>
	expected: Expected
	knownFailure?: string
}

const FIXTURES = fixtures as Fixture[]

const S1 = toSheetId('sheet1_00000')
const pad = (i: number, n: number) => String(i).padStart(n, '0')
const ROWS: RowId[] = Array.from({ length: 10 }, (_, i) => toRowId(`aro${pad(i, 6)}`))
const COLS: ColId[] = Array.from({ length: 6 }, (_, i) => toColId(`a${pad(i, 4)}`))
const OUT = 'F10' // where the generator put every formula, so ROW()/COLUMN() agree

function calc({ formula, inputs }: Fixture): Value {
	const map = new Map<CellKey, CellInput>()
	const axes = { rows: new RankMap(ROWS), cols: new RankMap(COLS) }
	const ctx: CodecCtx = {
		sheetId: S1,
		sheets: new Map([[S1, 'Sheet1']]),
		axes: new Map([[S1, axes]]),
		names: new Map()
	}
	const key = (a1: string) => {
		const p = parseCellA1(a1)
		if (!p) throw new Error(a1)
		return cellKey(ROWS[p.row], COLS[p.col])
	}
	for (const [a1, v] of Object.entries(inputs)) map.set(key(a1), { v })
	const r = formulaFromInput(formula, ctx)
	if ('error' in r) throw new Error(`${formula}: ${r.error}`)
	map.set(key(OUT), { f: r.f })
	const book: WorkbookInput = {
		sheetIds: () => [S1],
		sheetName: () => 'Sheet1',
		axes: () => axes,
		cells: () => map,
		input: (_s, k) => map.get(k),
		names: () => new Map<never, NamedRange>()
	}
	const engine = new Engine({ now: () => 0, random: () => 0.5 })
	engine.load(book)
	engine.recalc()
	return engine.value(S1, ROWS[9], COLS[5])
}

function matches(got: Value, want: Expected): boolean {
	if (typeof want === 'number') {
		if (Number.isInteger(want)) return got === want // LOG10(1000) must not be 2.9999…
		return typeof got === 'number' && Math.abs(got - want) <= 1e-9 * Math.max(1, Math.abs(want))
	}
	if (typeof want === 'object') {
		return got !== null && typeof got === 'object' && 'err' in got && got.err === want.err
	}
	return got === want
}

describe('conformance corpus', () => {
	it('matches every case but the known failures', () => {
		const failed: string[] = []
		const known: string[] = []
		for (const fx of FIXTURES) {
			let got: string
			let pass = false
			try {
				const v = calc(fx)
				pass = matches(v, fx.expected)
				got = JSON.stringify(v)
			} catch (e) {
				got = `threw ${(e as Error).message}`
			}
			const line = `${fx.formula} → ${got}, expected ${JSON.stringify(fx.expected)}`
			if (fx.knownFailure) {
				if (pass) failed.push(`${line}: passes now, remove the marker`)
				else known.push(`${line} (${fx.knownFailure})`)
			} else if (!pass) failed.push(line)
		}
		if (known.length) console.info(`known failures:\n${known.join('\n')}`)
		expect(failed).toEqual([])
	})
})

// vim: ts=4
