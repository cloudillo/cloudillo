// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Dependency graph. Nodes are engine keys: `${SheetId}${CellKey}`, split by
// position (SheetId is SHEET_ID_LEN chars), never at `_`.

import type { RankMap } from '../model/axis'
import {
	type CellKey,
	type ColId,
	cellKey,
	type NameId,
	type RowId,
	SHEET_ID_LEN,
	type SheetId,
	splitCellKey
} from '../model/ids'
import type { NamedRange } from '../model/records'
import type { AstNode, NameNode } from './ast'
import type { SheetAxes } from './codec'
import { VOLATILE_FUNCS } from './volatile'

/** Rectangle by ids; a missing pair means the whole axis (`A:A` has no `rows`) */
export interface RangeDep {
	sheet: SheetId
	rows?: readonly [RowId, RowId]
	cols?: readonly [ColId, ColId]
	/** Keep the top-left, take this range's size instead (SUMIF's stretched sum_range) */
	like?: RangeDep
}

export interface Precedents {
	/** Engine keys of single-cell refs */
	cells: string[]
	ranges: RangeDep[]
	/** `nameKey(id)` / `textKey(text)` */
	names: string[]
	/** Sheets whose structure (axis / existence) this formula's value depends on */
	sheets: Set<SheetId>
	volatile: boolean
}

/** Edges a stalled `order` may store to tell a cycle's members from their dependents */
const MAX_CYCLE_EDGES = 2_000_000

/** Rectangle checks and edge visits one `order` may make, about 2 s. Only many distinct tall ranges
 * (`A1:A10000`, `A2:A10000`, …) come near it */
export const MAX_ORDER_VISITS = 1_000_000_000

export interface OrderResult {
	/** Formulas to evaluate, precedents first; in no useful order when `exceeded` */
	order: string[]
	cyclic: Set<string>
	/** Stopped at the visit limit: `order` is every formula seeded or reached until then */
	exceeded: boolean
}

/** Thrown inside `DepGraph.order` at the visit limit */
class OrderLimit extends Error {}

export type AxesOf = (sheet: SheetId) => SheetAxes | undefined

export const engineKey = (sheet: SheetId, key: CellKey): string => sheet + key
export function splitEngineKey(ek: string): { sheet: SheetId; key: CellKey } {
	return { sheet: ek.slice(0, SHEET_ID_LEN) as SheetId, key: ek.slice(SHEET_ID_LEN) as CellKey }
}
export const nameKey = (id: NameId): string => `id:${id}`
export const textKey = (text: string): string => `t:${text.toLowerCase()}`

/** Lowercase name → id of each names map looked up in */
const nameIndexes = new WeakMap<ReadonlyMap<NameId, NamedRange>, Map<string, NameId>>()

/**
 * Case-insensitive lookup, ignoring `exceptId`; the first of equal names wins. `names` must not be
 * mutated after the first lookup in it, whose index is kept: a change needs a new map (`readNames`
 * makes one on every call)
 */
export function findNameId(
	names: ReadonlyMap<NameId, NamedRange>,
	text: string,
	exceptId?: NameId
): NameId | undefined {
	const t = text.toLowerCase()
	if (exceptId !== undefined) {
		for (const [id, n] of names) if (id !== exceptId && n.name.toLowerCase() === t) return id
		return undefined
	}
	let index = nameIndexes.get(names)
	if (!index) {
		index = new Map()
		for (const [id, n] of names) {
			const key = n.name.toLowerCase()
			if (!index.has(key)) index.set(key, id)
		}
		nameIndexes.set(names, index)
	}
	return index.get(t)
}

/** These read the shape and position of a reference, never its values */
const SHAPE_FUNCS: ReadonlySet<string> = new Set(['ROW', 'COLUMN', 'ROWS', 'COLUMNS'])

