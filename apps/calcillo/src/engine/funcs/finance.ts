// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Financial functions. The plain annuity formulas come from formulajs behind Excel's domain checks;
// depreciation, the cumulative functions and every iterative rate are ours (formulajs 4.6.1 loops
// over the periods, and returns its last guess when a rate does not converge).

import * as F from '@formulajs/formulajs'

import { type Arg, type CallCtx, charge, type FuncDef } from '../eval'
import { ERR, isErr, toNumber, topLeft } from '../value'
import { ALL_ARGS, argValue, fj, numbers, pairedNumbers } from './formulajs'

const NUM = ERR['#NUM!']
const DIV0 = ERR['#DIV/0!']

/** Where the bisection of `root` looks for a sign change */
const GRID = [-0.999, -0.9, -0.5, -0.2, 0, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 100, 1000]

/** A rate > -1 with f(rate) = 0: Newton from `guess`, then bisection; #NUM! when none is found */
function root(f: (r: number) => number, guess: number) {
	let x = guess
	for (let i = 0; i < 50; i++) {
		const h = 1e-6 * Math.max(1, Math.abs(x))
		const next = x - (f(x) * 2 * h) / (f(x + h) - f(x - h))
		if (!(next > -1) || !Number.isFinite(next)) break
		if (Math.abs(next - x) <= 1e-12 * Math.max(1, Math.abs(next))) return next
		x = next
	}
	for (let i = 1; i < GRID.length; i++) {
		let [lo, hi] = [GRID[i - 1], GRID[i]]
		const s = Math.sign(f(lo))
		if (s === 0) return lo
		if (s * f(hi) > 0 || Number.isNaN(f(hi))) continue
		for (let k = 0; k < 100; k++) {
			const mid = (lo + hi) / 2
			if (s * f(mid) > 0) lo = mid
			else hi = mid
		}
		return (lo + hi) / 2
	}
	return NUM
}

const bothSigns = (vs: readonly number[]) => vs.some((v) => v > 0) && vs.some((v) => v < 0)

/** Σ v / (1 + r)^t */
const discounted = (vs: readonly number[], ts: readonly number[], r: number) =>
	vs.reduce((s, v, i) => s + v / (1 + r) ** ts[i], 0)

/** The rate where the values are worth 0. Each try costs steps: `root` makes hundreds of them */
const rateOf = (vs: readonly number[], ts: readonly number[], guess: number, cx: CallCtx) =>
	root((r) => {
		charge(cx.ctx, vs.length)
		return discounted(vs, ts, r)
	}, guess)

/** Values and times in years from the first date (XNPV / XIRR) */
function dated(values: Arg, dates: Arg, cx: CallCtx) {
	const p = pairedNumbers(values, dates, cx, true)
	if (isErr(p)) return p
	const days = p[1].map(Math.floor)
	if (!days.length || days.some((d) => d < days[0])) return NUM
	return { vs: p[0], ts: days.map((d) => (d - days[0]) / 365) }
}

/** Principal left after the k-th payment of `pmt` (negative), payments due at `type` */
const balance = (r: number, k: number, pmt: number, pv: number, type: number): number => {
	const [n, p] = type && k > 0 ? [k - 1, pv + pmt] : [k, pv]
	return p * (1 + r) ** n + (pmt * ((1 + r) ** n - 1)) / r
}

/** CUMPRINC / CUMIPMT in closed form */
const cumulative = (interest: boolean): FuncDef =>
	fj(
		(r, n, pv, s, e, type) => {
			const [from, to] = [Math.trunc(s), Math.trunc(e)]
			if (r <= 0 || n <= 0 || pv <= 0 || from < 1 || to < from || to > n) return NUM
			if (type !== 0 && type !== 1) return NUM
			const pmt = F.PMT(r, n, pv, 0, type) as number
			const principal = balance(r, to, pmt, pv, type) - balance(r, from - 1, pmt, pv, type)
			return interest ? (to - from + 1) * pmt - principal : principal
		},
		'n',
		6
	)

const due = (type: number) => (type ? 1 : 0)

const ipmt = (r: number, per: number, n: number, pv: number, fv: number, type: number) =>
	per < 1 || per > n ? NUM : F.IPMT(r, per, n, pv, fv, due(type))

