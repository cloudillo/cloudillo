// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * A slide as it looks after some of its steps
 *
 * `createStepDoc` and `createPositionDoc` return the document with `o` replaced by a facade, so that
 * all readers and operations work on a step without knowing about steps.
 */

import { type DeltaOp, deltaToLines } from '@cloudillo/canvas-text'
import type * as Y from 'yjs'

import { toViewId } from './ids'
import { detachedObject, resolveRichText } from './prototype-ops'
import { getObjectsInViewInZOrder } from './queries'
import {
	addEffect,
	assign,
	assignIn,
	CHANGE_FIELDS,
	CHANGE_STYLES,
	cachedByVersion,
	changedFields,
	changeKey,
	deleteObjectEntries,
	dropInheritedHide,
	getEntries,
	getSteps,
	inOuts,
	repairChange,
	type StepEntries,
	startsHidden,
	withFields,
	withSet
} from './step-ops'
import type { StoredCamera, StoredObject, YPrezilloDocument } from './stored-types'

type Fields = Record<string, unknown>

/** Stored values are JSON; another key order counts as a change, which does no harm */
const isSame = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

// ============================================================================
// State after a number of steps
// ============================================================================

/** What the state of a slide's objects depends on, besides the objects */
interface Timeline {
	steps: Array<{ id: string; entries: StepEntries }>
	protoIds: Set<string>
}

function readTimeline(doc: YPrezilloDocument, viewId: string): Timeline {
	const protoIds = new Set<string>()
	doc.tpo.forEach((ids) => {
		for (const id of ids.toArray()) protoIds.add(id)
	})
	return {
		steps: getSteps(doc, viewId).map(({ id }) => ({ id, entries: getEntries(doc, id) })),
		protoIds
	}
}

interface StateOptions {
	/** For playback: what steps hide or show is expressed by `hid` alone, see `createPositionDoc` */
	fold?: boolean
	/** Leave out what the last of the steps changes, but not its effects */
	skipLastChange?: boolean
}

/**
 * v0.8.23 and older delete an instance by hiding it on the slide, and leave its entries: a step that
 * shows it again must not bring it back. One that a step shows first was hidden on purpose.
 */
function isDeletedInstance({ steps }: Timeline, id: string, raw: StoredObject): boolean {
	if (!raw.proto || raw.hid !== true) return false
	const hides = steps.flatMap(({ entries }) => {
		const hid = entries.changes.get(id)?.set.hid
		const byEffect = inOuts(entries, id).map((m) => m === 'out')
		return hid === undefined ? byEffect : [...byEffect, hid === true]
	})
	return hides[0] === true
}

/** The record of an object of the slide after the first `count` steps; `raw` itself if no step uses it */
function stateAfter(
	doc: YPrezilloDocument,
	timeline: Timeline,
	id: string,
	raw: StoredObject,
	count: number,
	{ fold, skipLastChange }: StateOptions = {}
): StoredObject {
	const { steps } = timeline
	if (!steps.some(({ entries }) => entries.changes.has(id) || entries.effects.has(id))) return raw

	let record = { ...raw } as unknown as Fields
	// Without the key an instance would inherit the template's value
	const setHidden = (hidden: boolean) => {
		if (hidden || raw.proto) record.hid = hidden
		else delete record.hid
	}
	const setVisible = () => {
		if (raw.proto) record.v = true
		else delete record.v
	}

	const allEntries = steps.map(({ entries }) => entries)
	if (startsHidden(allEntries, id)) setHidden(true)
	steps.slice(0, Math.max(0, count)).forEach(({ entries }, index) => {
		const last = inOuts(entries, id).at(-1)
		if (last) setHidden(last === 'out')
		if (last === 'in' && fold) setVisible()
		// After the effects, so that hiding or showing by hand wins over an effect of the same step
		const change = entries.changes.get(id)
		if (change && !(skipLastChange && index === count - 1)) {
			record = withFields(record, changedFields(raw, change.set))
		}
	})
	if (isDeletedInstance(timeline, id, raw)) record.hid = true

	if (fold) {
		const allInOuts = allEntries.flatMap((entries) => inOuts(entries, id))
		const sets = steps.flatMap(({ entries }): Fields[] => {
			const set = entries.changes.get(id)?.set
			return set ? [set] : []
		})
		const shown =
			allInOuts.includes('in') || sets.some(({ v }) => v !== undefined && v !== false)
		const touched =
			allInOuts.length > 0 || sets.some(({ v, hid }) => v !== undefined || hid !== undefined)
		if (raw.v === false ? shown : touched) {
			const proto = raw.proto ? doc.o.get(raw.proto) : undefined
			const hidden = (record.v ?? proto?.v) === false || (record.hid ?? proto?.hid) === true
			setVisible()
			setHidden(hidden)
		}
	}
	return record as unknown as StoredObject
}

