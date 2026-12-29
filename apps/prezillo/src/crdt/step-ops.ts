// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Steps of a slide (`doc.sp`) and their entries (`doc.se`)
 *
 * Peers and newer clients may write anything: readers skip records they cannot use, and never
 * delete them.
 */

import { randomId } from '@cloudillo/core'
import type * as Y from 'yjs'

import type { ViewId } from './ids'
import type {
	StoredCamera,
	StoredChange,
	StoredEffect,
	StoredObject,
	StoredStep,
	StoredStepEntry,
	StoredTiming,
	YPrezilloDocument
} from './stored-types'

/** Of an entry without `d`, in ms */
export const DEFAULT_DURATION = 600
/** The longest start time, duration and wait; entries beyond are skipped as broken */
export const MAX_MS = 3_600_000
const MAX_REPEATS = 1000

// ============================================================================
// Entry keys
// ============================================================================

const CAMERA = '@camera'

export type EntryKey =
	| { kind: 'change'; stepId: string; objectId: string }
	| { kind: 'effect'; stepId: string; objectId: string; suffix: string }
	| { kind: 'camera'; stepId: string }

export const changeKey = (stepId: string, objectId: string): string => `${stepId}/${objectId}`
export const cameraKey = (stepId: string): string => `${stepId}/${CAMERA}`

/** `undefined` for a key format this client does not know */
export function parseEntryKey(key: string): EntryKey | undefined {
	const parts = key.split('/')
	if (parts.length < 2 || parts.length > 3 || parts.includes('')) return undefined
	const [stepId, target, suffix] = parts
	if (target === CAMERA && suffix === undefined) return { kind: 'camera', stepId }
	// Ids are base64url, so `@` is free for other special targets
	if (target.startsWith('@')) return undefined
	return suffix === undefined
		? { kind: 'change', stepId, objectId: target }
		: { kind: 'effect', stepId, objectId: target, suffix }
}

// ============================================================================
// Validation
// ============================================================================

interface EntryOfKind {
	change: StoredChange
	effect: StoredEffect
	camera: StoredCamera
}

type Fields = Record<string, unknown>

const isRecord = (v: unknown): v is Fields =>
	typeof v === 'object' && v !== null && !Array.isArray(v)
const isPair = (v: unknown): v is [number, number] =>
	Array.isArray(v) && v.length === 2 && v.every(Number.isFinite)
/** Absent, or a number from 0 to `max`: `Element.animate` throws on a negative duration */
const isAmount = (v: unknown, max = MAX_MS) =>
	v === undefined || (Number.isFinite(v) && (v as number) >= 0 && (v as number) <= max)

/** Fields of `set` that hold numbers; `null` (key absent) is checked before these */
const SET_CHECKS: Record<string, (v: unknown) => boolean> = {
	xy: isPair,
	wh: isPair,
	r: Number.isFinite,
	o: Number.isFinite,
	pts: (v) => Array.isArray(v) && v.every(isPair),
	s: (v) =>
		isRecord(v) &&
		[v.fo, v.so].every((n) => n === undefined || n === null || Number.isFinite(n)),
	ts: isRecord
}

function isSet(v: unknown): boolean {
	return (
		isRecord(v) &&
		Object.entries(SET_CHECKS).every(
			([key, check]) => v[key] === undefined || v[key] === null || check(v[key])
		)
	)
}

export function isStep(value: unknown): value is StoredStep {
	return (
		isRecord(value) &&
		typeof value.v === 'string' &&
		Number.isFinite(value.k) &&
		isAmount(value.w)
	)
}

/**
 * What a newer client may add passes, if it can still be played: an unknown curve as smooth, an
 * unknown effect as a fade, an unknown direction as the default one.
 */