export const FINANCE_FUNCS: Readonly<Record<string, FuncDef>> = {
	FV: fj((r, n, pmt, pv = 0, type = 0) => F.FV(r, n, pmt, pv, due(type)), 'n', 3, 5),
	PV: fj((r, n, pmt, fv = 0, type = 0) => F.PV(r, n, pmt, fv, due(type)), 'n', 3, 5),
	PMT: fj((r, n, pv, fv = 0, type = 0) => F.PMT(r, n, pv, fv, due(type)), 'n', 3, 5),
	NPER: fj((r, pmt, pv, fv = 0, type = 0) => F.NPER(r, pmt, pv, fv, due(type)), 'n', 3, 5),
	RATE: fj(
		(n, pmt, pv, fv = 0, type = 0, guess = 0.1) => {
			if (n <= 0) return NUM
			return root((r) => {
				const g = Math.expm1(n * Math.log1p(r))
				const annuity = r === 0 ? n : (g / r) * (1 + r * due(type))
				return pv * (1 + g) + pmt * annuity + fv
			}, guess)
		},
		'n',
		3,
		6
	),
	IPMT: fj((r, per, n, pv, fv = 0, type = 0) => ipmt(r, per, n, pv, fv, type), 'n', 4, 6),
	PPMT: fj(
		(r, per, n, pv, fv = 0, type = 0) => {
			const i = ipmt(r, per, n, pv, fv, type)
			return isErr(i) ? i : (F.PMT(r, n, pv, fv, due(type)) as number) - (i as number)
		},
		'n',
		4,
		6
	),
	CUMIPMT: cumulative(true),
	CUMPRINC: cumulative(false),
	NPV: fj(
		(r, ...vs) =>
			r === -1
				? DIV0
				: (vs.flat() as number[]).reduce((s, v, i) => s + v / (1 + r) ** (i + 1), 0),
		'na',
		2,
		255
	),
	// not `fj`, which hides the budget and would catch its end
	IRR: {
		minArgs: 1,
		maxArgs: 2,
		refArgs: [0],
		scalarArgs: [1],
		impl: ([values, g], cx) => {
			const vs = numbers([values], cx)
			if (isErr(vs)) return vs
			const guess = g === undefined ? 0.1 : toNumber(topLeft(argValue(g, cx).v))
			if (isErr(guess)) return guess
			if (!bothSigns(vs)) return NUM
			return rateOf(
				vs,
				vs.map((_, i) => i),
				guess,
				cx
			)
		}
	},
	MIRR: fj(
		(vs: number[], finance, reinvest) => {
			if (!bothSigns(vs)) return DIV0
			const ts = vs.map((_, i) => i)
			const n = vs.length - 1
			const income = discounted(
				vs.map((v) => Math.max(v, 0)),
				ts,
				reinvest
			)
			const paid = discounted(
				vs.map((v) => Math.min(v, 0)),
				ts,
				finance
			)
			return ((-income * (1 + reinvest) ** n) / paid) ** (1 / n) - 1
		},
		'ann',
		3
	),
	XNPV: {
		minArgs: 3,
		maxArgs: 3,
		refArgs: ALL_ARGS,
		impl: ([a, values, dates], cx) => {
			const r = toNumber(argValue(a, cx).v)
			if (isErr(r)) return r
			const p = dated(values, dates, cx)
			if (isErr(p)) return p
			return r <= -1 ? NUM : discounted(p.vs, p.ts, r)
		}
	},
	XIRR: {
		minArgs: 2,
		maxArgs: 3,
		refArgs: ALL_ARGS,
		impl: ([values, dates, g], cx) => {
			const p = dated(values, dates, cx)
			if (isErr(p)) return p
			const guess = g === undefined ? 0.1 : toNumber(argValue(g, cx).v)
			if (isErr(guess)) return guess
			if (guess <= -1 || !bothSigns(p.vs)) return NUM
			return rateOf(p.vs, p.ts, guess, cx)
		}
	},
	SLN: fj((cost, salvage, life) => (life === 0 ? DIV0 : (cost - salvage) / life), 'n', 3),
	SYD: fj(
		(cost, salvage, life, per) =>
			salvage < 0 || life <= 0 || per < 1 || per > life
				? NUM
				: ((cost - salvage) * (life - per + 1) * 2) / (life * (life + 1)),
		'n',
		4
	),
	DB: fj(
		(cost, salvage, lf, pr, mon = 12) => {
			const [life, per, month] = [lf, pr, mon].map(Math.trunc)
			if (cost < 0 || salvage < 0 || life <= 0 || per < 1 || month < 1 || month > 12)
				return NUM
			if (per > life + (month < 12 ? 1 : 0)) return NUM
			if (salvage >= cost) return 0
			const rate = Math.round((1 - (salvage / cost) ** (1 / life)) * 1000) / 1000
			const first = (cost * rate * month) / 12
			if (per === 1) return first
			const dep = (cost - first) * (1 - rate) ** (per - 2) * rate
			return per > life ? (dep * (12 - month)) / 12 : dep
		},
		'n',
		4,
		5
	),
	DDB: fj(
		(cost, salvage, life, per, factor = 2) => {
			if (cost < 0 || salvage < 0 || per <= 0 || per > life || factor <= 0) return NUM
			const rate = Math.min(factor / life, 1)
			const before = cost * (1 - rate) ** (per - 1)
			return Math.max(0, Math.min(before * rate, before - salvage))
		},
		'n',
		4,
		5
	),
	EFFECT: fj(F.EFFECT, 'n', 2),
	NOMINAL: fj(F.NOMINAL, 'n', 2),
	RRI: fj((n, pv, fv) => (n <= 0 ? NUM : F.RRI(n, pv, fv)), 'n', 3),
	PDURATION: fj(F.PDURATION, 'n', 3)
}

// vim: ts=4