/** Whether steps of the slide can change the object */
const isSteppable = (timeline: Timeline, viewId: string, id: string, raw: StoredObject) =>
	raw.vi === viewId && !timeline.protoIds.has(id)

/** The camera after the first `stepCount` steps; `undefined` = the whole slide */
export function getCameraAt(
	doc: YPrezilloDocument,
	viewId: string,
	stepCount: number
): StoredCamera | undefined {
	let camera: StoredCamera | undefined
	for (const { id } of getSteps(doc, viewId).slice(0, Math.max(0, stepCount))) {
		camera = getEntries(doc, id).camera ?? camera
	}
	return camera
}

// ============================================================================
// Facade of `doc.o`
// ============================================================================

interface Snapshot {
	timeline: Timeline
	records: Map<string, StoredObject>
}

/**
 * The part of `Y.Map` that prezillo uses on `doc.o`: `get has forEach entries keys values size toJSON
 * observeDeep unobserveDeep set delete`.
 */
function createFacade(
	doc: YPrezilloDocument,
	viewId: string,
	state: (timeline: Timeline, id: string, raw: StoredObject) => StoredObject,
	writes: Pick<Y.Map<StoredObject>, 'set' | 'delete'>
): Y.Map<StoredObject> {
	// Each `get` in a transaction rereads all entries; index them by object if big edits get slow
	const snapshot = cachedByVersion(
		doc.o.doc as Y.Doc,
		(): Snapshot => ({ timeline: readTimeline(doc, viewId), records: new Map() })
	)
	const read = ({ timeline, records }: Snapshot, id: string, raw: StoredObject) => {
		let record = records.get(id)
		if (!record) {
			record = isSteppable(timeline, viewId, id, raw) ? state(timeline, id, raw) : raw
			records.set(id, record)
		}
		return record
	}
	const list = (): Array<[string, StoredObject]> => {
		const now = snapshot()
		return [...doc.o.entries()].map(([id, raw]) => [id, read(now, id, raw)])
	}

	const facade = {
		get(id: string) {
			const raw = doc.o.get(id)
			return raw && read(snapshot(), id, raw)
		},
		has: (id: string) => doc.o.has(id),
		get size() {
			return doc.o.size
		},
		keys: () => doc.o.keys(),
		entries: () => list().values(),
		values: () =>
			list()
				.map(([, record]) => record)
				.values(),
		forEach(fn: (record: StoredObject, id: string, map: Y.Map<StoredObject>) => void) {
			for (const [id, record] of list()) fn(record, id, map)
		},
		toJSON: () => Object.fromEntries(list()),
		observeDeep(fn: Parameters<Y.Map<StoredObject>['observeDeep']>[0]) {
			for (const root of [doc.o, doc.sp, doc.se]) root.observeDeep(fn)
		},
		unobserveDeep(fn: Parameters<Y.Map<StoredObject>['observeDeep']>[0]) {
			for (const root of [doc.o, doc.sp, doc.se]) root.unobserveDeep(fn)
		},
		...writes
	}
	const map = facade as unknown as Y.Map<StoredObject>
	return map
}