/** What a formula on `sheet` reads; a used name contributes its current range */
export function collectPrecedents(
	ast: AstNode,
	sheet: SheetId,
	names: ReadonlyMap<NameId, NamedRange>
): Precedents {
	const p: Precedents = { cells: [], ranges: [], names: [], sheets: new Set(), volatile: false }
	const nameDep = (n: NameNode): RangeDep | undefined => {
		const id = n.id ?? findNameId(names, n.text)
		const def = id && names.get(id)
		return def && { sheet: def.sheetId, rows: [def.r0, def.r1], cols: [def.c0, def.c1] }
	}
	const visitName = (n: NameNode, values: boolean): void => {
		p.names.push(n.id !== undefined ? nameKey(n.id) : textKey(n.text))
		const d = nameDep(n)
		if (!d) return
		p.sheets.add(d.sheet)
		if (values) p.ranges.push(d)
	}
	const argDep = (n: AstNode) => (n.kind === 'name' ? nameDep(n) : rangeDep(n, sheet))
	/** An argument of a SHAPE_FUNCS call */
	const visitShape = (n: AstNode): void => {
		const d = rangeDep(n, sheet)
		if (d) p.sheets.add(d.sheet)
		else if (n.kind === 'name') visitName(n, false)
		else visit(n)
	}
	const visit = (n: AstNode): void => {
		switch (n.kind) {
			case 'ref': {
				const s = n.sheet ?? sheet
				p.sheets.add(s)
				p.cells.push(engineKey(s, cellKey(n.row, n.col)))
				return
			}
			case 'range':
			case 'colrange':
			case 'rowrange': {
				const d = rangeDep(n, sheet)
				if (d) {
					p.sheets.add(d.sheet)
					p.ranges.push(d)
				}
				return
			}
			case 'name':
				visitName(n, true)
				return
			case 'call':
				if (VOLATILE_FUNCS.has(n.name)) p.volatile = true
				// ROW() / COLUMN() read the formula's own position
				if (n.args.length === 0 && (n.name === 'ROW' || n.name === 'COLUMN'))
					p.sheets.add(sheet)
				// SUMIF/AVERAGEIF stretch sum_range to the criteria shape (stats.ts sizedLike)
				if ((n.name === 'SUMIF' || n.name === 'AVERAGEIF') && n.args[2]) {
					const target = argDep(n.args[2])
					const like = argDep(n.args[0])
					if (target && like) p.ranges.push({ ...target, like })
					// computed (`INDEX(…)`): what the stretch reaches is not known here
					else p.volatile = true
				}
				for (const a of n.args) {
					if (SHAPE_FUNCS.has(n.name)) visitShape(a)
					else visit(a)
				}
				return
			case 'unary':
				visit(n.arg)
				return
			case 'bin':
				// a computed range (`A1:INDEX(…)`) also reads the cells between its ends; a plain
				// `A1:B2` is a 'range' node
				if (n.op === ':') p.volatile = true
				visit(n.left)
				visit(n.right)
				return
		}
	}
	visit(ast)
	return p
}

/** A reference node as a range (a single cell spans itself); undefined for any other node */
function rangeDep(n: AstNode, sheet: SheetId): RangeDep | undefined {
	switch (n.kind) {
		case 'ref':
			return { sheet: n.sheet ?? sheet, rows: [n.row, n.row], cols: [n.col, n.col] }
		case 'range':
			return {
				sheet: n.sheet ?? sheet,
				rows: [n.from.row, n.to.row],
				cols: [n.from.col, n.to.col]
			}
		case 'colrange':
			return { sheet: n.sheet ?? sheet, cols: [n.from.id, n.to.id] }
		case 'rowrange':
			return { sheet: n.sheet ?? sheet, rows: [n.from.id, n.to.id] }
	}
	return undefined
}

/** Rank span of an id pair; a missing pair is the whole axis; null when an end is gone */
function span<Id extends string>(
	map: RankMap<Id>,
	pair: readonly [Id, Id] | undefined
): [number, number] | null {
	if (!pair) return [0, Number.POSITIVE_INFINITY]
	const a = map.rankOf(pair[0])
	const b = map.rankOf(pair[1])
	return a >= 0 && b >= 0 ? [Math.min(a, b), Math.max(a, b)] : null
}

/** Scratch state of `DepGraph.order` */
interface Scratch {
	/** The `order` call that last reached it */
	run: number
	/** Incoming edges whose source is not placed yet */
	indeg: number
	placed: boolean
}

/** A formula in the graph */
interface Node extends Scratch {
	readonly key: string
	readonly p: Precedents
}

/** A distinct rectangle: the formulas in it lead to it, and it leads to the formulas reading it.
 * n formulas over one column are 2n edges this way, not n² */
interface RangeNode extends Scratch {
	/** One entry per reference: a formula reading the range twice is in it twice */
	readonly owners: Node[]
}

type GraphNode = Node | RangeNode
const isFormula = (n: GraphNode): n is Node => 'key' in n

interface Rect {
	node: RangeNode
	r0: number
	r1: number
	c0: number
	c1: number
}

const BLOCK = 64
/** Ranges spanning more row blocks than this are bucketed by column instead, and those also
 * spanning more columns than this go to the sheet's linear list */
const MAX_BLOCKS = 64

/** Distinct range precedents as rank rectangles, each in exactly one of `blocks`, `tallCols` and
 * `tall`; valid for one axis revision */