export function isEntry<K extends EntryKey['kind']>(
	kind: K,
	value: unknown
): value is EntryOfKind[K] {
	if (!isRecord(value) || !isAmount(value.at) || !isAmount(value.d)) return false
	switch (kind) {
		case 'change':
			return isSet(value.set) && (value.p === undefined || isPair(value.p))
		case 'effect':
			return (
				typeof value.e === 'string' &&
				(value.m === undefined || value.m === 'in' || value.m === 'out') &&
				(value.dir === undefined || typeof value.dir === 'string') &&
				isAmount(value.n, MAX_REPEATS)
			)
		default:
			return (
				isPair(value.c) &&
				Number.isFinite(value.z) &&
				(value.z as number) > 0 &&
				(value.r === undefined || Number.isFinite(value.r))
			)
	}
}

/**
 * A stored change without what fails validation, so that an edit can build on it: fields this client
 * does not know stay. `undefined` if it is no record at all.
 */
export function repairChange(value: unknown): StoredChange | undefined {
	if (!isRecord(value)) return undefined
	if (isEntry('change', value)) return value
	const { at, d, p, set, ...rest } = value
	const repaired: Fields = { ...rest, set: {} }
	if (at !== undefined && isAmount(at)) repaired.at = at
	if (d !== undefined && isAmount(d)) repaired.d = d
	if (isPair(p)) repaired.p = p
	if (isRecord(set)) {
		repaired.set = Object.fromEntries(
			Object.entries(set).filter(
				([key, v]) => v === null || !Object.hasOwn(SET_CHECKS, key) || SET_CHECKS[key](v)
			)
		)
	}
	return repaired as unknown as StoredChange
}

// ============================================================================
// Steps
// ============================================================================

/** Code unit order, the same on every client */
const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** `patch` over `record`; an `undefined` value removes the key */
function patched<T extends object>(record: T, patch: Partial<T>): T {
	return Object.fromEntries(
		Object.entries({ ...record, ...patch }).filter(([, value]) => value !== undefined)
	) as T
}

/** The steps of a slide in order */
export function getSteps(
	doc: YPrezilloDocument,
	viewId: string
): Array<{ id: string; step: StoredStep }> {
	const steps: Array<{ id: string; step: StoredStep }> = []
	doc.sp.forEach((step, id) => {
		if (isStep(step) && step.v === viewId) steps.push({ id, step })
	})
	return steps.sort((a, b) => a.step.k - b.step.k || compareIds(a.id, b.id))
}

/**
 * Order key for a step placed at `index` among `steps`. Renumbers `steps` when their keys leave no
 * room there: equal ones of two clients inserting at once, or a float out of digits. Very large
 * keys have no room at the ends either.
 */
function orderKeyAt(
	doc: YPrezilloDocument,
	steps: Array<{ id: string; step: StoredStep }>,
	index: number
): number {
	const prev = steps[index - 1]?.step.k
	const next = steps[index]?.step.k
	const key =
		prev === undefined ? (next ?? 1) - 1 : next === undefined ? prev + 1 : (prev + next) / 2
	if ((prev === undefined || key > prev) && (next === undefined || key < next)) return key
	steps.forEach(({ id, step }, i) => {
		doc.sp.set(id, { ...step, k: i < index ? i : i + 1 })
	})
	return index
}

/** New step at the end */
export function createStep(yDoc: Y.Doc, doc: YPrezilloDocument, viewId: ViewId): string {
	const stepId = randomId()
	yDoc.transact(() => {
		const steps = getSteps(doc, viewId)
		doc.sp.set(stepId, { v: viewId, k: orderKeyAt(doc, steps, steps.length) })
	}, yDoc.clientID)
	return stepId
}

/** Copy of a step with all its entries, right after it */
export function duplicateStep(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	stepId: string
): string | undefined {
	const step = doc.sp.get(stepId)
	if (!isStep(step)) return undefined
	const copyId = randomId()
	yDoc.transact(() => {
		const steps = getSteps(doc, step.v)
		const index = steps.findIndex(({ id }) => id === stepId)
		doc.sp.set(copyId, { ...step, k: orderKeyAt(doc, steps, index + 1) })
		const sameObjects = new Map([...doc.o.keys()].map((id) => [id, id]))
		copyObjectEntries(doc, sameObjects, { stepMap: new Map([[stepId, copyId]]) })
	}, yDoc.clientID)
	return copyId
}