/**
 * The slide after its first `stepCount` steps, for playback; read-only. 0 = before the first step.
 *
 * Readers drop an object with `v: false`, which would unmount it. So for objects that steps show or
 * hide, `hid` alone tells whether they are hidden. One with `v: false` that no step shows stays
 * dropped.
 */
export function createPositionDoc(
	doc: YPrezilloDocument,
	viewId: string,
	stepCount: number
): YPrezilloDocument {
	const readOnly = () => {
		throw new Error('A position document is read-only')
	}
	const o = createFacade(
		doc,
		viewId,
		(timeline, id, raw) => stateAfter(doc, timeline, id, raw, stepCount, { fold: true }),
		{ set: readOnly, delete: readOnly }
	)
	return { ...doc, o }
}

// ============================================================================
// Writing at a step
// ============================================================================

/**
 * Call `changed` for each field that differs. Styles are compared by sub-field, whose `style` is
 * the key of the style.
 */
function diff(
	before: Fields,
	after: Fields,
	changed: (key: string, value: unknown, style?: string) => void,
	style?: string
): void {
	for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
		if (isSame(before[key], after[key])) continue
		if (!style && Object.hasOwn(CHANGE_STYLES, key)) {
			diff((before[key] ?? {}) as Fields, (after[key] ?? {}) as Fields, changed, key)
		} else changed(key, after[key], style)
	}
}

/**
 * The document to edit a step with: shows the slide after the step, and records in the step what a
 * step can change. Everything else goes to the base object, and so do edits of an object that first
 * appears at the step. Without the step (a peer deleted it) it is the base document.
 */
