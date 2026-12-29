// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Hooks of a slide that is shown at a position: what its steps say, playing a step when the position
 * goes up, and the clock of automatic steps.
 */

import { usePrefersReducedMotion } from '@cloudillo/react'
import * as React from 'react'
import type * as Y from 'yjs'

import { endlessOf } from '../animation/keyframes'
import { type Playback, playStep, type SlideState } from '../animation/play'
import type { StepPosition, StoredCamera, ViewId, ViewNode, YPrezilloDocument } from '../crdt'
import { buildPositions, cachedByVersion, getEntries, getSteps, resolveObject } from '../crdt'

/** What a slide needs to know about all of its steps */
export interface SlideSteps {
	/** By position */
	positions: StepPosition[]
	/** By number of steps entered; `null` = the whole slide */
	cameras: Array<StoredCamera | null>
	/** Objects highlighted by the step just entered, by number of steps entered */
	highlights: string[][]
	/** Objects that some step shows */
	shown: string[]
	/** The largest width and height of the objects that steps resize */
	maxSizes: Array<[id: string, size: [number, number]]>
}

function readSlideSteps(doc: YPrezilloDocument, viewId: ViewId): SlideSteps {
	const cameras: SlideSteps['cameras'] = [null]
	const highlights: string[][] = [[]]
	const shown = new Set<string>()
	const maxSizes = new Map<string, [number, number]>()

	for (const { id: stepId } of getSteps(doc, viewId)) {
		const { changes, effects, camera } = getEntries(doc, stepId)
		cameras.push(camera ?? cameras[cameras.length - 1])

		const highlighted: string[] = []
		effects.forEach((list, id) => {
			if (list.some(({ effect }) => effect.e === 'highlight')) highlighted.push(id)
			if (list.some(({ effect }) => effect.m === 'in')) shown.add(id)
		})
		highlights.push(highlighted)

		changes.forEach(({ set }, id) => {
			const { hid, v, wh } = set
			if ((hid !== undefined && hid !== true) || (v !== undefined && v !== false)) {
				shown.add(id)
			}
			if (Array.isArray(wh)) {
				const base = resolveObject(doc, id as Parameters<typeof resolveObject>[1])
				const [w, h] = maxSizes.get(id) ?? [base?.width ?? 0, base?.height ?? 0]
				maxSizes.set(id, [Math.max(w, wh[0]), Math.max(h, wh[1])])
			}
		})
	}

	return {
		positions: buildPositions(doc, viewId),
		cameras,
		highlights,
		shown: [...shown],
		maxSizes: [...maxSizes]
	}
}

/** The steps of a slide, kept current; `null` for no slide */
export function useSlideSteps(doc: YPrezilloDocument, viewId: ViewId | null): SlideSteps | null {
	const subscribe = React.useCallback(
		(onChange: () => void) => {
			if (!viewId) return () => {}
			// Texts for their paragraphs, containers for the z-order
			const roots = [doc.sp, doc.se, doc.o, doc.rt, doc.ch, doc.r]
			for (const root of roots) root.observeDeep(onChange)
			return () => {
				for (const root of roots) root.unobserveDeep(onChange)
			}
		},
		[doc, viewId]
	)
	// A string, so that an unrelated change does not re-render. React asks for it on every render, so
	// it is kept until the next transaction
	const getSnapshot = React.useMemo(() => {
		if (!viewId) return () => ''
		return cachedByVersion(doc.sp.doc as Y.Doc, () =>
			JSON.stringify(readSlideSteps(doc, viewId))
		)
	}, [doc, viewId])
	const json = React.useSyncExternalStore(subscribe, getSnapshot)
	return React.useMemo(() => (json ? (JSON.parse(json) as SlideSteps) : null), [json])
}

/** The longest delay `setTimeout` takes; it fires at once on a longer one */
const MAX_TIMEOUT_MS = 2 ** 31 - 1

/**
 * Call `run` at the time `at`; `undefined` = never. A render does not start the wait again, a new
 * `key` does: two positions can have the same time.
 *
 * With a new `key`, a time that has passed runs at once. Set later under the same `key` it never
 * runs: someone made the next step automatic while the show was waiting, and it must not jump.
 */
export function useRunAt(at: number | undefined, run: () => void, key: unknown): void {
	const runRef = React.useRef(run)
	runRef.current = run
	// No caller can pass this first key
	const last = React.useRef<{ key: unknown; scheduled: boolean }>({ key: {}, scheduled: false })
	React.useEffect(() => {
		const late =
			at !== undefined &&
			at <= Date.now() &&
			last.current.key === key &&
			!last.current.scheduled
		last.current = { key, scheduled: at !== undefined && !late }
		if (at === undefined || late) return
		const delay = Math.max(0, Math.min(at - Date.now(), MAX_TIMEOUT_MS))
		const timer = setTimeout(() => runRef.current(), delay)
		return () => clearTimeout(timer)
	}, [at, key])
}

export interface SlidePlaybackOptions {
	/** The `<svg>` of the slide */
	rootRef: React.RefObject<Element | null>
	doc: YPrezilloDocument
	view: ViewNode
	/** `undefined` = the slide is not shown at a position */
	position: number | undefined
	/** The step entered last at `position` */
	stepId: string | undefined
	/** What is rendered at `position` */
	state: SlideState
	/** Play the step when `position` goes up by one */
	animate?: boolean
	/** The slide is on show, so endless effects run, also those of a step that is not played */
	live?: boolean
	/** A change ends what is playing, except endless effects */
	finishTick?: number
}

export function useSlidePlayback({
	rootRef,
	doc,
	view,
	position,
	stepId,
	state,
	animate,
	live = false,
	finishTick
}: SlidePlaybackOptions): void {
	const reducedMotion = usePrefersReducedMotion()
	const playback = React.useRef<Playback | null>(null)
	// Not live yet, so that a mount counts as an arrival
	const shown = React.useRef({ viewId: view.id, position, stepId, state, live: false })
	const finished = React.useRef(finishTick)

	// Before the next effect: a finish that comes with a new position is meant for the old one
	React.useLayoutEffect(() => {
		if (finished.current === finishTick) return
		finished.current = finishTick
		playback.current?.finish()
	}, [finishTick])

	// After every render, because the next step starts from what was rendered last
	React.useLayoutEffect(() => {
		const prev = shown.current
		shown.current = { viewId: view.id, position, stepId, state, live }

		const sameView = prev.viewId === view.id
		// Another paragraph of the step, or steps before it came or went: it goes on
		if (sameView && prev.stepId === stepId && prev.live === live) return
		const isNext =
			sameView &&
			prev.position !== undefined &&
			position !== undefined &&
			position === prev.position + 1

		playback.current?.cancel()
		playback.current = null
		const plays = isNext && animate
		if (!(plays || live) || !stepId || !rootRef.current) return
		const entries = getEntries(doc, stepId)
		playback.current = playStep({
			root: rootRef.current,
			view,
			before: plays ? prev.state : state,
			after: state,
			entries: plays ? entries : endlessOf(entries),
			reducedMotion
		})
		// The step is over, and so is the wait for the start of its endless effects
		if (!plays) playback.current.finish()
	})

	React.useLayoutEffect(
		() => () => {
			playback.current?.cancel()
			playback.current = null
		},
		[]
	)
}

// vim: ts=4