/** Delete a step with all its entries */
export function deleteStep(yDoc: Y.Doc, doc: YPrezilloDocument, stepId: string): void {
	yDoc.transact(() => {
		for (const key of [...doc.se.keys()]) {
			if (key.startsWith(`${stepId}/`)) doc.se.delete(key)
		}
		doc.sp.delete(stepId)
	}, yDoc.clientID)
}

/** Move a step within its slide. `toIndex` is its final index, as `SortableList.onReorder` passes. */
export function moveStep(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	stepId: string,
	toIndex: number
): void {
	const step = doc.sp.get(stepId)
	if (!isStep(step)) return
	yDoc.transact(() => {
		const steps = getSteps(doc, step.v)
		const others = steps.filter(({ id }) => id !== stepId)
		const index = Math.max(0, Math.min(toIndex, others.length))
		if (steps[index].id === stepId) return
		doc.sp.set(stepId, { ...step, k: orderKeyAt(doc, others, index) })
	}, yDoc.clientID)
}

/** Change how a step starts; an `undefined` value removes the field */
export function updateStep(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	stepId: string,
	patch: Partial<Pick<StoredStep, 'auto' | 'w'>>
): void {
	const step = doc.sp.get(stepId)
	if (!step) return
	yDoc.transact(() => {
		doc.sp.set(stepId, patched<StoredStep>(step, patch))
	}, yDoc.clientID)
}

// ============================================================================
// Entries
// ============================================================================

export interface StepEntries {
	changes: Map<string, StoredChange>
	/** Per object by start time, then key: Y.Map order differs between clients */
	effects: Map<string, Array<{ key: string; effect: StoredEffect }>>
	camera?: StoredCamera
}

const versions = new WeakMap<Y.Doc, { current: number }>()

/** Changes with every transaction, before anything in it is written */
function versionOf(yDoc: Y.Doc): { current: number } {
	const known = versions.get(yDoc)
	if (known) return known
	const version = { current: 0 }
	versions.set(yDoc, version)
	yDoc.on('beforeTransaction', () => {
		version.current++
	})
	return version
}

/** The only place that reads this private field of Yjs */
const isInTransaction = (yDoc: Y.Doc): boolean => yDoc._transaction !== null

/**
 * `compute`, called again only after a transaction, as data only changes inside one. Within one
 * nothing is kept: the data may still change, and observers run too late to tell.
 */
export function cachedByVersion<T>(yDoc: Y.Doc, compute: () => T): () => T {
	const version = versionOf(yDoc)
	let cached: { version: number; value: T } | undefined
	return () => {
		if (isInTransaction(yDoc)) return compute()
		if (cached?.version !== version.current) {
			cached = { version: version.current, value: compute() }
		}
		return cached.value
	}
}

type RawEntries = Array<[key: string, value: StoredStepEntry]>

/** The stored entries by step */
const entryIndexes = new WeakMap<YPrezilloDocument['se'], () => Map<string, RawEntries>>()

/** The stored entries of a step, not checked */
function rawEntries({ se }: YPrezilloDocument, stepId: string): RawEntries {
	const yDoc = se.doc as Y.Doc
	// The index would be built for this one call
	if (isInTransaction(yDoc)) {
		return [...se.entries()].filter(([key]) => key.startsWith(`${stepId}/`))
	}
	let index = entryIndexes.get(se)
	if (!index) {
		index = cachedByVersion(yDoc, () => {
			const byStep = new Map<string, RawEntries>()
			for (const [key, value] of se.entries()) {
				const id = key.split('/', 1)[0]
				const entries = byStep.get(id)
				if (entries) entries.push([key, value])
				else byStep.set(id, [[key, value]])
			}
			return byStep
		})
		entryIndexes.set(se, index)
	}
	return index().get(stepId) ?? []
}