export function createStepDoc(
	doc: YPrezilloDocument,
	viewId: string,
	stepId: string
): YPrezilloDocument {
	const yDoc = doc.o.doc as Y.Doc
	/** Objects added through this document, by transaction */
	const added = new WeakMap<Y.Transaction, Set<string>>()

	const state = (timeline: Timeline, id: string, raw: StoredObject, options?: StateOptions) => {
		const count = timeline.steps.findIndex((step) => step.id === stepId) + 1
		return count ? stateAfter(doc, timeline, id, raw, count, options) : raw
	}

	/** A new object, visible in the base: its hidden state may come from the step it was copied at */
	const add = (id: string, next: StoredObject, transaction: Y.Transaction) => {
		const { hid: _hid, ...record } = next
		if (record.v === false) delete record.v
		doc.o.set(id, record as StoredObject)
		// `addObject` sets a text twice: it is still new, but has its effect
		const ids = added.get(transaction) ?? new Set<string>()
		added.set(transaction, ids)
		if (!ids.has(id)) addEffect(yDoc, doc, stepId, id, { e: 'fade', m: 'in' })
		ids.add(id)
	}

	const change = (
		id: string,
		raw: StoredObject,
		current: StoredObject,
		next: StoredObject,
		timeline: Timeline
	) => {
		// With the effects of this step: setting back what they show is no change either
		const prior = state(timeline, id, raw, { skipLastChange: true }) as unknown as Fields
		const key = changeKey(stepId, id)
		const stored = doc.se.get(key)
		// Of a broken one everything usable stays
		const entry = repairChange(stored)
		const base = { ...raw } as unknown as Fields
		const set: Fields = { ...entry?.set }
		let baseChanged = false
		let setChanged = false

		// Hidden until this step's entrance: there is nothing it could move from, so all but hiding
		// is an edit of the slide. Not with a change stored up to here, which would mask the slide.
		const index = timeline.steps.findIndex((step) => step.id === stepId)
		const earlier = timeline.steps.slice(0, index)
		const appearsHere =
			stored === undefined &&
			!earlier.some(
				({ entries }) => entries.changes.has(id) || inOuts(entries, id).length > 0
			) &&
			inOuts(timeline.steps[index].entries, id).at(0) === 'in'

		diff(current as unknown as Fields, next as unknown as Fields, (field, value, style) => {
			const isStepField =
				(style ? CHANGE_STYLES[style] : CHANGE_FIELDS).includes(field) &&
				(!appearsHere || field === 'hid' || field === 'v')
			if (!isStepField) {
				assignIn(base, field, value, style)
				baseChanged = true
				return
			}
			const before = style ? (prior[style] as Fields | undefined)?.[field] : prior[field]
			assignIn(set, field, isSame(value, before) ? undefined : (value ?? null), style)
			setChanged = true
		})

		if (baseChanged) doc.o.set(id, base as unknown as StoredObject)
		if (!setChanged) return
		if (!Object.keys(set).length) {
			// A broken one is not ours to delete
			if (entry === stored) doc.se.delete(key)
			return
		}
		doc.se.set(key, withSet(entry, set))
	}

	/** Attached to or detached from a template: goes to the base, without what the steps changed */
	const changeProto = (
		id: string,
		raw: StoredObject,
		current: StoredObject,
		next: StoredObject,
		timeline: Timeline
	) => {
		const proto = raw.proto ? doc.o.get(raw.proto) : undefined
		const start = (record: StoredObject) =>
			(next.proto ? { ...record } : detachedObject(record, proto)) as unknown as Fields
		const base = start(raw)
		diff(start(current), next as unknown as Fields, (key, value, style) => {
			assignIn(base, key, value, style)
		})
		// The template may be gone, and a plain object needs its box
		if (!next.proto) {
			base.xy ??= next.xy
			base.wh ??= next.wh
		}
		const plain = base as unknown as StoredObject
		const stored = next.proto ? plain : dropInheritedHide(doc, id, raw, plain)
		doc.o.set(id, stored)
		// The step may have relied on the template: "key absent" meant its value until now
		const now = state(timeline, id, stored)
		const { hid, v } = now
		change(id, stored, now, { ...next, hid, v } as StoredObject, timeline)
	}

	const write = (id: string, next: StoredObject, transaction: Y.Transaction) => {
		const timeline = readTimeline(doc, viewId)
		const raw = doc.o.get(id)
		if (timeline.protoIds.has(id) || !timeline.steps.some((step) => step.id === stepId)) {
			doc.o.set(id, next)
		} else if (raw && raw.vi !== next.vi) {
			const record = { ...next } as unknown as Fields
			if (raw.vi === viewId) {
				// Read through this document, so they may be the step's
				assign(record, 'hid', raw.hid)
				assign(record, 'v', raw.v)
			}
			deleteObjectEntries(doc, [id])
			doc.o.set(id, record as unknown as StoredObject)
		} else if (next.vi !== viewId) {
			doc.o.set(id, next)
		} else if (!raw || added.get(transaction)?.has(id)) {
			if (next.proto) doc.o.set(id, next)
			else add(id, next, transaction)
		} else {
			const current = state(timeline, id, raw)
			if (raw.proto !== next.proto) changeProto(id, raw, current, next, timeline)
			else change(id, raw, current, next, timeline)
		}
	}

	const o = createFacade(doc, viewId, state, {
		set(id, next) {
			yDoc.transact((transaction) => write(id, next, transaction), yDoc.clientID)
			return next
		},
		delete(id) {
			yDoc.transact(() => {
				doc.o.delete(id)
			}, yDoc.clientID)
		}
	})
	return { ...doc, o }
}

// ============================================================================
// Positions
// ============================================================================

/** A state the show stops at */
export interface StepPosition {
	/** Number of steps entered */
	steps: number
	/** The step entered last; absent before the first one */
	stepId?: string
	/**
	 * How many lines are shown of the texts this step shows by paragraph; other texts are whole.
	 * Blank lines count, but the show does not stop at them.
	 */
	paragraphs?: Array<{ id: string; shown: number }>
}

/** Of the texts by paragraph of a slide: a position holds one record per text */
const MAX_PARAGRAPH_RECORDS = 10_000