interface SheetRanges {
	/** By `r0,r1,c0,c1` */
	nodes: Map<string, RangeNode>
	/** By row block */
	blocks: Map<number, Rect[]>
	/** By column */
	tallCols: Map<number, Rect[]>
	tall: Rect[]
}
type RangeIndex = Map<SheetId, SheetRanges>

const EMPTY: ReadonlySet<string> = new Set()

/** Adds `rect` to the buckets `from`..`to` */
function bucket(index: Map<number, Rect[]>, from: number, to: number, rect: Rect): void {
	for (let i = from; i <= to; i++) {
		const list = index.get(i)
		if (list) list.push(rect)
		else index.set(i, [rect])
	}
}

function link<K, T>(index: Map<K, Set<T>>, key: K, owner: T): void {
	let set = index.get(key)
	if (!set) {
		set = new Set()
		index.set(key, set)
	}
	set.add(owner)
}

function unlink<K, T>(index: Map<K, Set<T>>, key: K, owner: T): void {
	const set = index.get(key)
	set?.delete(owner)
	if (set?.size === 0) index.delete(key)
}

export class DepGraph {
	/** Every formula has an entry, even one without references */
	private readonly prec = new Map<string, Node>()
	private readonly cellDeps = new Map<string, Set<Node>>()
	private readonly nameDeps = new Map<string, Set<string>>()
	private readonly sheetDeps = new Map<SheetId, Set<string>>()
	readonly volatile = new Set<string>()
	/** Rectangle checks and edge visits since the last `order` began (its limit; tests read it) */
	orderVisits = 0
	private run = 0
	/** Cached range index and the axes it was resolved against; null when stale */
	private ranges: { index: RangeIndex; axes: Map<SheetId, SheetAxes | undefined> } | null = null

	set(owner: string, p: Precedents): void {
		this.remove(owner)
		const node: Node = { key: owner, p, run: 0, indeg: 0, placed: false }
		this.prec.set(owner, node)
		if (p.ranges.length > 0) this.ranges = null
		for (const c of p.cells) link(this.cellDeps, c, node)
		for (const n of p.names) link(this.nameDeps, n, owner)
		for (const s of p.sheets) link(this.sheetDeps, s, owner)
		if (p.volatile) this.volatile.add(owner)
	}

	remove(owner: string): void {
		const node = this.prec.get(owner)
		if (!node) return
		const { p } = node
		this.prec.delete(owner)
		if (p.ranges.length > 0) this.ranges = null
		for (const c of p.cells) unlink(this.cellDeps, c, node)
		for (const n of p.names) unlink(this.nameDeps, n, owner)
		for (const s of p.sheets) unlink(this.sheetDeps, s, owner)
		this.volatile.delete(owner)
	}

	/** Formulas that depend on a sheet's structure (refs into it, names on it, ROW()/COLUMN()) */
	sheetDependents(sheet: SheetId): ReadonlySet<string> {
		return this.sheetDeps.get(sheet) ?? EMPTY
	}

	nameDependents(key: string): ReadonlySet<string> {
		return this.nameDeps.get(key) ?? EMPTY
	}

	/** Every range precedent resolved against the current axes; rebuilt when a range formula
	 * changes or an indexed sheet's axis revision does (`cachedRankMap` hands out a new map) */
	private rangeIndex(axesOf: AxesOf): RangeIndex {
		const c = this.ranges
		if (c) {
			let fresh = true
			for (const [s, ax] of c.axes) {
				const now = axesOf(s)
				if (now?.rows !== ax?.rows || now?.cols !== ax?.cols) {
					fresh = false
					break
				}
			}
			if (fresh) return c.index
		}
		const index: RangeIndex = new Map()
		const axes = new Map<SheetId, SheetAxes | undefined>()
		for (const owner of this.prec.values()) {
			for (const d of owner.p.ranges) {
				if (!axes.has(d.sheet)) axes.set(d.sheet, axesOf(d.sheet))
				const ax = axes.get(d.sheet)
				if (!ax) continue
				let rs = span(ax.rows, d.rows)
				let cs = span(ax.cols, d.cols)
				if (!rs || !cs) continue
				if (d.like) {
					const l = d.like
					if (!axes.has(l.sheet)) axes.set(l.sheet, axesOf(l.sheet))
					const lax = axes.get(l.sheet)
					const lr = lax && span(lax.rows, l.rows)
					const lc = lax && span(lax.cols, l.cols)
					if (lr && lc) {
						rs = [rs[0], rs[0] + lr[1] - lr[0]]
						cs = [cs[0], cs[0] + lc[1] - lc[0]]
					}
				}
				let sr = index.get(d.sheet)
				if (!sr) {
					sr = { nodes: new Map(), blocks: new Map(), tallCols: new Map(), tall: [] }
					index.set(d.sheet, sr)
				}
				const key = `${rs[0]},${rs[1]},${cs[0]},${cs[1]}`
				const known = sr.nodes.get(key)
				if (known) {
					known.owners.push(owner)
					continue
				}
				const node: RangeNode = { owners: [owner], run: 0, indeg: 0, placed: false }
				sr.nodes.set(key, node)
				const rect: Rect = { node, r0: rs[0], r1: rs[1], c0: cs[0], c1: cs[1] }
				const b0 = Math.floor(rect.r0 / BLOCK)
				const b1 = Math.floor(rect.r1 / BLOCK)
				if (b1 - b0 < MAX_BLOCKS) bucket(sr.blocks, b0, b1, rect)
				else if (rect.c1 - rect.c0 < MAX_BLOCKS) {
					bucket(sr.tallCols, rect.c0, rect.c1, rect)
				} else sr.tall.push(rect)
			}
		}
		this.ranges = { index, axes }
		return index
	}