/**
 * Whether a step shows a plain object by hand. If it is hidden on the slide itself, that is meant as
 * its state before that step, not as deleted. Reads `se` directly, as `getEntries` asks for this.
 */
function isShownByHand(doc: YPrezilloDocument, object: StoredObject, objectId: string): boolean {
	if (object.proto || !object.vi) return false
	return getSteps(doc, object.vi).some(({ id }) => {
		const entry = doc.se.get(changeKey(id, objectId))
		if (!isEntry('change', entry)) return false
		const { hid } = entry.set
		return hid !== undefined && hid !== true
	})
}

/**
 * The usable entries of a step. Skips those of objects missing from its slide, and effects that
 * show an object hidden on the slide itself (older versions delete an instance by hiding it),
 * except a plain object that some step shows by hand. `doc` is the real document. In a transaction
 * it scans all entries of the deck; if big edits get slow, update the index by observing `se`.
 */
export function getEntries(doc: YPrezilloDocument, stepId: string): StepEntries {
	const entries: StepEntries = { changes: new Map(), effects: new Map() }
	const step = doc.sp.get(stepId)
	if (!isStep(step)) return entries

	for (const [key, value] of rawEntries(doc, stepId)) {
		const parsed = parseEntryKey(key)
		if (!parsed) continue
		if (parsed.kind === 'camera') {
			if (isEntry('camera', value)) entries.camera = value
			continue
		}
		const { objectId } = parsed
		const object = doc.o.get(objectId)
		if (object?.vi !== step.v) continue
		if (parsed.kind === 'change') {
			if (isEntry('change', value)) entries.changes.set(objectId, value)
		} else if (isEntry('effect', value)) {
			if (value.m === 'in' && object.hid === true && !isShownByHand(doc, object, objectId)) {
				continue
			}
			const effects = entries.effects.get(objectId) ?? []
			effects.push({ key, effect: value })
			entries.effects.set(objectId, effects)
		}
	}
	for (const effects of entries.effects.values()) {
		effects.sort((a, b) => (a.effect.at ?? 0) - (b.effect.at ?? 0) || compareIds(a.key, b.key))
	}
	return entries
}

/** The `in` and `out` of an object's effects in a step, in time order */
export const inOuts = (entries: StepEntries, objectId: string) =>
	(entries.effects.get(objectId) ?? []).flatMap(({ effect }) => effect.m ?? [])

/**
 * Whether an object is hidden before `steps` because the first thing they do to its visibility is an
 * `in` effect. If they hide it by hand before that, it was visible. Showing it by hand says nothing.
 */
export function startsHidden(steps: StepEntries[], objectId: string): boolean {
	for (const entries of steps) {
		const first = inOuts(entries, objectId).at(0)
		if (first) return first === 'in'
		const set = entries.changes.get(objectId)?.set
		if (set?.hid === true || set?.v === false) return false
	}
	return false
}

/** Whether an effect in one of `steps` shows the object */
const hasInEffect = (
	doc: YPrezilloDocument,
	steps: ReturnType<typeof getSteps>,
	objectId: string
): boolean =>
	steps.some(({ id }) =>
		getEntries(doc, id)
			.effects.get(objectId)
			?.some(({ effect }) => effect.m === 'in')
	)

/**
 * `detached`, the plain object made of `instance`, without the `hid` of the template object if a step
 * shows the instance: on a plain object it would turn off the effects that do. Call it while the
 * object in `doc.o` is still the instance. If the first in/out effect is an `out`, the object is
 * visible from the slide's start after the detach; the format cannot store "hidden at first" there.
 */