/**
 * The positions of a slide by index; 0 = before the first step. A step with too many paragraphs is
 * one position that shows its texts whole.
 */
export function buildPositions(doc: YPrezilloDocument, viewId: string): StepPosition[] {
	const positions: StepPosition[] = [{ steps: 0 }]
	const isStop = ({ listType, runs }: ReturnType<typeof deltaToLines>[number]) =>
		!!listType || runs.some(({ text }) => text.trim() !== '')
	let budget = MAX_PARAGRAPH_RECORDS
	getSteps(doc, viewId).forEach(({ id: stepId }, index) => {
		const steps = index + 1
		const paraIds = new Set<string>()
		getEntries(doc, stepId).effects.forEach((effects, id) => {
			if (effects.some(({ effect }) => effect.e === 'para')) paraIds.add(id)
		})
		// One text after the other, in z-order
		const texts = paraIds.size
			? getObjectsInViewInZOrder(createPositionDoc(doc, viewId, steps), toViewId(viewId))
					.filter(({ id, type }) => type === 'text' && paraIds.has(id))
					.map(({ id }) => {
						const delta = resolveRichText(doc, id)?.toDelta() ?? []
						const lines = deltaToLines(delta as DeltaOp[])
						const stops = lines.flatMap((line, i) => (isStop(line) ? [i + 1] : []))
						return { id, stops: stops.length ? stops : [lines.length] }
					})
			: []
		const total = texts.reduce((sum, { stops }) => sum + stops.length, 0)
		const records = total * texts.length
		if (!texts.length || records > budget) {
			positions.push({ steps, stepId })
			return
		}
		budget -= records
		for (let stop = 1; stop <= total; stop++) {
			let left = stop
			const paragraphs = texts.map(({ id, stops }) => {
				const own = Math.min(left, stops.length)
				left -= own
				return { id, shown: stops[own - 1] ?? 0 }
			})
			positions.push({ steps, stepId, paragraphs })
		}
	})
	return positions
}

/**
 * A position that stays on its step when other steps of the slide change. Paragraphs edited inside
 * the running step still shift it, anchor them in the text if that matters.
 */
export interface PositionAnchor {
	/** Where it was; holds if there is no `stepId` (start of the slide, older client) */
	position: number
	stepId?: string
	/** Index among the positions of the step; absent = 0 */
	paragraph?: number
}

const isIndex = (value: unknown): value is number =>
	Number.isInteger(value) && (value as number) >= 0

/** A position as a peer sends it, which may be anything; what is not valid is `undefined` */
export function readPeerPosition({
	step,
	stepId,
	para
}: {
	step?: unknown
	stepId?: unknown
	para?: unknown
}): { step?: number; stepId?: string; para?: number } {
	return {
		step: isIndex(step) ? step : undefined,
		stepId: typeof stepId === 'string' ? stepId : undefined,
		para: isIndex(para) ? para : undefined
	}
}

const clampPosition = (positions: StepPosition[], position: number) =>
	Math.max(0, Math.min(position, positions.length - 1))

export function anchorAt(positions: StepPosition[], position: number): PositionAnchor {
	const at = clampPosition(positions, position)
	const stepId = positions[at]?.stepId
	if (!stepId) return { position: at }
	const paragraph = at - positions.findIndex((p) => p.stepId === stepId)
	return { position: at, stepId, ...(paragraph && { paragraph }) }
}

export function resolvePosition(
	positions: StepPosition[],
	{ position, stepId, paragraph = 0 }: PositionAnchor
): number {
	if (!stepId) return clampPosition(positions, position)
	const own = positions.flatMap((p, index) => (p.stepId === stepId ? [index] : []))
	// Gone: the end of the step before it, so that nothing appears unasked
	if (!own.length) return clampPosition(positions, position - paragraph - 1)
	return own[Math.min(paragraph, own.length - 1)]
}

// vim: ts=4