	/** Calls `cb` for every formula reading the cell `ek` directly and every range covering it, once
	 * each */
	private visit(ek: string, axesOf: AxesOf, index: RangeIndex, cb: (n: GraphNode) => void): void {
		const direct = this.cellDeps.get(ek)
		if (direct) {
			this.orderVisits += direct.size
			for (const n of direct) cb(n)
		}
		const { sheet, key } = splitEngineKey(ek)
		const sr = index.get(sheet)
		const ax = sr && axesOf(sheet)
		if (!ax) return
		const { row, col } = splitCellKey(key)
		const r = ax.rows.rankOf(row)
		const c = ax.cols.rankOf(col)
		if (r < 0 || c < 0) return
		const scan = (rects: readonly Rect[] | undefined) => {
			if (!rects) return
			this.orderVisits += rects.length
			for (const x of rects) {
				if (r >= x.r0 && r <= x.r1 && c >= x.c0 && c <= x.c1) cb(x.node)
			}
		}
		// a range is in exactly one of these lists: `order` counts one visit per range. Only
		// ranges both very tall and very wide are scanned for every visited cell
		scan(sr.tallCols.get(c))
		scan(sr.tall)
		scan(sr.blocks.get(Math.floor(r / BLOCK)))
	}

	/** Calls `cb` for every outgoing edge of `n` */
	private follow(
		n: GraphNode,
		axesOf: AxesOf,
		index: RangeIndex,
		cb: (n: GraphNode) => void
	): void {
		if (isFormula(n)) {
			this.visit(n.key, axesOf, index, cb)
			return
		}
		this.orderVisits += n.owners.length
		for (const o of n.owners) cb(o)
	}

	/**
	 * Formulas to recompute for the changed `seeds`, in evaluation order: dependent closure, then
	 * Kahn. When Kahn stalls, the cycle members (Tarjan SCCs) are emitted flagged in `cyclic`
	 * and their dependents continue in order; with more than MAX_CYCLE_EDGES edges left, every
	 * stalled formula is emitted as cyclic instead. It runs over formulas and range nodes, but only
	 * formulas are emitted. Edges are visited, not stored: running totals over n rows have n²/2 of
	 * them. A formula reading one range twice counts twice, both when its in-degree is built and when
	 * it is released.
	 * Above `maxVisits` it gives up, see `OrderResult.exceeded`.
	 */
	order(
		seeds: Iterable<string>,
		axesOf: AxesOf,
		maxVisits: number = MAX_ORDER_VISITS
	): OrderResult {
		const from = new Set(seeds)
		const nodes: GraphNode[] = []
		this.orderVisits = 0
		try {
			return { ...this.sort(from, nodes, axesOf, maxVisits), exceeded: false }
		} catch (e) {
			if (!(e instanceof OrderLimit)) throw e
			// dependents not discovered yet are missing here and keep their old value until
			// they are next seeded; finding them is the very work that was too much
			const reached = new Set<string>()
			for (const k of from) if (this.prec.has(k)) reached.add(k)
			for (const n of nodes) if (isFormula(n)) reached.add(n.key)
			return { order: [...reached], cyclic: new Set(), exceeded: true }
		}
	}