export function dropInheritedHide(
	doc: YPrezilloDocument,
	objectId: string,
	instance: StoredObject,
	detached: StoredObject
): StoredObject {
	if (instance.hid !== undefined || detached.hid !== true || !instance.vi) return detached
	if (!hasInEffect(doc, getSteps(doc, instance.vi), objectId)) return detached
	return patched<StoredObject>(detached, { hid: undefined })
}

/**
 * Returns the key of the new entry. An effect that shows an object hidden on the slide unhides it,
 * unless a step shows it by hand: it is hidden until then.
 */
export function addEffect(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	stepId: string,
	objectId: string,
	effect: StoredEffect
): string {
	// Random, not a counter: two clients adding at once would pick the same key
	const key = `${stepId}/${objectId}/${randomId(4)}`
	yDoc.transact(() => {
		const object = doc.o.get(objectId)
		if (effect.m === 'in' && object?.hid === true && !isShownByHand(doc, object, objectId)) {
			doc.o.set(objectId, patched<StoredObject>(object, { hid: undefined }))
		}
		doc.se.set(key, effect)
	}, yDoc.clientID)
	return key
}

/** Change fields of an entry of any kind; an `undefined` value removes the field */
export function updateEntry(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	key: string,
	patch: Partial<StoredChange> | Partial<StoredEffect> | Partial<StoredCamera>
): void {
	const entry = doc.se.get(key)
	if (!entry) return
	yDoc.transact(() => {
		doc.se.set(key, patched<StoredStepEntry>(entry, patch))
	}, yDoc.clientID)
}

/**
 * Set the start times of entries, in the order of `keys`: all at 0, each at the end of the one
 * before (an endless effect counts once), or each 100 ms after the one before. Durations stay.
 */
export function arrangeTiming(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	keys: Iterable<string>,
	mode: 'together' | 'sequence' | 'cascade'
): void {
	yDoc.transact(() => {
		let at = 0
		for (const key of keys) {
			const entry = doc.se.get(key) as (StoredTiming & { n?: number }) | undefined
			if (!entry) continue
			updateEntry(yDoc, doc, key, { at: Math.min(at, MAX_MS) || undefined })
			if (mode === 'sequence') at += (entry.d ?? DEFAULT_DURATION) * (entry.n || 1)
			else if (mode === 'cascade') at += 100
		}
	}, yDoc.clientID)
}

export function deleteEntry(yDoc: Y.Doc, doc: YPrezilloDocument, key: string): void {
	yDoc.transact(() => {
		doc.se.delete(key)
	}, yDoc.clientID)
}

/** Stored fields a step records whole; everything else belongs to the base object */
export const CHANGE_FIELDS: readonly string[] = ['xy', 'wh', 'r', 'o', 'v', 'hid', 'pts', 'tf']
/** Stored fields a step records by sub-field */
export const CHANGE_STYLES: Record<string, readonly string[]> = {
	s: ['f', 'fg', 'fo', 's', 'so'],
	ts: ['fc']
}

/** A field, or a sub-field of `style`; `null` = key absent */
type ChangedField = [key: string, value: unknown, style?: string]

/** The fields of `set` that a step applies to `object` */
export function changedFields(object: StoredObject, set: Fields): ChangedField[] {
	const fields: ChangedField[] = []
	for (const key of CHANGE_FIELDS) {
		const value = set[key]
		if (value === undefined) continue
		// Only an instance can do without its box
		if (value === null && !object.proto && ['xy', 'wh', 'pts'].includes(key)) continue
		if (key === 'pts' && object.t === 'L' && value && (value as unknown[]).length !== 2) {
			continue
		}
		fields.push([key, value])
	}
	for (const [style, keys] of Object.entries(CHANGE_STYLES)) {
		const patch = set[style] as Fields | null | undefined
		if (patch === undefined) continue
		for (const key of keys) {
			const value = patch === null ? null : patch[key]
			if (value !== undefined) fields.push([key, value, style])
		}
	}
	return fields
}

/** The fields of a style in a `set`, where `null` stands for all of them */
const styleFields = (style: string, value: unknown): Fields =>
	value === null
		? Object.fromEntries(CHANGE_STYLES[style].map((field) => [field, null]))
		: { ...(value as Fields | undefined) }

/** The change with another `set`. A curve without a movement would play as a loop, so it goes too */
export function withSet(entry: StoredChange | undefined, set: Fields): StoredChange {
	const { p, ...rest } = entry ?? {}
	return { ...rest, ...(p && set.xy !== undefined && { p }), set }
}

/** Set a stored field, or delete it if the value is `undefined`; `null` is a value */
export function assign(target: Fields, key: string, value: unknown): void {
	if (value === undefined) delete target[key]
	else target[key] = value
}

/** Assign a field, or a sub-field of `style`; a style left empty is deleted */
export function assignIn(target: Fields, key: string, value: unknown, style?: string): void {
	if (!style) {
		assign(target, key, value)
		return
	}
	// A copy: the style may be the stored one
	const fields = styleFields(style, target[style])
	assign(fields, key, value)
	assign(target, style, Object.keys(fields).length ? fields : undefined)
}

/** A copy of `record` with the fields set, or removed if `null`; a style left empty is removed */
export function withFields(record: Fields, fields: ChangedField[]): Fields {
	const result = { ...record }
	for (const [key, value, style] of fields) assignIn(result, key, value ?? undefined, style)
	return result
}

/**
 * Before an instance is detached from its template object: write out what its change entries take
 * from the template, so that the steps keep their look. Call it inside the caller's transaction,
 * while the object still has its `proto`; `doc` is the real document.
 */
export function settleInherited(
	doc: YPrezilloDocument,
	objectId: string,
	proto: StoredObject | undefined
): void {
	const object = doc.o.get(objectId)
	if (!object?.vi || !proto) return
	const template = proto as unknown as Fields
	const gradient = proto.s?.fg
	/** The instance's own fields after the step */
	let own = object as unknown as Fields

	for (const { id } of getSteps(doc, object.vi)) {
		const key = changeKey(id, objectId)
		const entry = doc.se.get(key)
		if (!isEntry('change', entry)) continue
		const fields = changedFields(object, entry.set)
		own = withFields(own, fields)

		const settled = fields.flatMap(([field, value, style]): ChangedField[] => {
			const inherited = style
				? (template[style] as Fields | undefined)?.[field]
				: template[field]
			return value === null && inherited !== undefined ? [[field, inherited, style]] : []
		})
		if (gradient && fields.some(([field, , style]) => style === 's' && /^fg?$/.test(field))) {
			// An own fill hides the template's gradient, but only until the detach
			const { f, fg } = (own.s ?? {}) as Fields
			settled.push(['fg', fg ?? (f === undefined ? gradient : null), 's'])
		}
		if (!settled.length) continue

		const set: Fields = { ...entry.set }
		for (const [field, value, style] of settled) assignIn(set, field, value, style)
		doc.se.set(key, { ...entry, set })
	}
}

/**
 * Make what a step changes on objects the look of the whole slide: written to the objects, and
 * removed from the change entries of this and all earlier steps. Later steps and effects stay.
 * Hiding stays at the step if a later effect shows the object: hidden on the slide itself, it would
 * never appear. Showing stays there if effects would hide the object at this step without it.
 */