	/** The work of `order`; adds what it reaches to `nodes`, throws `OrderLimit` */
	private sort(
		seeds: ReadonlySet<string>,
		nodes: GraphNode[],
		axesOf: AxesOf,
		maxVisits: number
	): { order: string[]; cyclic: Set<string> } {
		const index = this.rangeIndex(axesOf)
		const run = ++this.run
		const check = () => {
			if (this.orderVisits > maxVisits) throw new OrderLimit()
		}
		const follow = (n: GraphNode, cb: (n: GraphNode) => void) => {
			this.follow(n, axesOf, index, cb)
			check()
		}
		let formulas = 0
		const reach = (n: GraphNode) => {
			if (n.run === run) return
			n.run = run
			n.indeg = 0
			n.placed = false
			nodes.push(n)
			if (isFormula(n)) formulas++
		}
		for (const k of seeds) {
			const n = this.prec.get(k)
			if (n) reach(n)
			else this.visit(k, axesOf, index, reach)
			check()
		}
		const count = (n: GraphNode) => {
			reach(n)
			n.indeg++
		}
		for (let i = 0; i < nodes.length; i++) follow(nodes[i], count)

		const order: string[] = []
		const cyclic = new Set<string>()
		const ready = nodes.filter((n) => n.indeg === 0)
		const place = (n: GraphNode) => {
			n.placed = true
			if (isFormula(n)) order.push(n.key)
		}
		const release = (n: GraphNode) => {
			if (--n.indeg === 0 && !n.placed) ready.push(n)
		}
		while (order.length < formulas) {
			const u = ready.pop()
			if (u) {
				place(u)
				follow(u, release)
				continue
			}
			const stalled = nodes.filter((n) => !n.placed)
			let edges = 0
			for (const n of stalled) edges += n.indeg
			// above the limit every stalled formula is marked, those that only depend on the
			// cycle too. They would show #CIRC! anyway unless wrapped in e.g. IFERROR; a Tarjan that
			// visits the edges without storing them would tell them apart
			const members =
				edges > MAX_CYCLE_EDGES
					? stalled
					: [
							...cycleMembers(stalled, (u) => {
								const adj = new Set<GraphNode>()
								follow(u, (d) => {
									if (!d.placed) adj.add(d)
								})
								return [...adj]
							})
						]
			// a range on the cycle is not placed here: it may also cover a formula that only depends
			// on a cycle, and its owners must wait for that one. Placing the formulas breaks every
			// cycle, so it becomes ready in its turn
			const found = members.filter(isFormula)
			if (found.length === 0) break // unreachable: a stalled Kahn always leaves a cycle
			for (const n of found) {
				cyclic.add(n.key)
				place(n)
			}
			if (order.length === formulas) break // nothing left to release
			for (const n of found) follow(n, release)
		}
		return { order, cyclic }
	}
}

interface TarjanRec {
	index: number
	low: number
	onStack: boolean
	adj: GraphNode[]
	next: number
}

/**
 * Members of `nodes` on a cycle (SCCs of size > 1, or a self-loop); iterative Tarjan. `adjOf`
 * gives a node's dependents within `nodes`.
 * The edges among them are stored while it runs: the caller keeps them under MAX_CYCLE_EDGES
 */
function cycleMembers(
	nodes: readonly GraphNode[],
	adjOf: (n: GraphNode) => GraphNode[]
): Set<GraphNode> {
	const info = new Map<GraphNode, TarjanRec>()
	const stack: GraphNode[] = []
	const out = new Set<GraphNode>()
	let counter = 0
	const open = (v: GraphNode) => {
		info.set(v, { index: counter, low: counter, onStack: true, adj: adjOf(v), next: 0 })
		counter++
		stack.push(v)
	}
	for (const root of nodes) {
		if (info.has(root)) continue
		open(root)
		const work = [root]
		while (work.length > 0) {
			const v = work[work.length - 1]
			const rv = info.get(v) as TarjanRec
			if (rv.next < rv.adj.length) {
				const w = rv.adj[rv.next++]
				const rw = info.get(w)
				if (!rw) {
					open(w)
					work.push(w)
				} else if (rw.onStack) {
					rv.low = Math.min(rv.low, rw.index)
				}
				continue
			}
			work.pop()
			const parent = work[work.length - 1]
			if (parent !== undefined) {
				const rp = info.get(parent) as TarjanRec
				rp.low = Math.min(rp.low, rv.low)
			}
			if (rv.low !== rv.index) continue
			const scc: GraphNode[] = []
			let w: GraphNode
			do {
				w = stack.pop() as GraphNode
				;(info.get(w) as TarjanRec).onStack = false
				scc.push(w)
			} while (w !== v)
			if (scc.length > 1 || rv.adj.includes(v)) for (const n of scc) out.add(n)
		}
	}
	return out
}

// vim: ts=4