export function applyChangeToSlide(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	stepId: string,
	ids: Iterable<string>
): void {
	const step = doc.sp.get(stepId)
	if (!isStep(step)) return
	yDoc.transact(() => {
		const { changes } = getEntries(doc, stepId)
		const steps = getSteps(doc, step.v)
		const index = steps.findIndex(({ id }) => id === stepId)
		const earlier = steps.slice(0, index)
		const later = steps.slice(index + 1)
		const isHiddenByEffects = (id: string) => {
			const last = steps
				.slice(0, index + 1)
				.flatMap((s) => inOuts(getEntries(doc, s.id), id))
				.at(-1)
			if (last) return last === 'out'
			return startsHidden(
				later.map((s) => getEntries(doc, s.id)),
				id
			)
		}
		for (const id of ids) {
			const object = doc.o.get(id)
			const change = changes.get(id)
			if (!object || !change) continue

			const { hid } = change.set
			const keepsHide = hid === true && hasInEffect(doc, later, id)
			const shows = hid !== undefined && hid !== true
			// `getEntries` ignores some effects of a hidden object: see what they do once it is not
			if (shows && object.hid === true) {
				doc.o.set(id, patched<StoredObject>(object, { hid: undefined }))
			}
			const keepsShow = shows && isHiddenByEffects(id)
			const keepsHid = keepsHide || keepsShow
			const fields = changedFields(object, change.set).filter(
				([key]) => !(keepsHid && key === 'hid')
			)
			const updated = withFields(object as unknown as Fields, fields)
			doc.o.set(id, updated as unknown as StoredObject)
			if (keepsHid) doc.se.set(changeKey(stepId, id), withSet(change, { hid }))
			else doc.se.delete(changeKey(stepId, id))

			const removed = fields.map(([key, , style]): ChangedField => [key, null, style])
			for (const { id: earlierId } of earlier) {
				const key = changeKey(earlierId, id)
				const entry = doc.se.get(key)
				if (!isEntry('change', entry)) continue
				const set = withFields(entry.set, removed)
				if (Object.keys(set).length === 0) {
					doc.se.delete(key)
					continue
				}
				doc.se.set(key, withSet(entry, set))
			}
		}
	}, yDoc.clientID)
}

/** `null` removes the camera of the step */
export function setCamera(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	stepId: string,
	camera: StoredCamera | null
): void {
	yDoc.transact(() => {
		if (camera) doc.se.set(cameraKey(stepId), camera)
		else doc.se.delete(cameraKey(stepId))
	}, yDoc.clientID)
}

/** Delete the entries of objects in all steps. Call it inside the caller's transaction. */
export function deleteObjectEntries(doc: YPrezilloDocument, ids: Iterable<string>): void {
	const doomed = new Set(ids)
	for (const key of [...doc.se.keys()]) {
		// Not `parseEntryKey`: the object's entries in a newer key format go too
		if (doomed.has(key.split('/')[1])) doc.se.delete(key)
	}
}

/**
 * Copy objects' entries to their copies (`idMap`: old to new id), inside the caller's transaction.
 * With `stepMap` (old to new id) the copies go to the mapped steps, which also get the cameras;
 * other steps are left out. Without it they stay in the same steps.
 * `offset` moves the recorded positions by [dx, dy].
 */
export function copyObjectEntries(
	doc: YPrezilloDocument,
	idMap: ReadonlyMap<string, string>,
	options: { stepMap?: ReadonlyMap<string, string>; offset?: [number, number] } = {}
): void {
	const { stepMap, offset } = options
	for (const [key, entry] of [...doc.se.entries()]) {
		const parsed = parseEntryKey(key)
		if (!parsed) continue
		const stepId = stepMap ? stepMap.get(parsed.stepId) : parsed.stepId
		if (!stepId) continue
		if (parsed.kind === 'camera') {
			if (stepMap) doc.se.set(cameraKey(stepId), entry)
			continue
		}
		const objectId = idMap.get(parsed.objectId)
		if (!objectId) continue
		if (parsed.kind === 'effect') {
			doc.se.set(`${stepId}/${objectId}/${parsed.suffix}`, entry)
			continue
		}
		let copy = entry
		if (offset && isEntry('change', entry) && isPair(entry.set.xy)) {
			const [x, y] = entry.set.xy
			copy = { ...entry, set: { ...entry.set, xy: [x + offset[0], y + offset[1]] } }
		}
		doc.se.set(changeKey(stepId, objectId), copy)
	}
}

// vim: ts=4
