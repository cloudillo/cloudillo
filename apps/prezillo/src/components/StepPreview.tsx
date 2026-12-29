// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Plays a step, or all from it on, over the slide on the canvas: the slide of the show, laid exactly
 * there and removed at the end. Local only.
 *
 * Escape ends it. A click ends the preview of one step too; with `toEnd` it goes on, as in the show.
 */

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { autoStartAt, positionDuration } from '../animation/duration'
import {
	type Bounds,
	buildPositions,
	getSteps,
	type ViewNode,
	type YPrezilloDocument
} from '../crdt'
import { useRunAt } from '../hooks/useSlidePlayback'
import { PresentationSlide } from './PresentationMode'

export interface StepPreviewProps {
	/** The real document */
	doc: YPrezilloDocument
	view: ViewNode
	stepId: string
	/** Go on to the last step, else only this one */
	toEnd: boolean
	/** The canvas in the window; nothing is drawn outside of it */
	canvas: Bounds
	/** The slide, relative to the canvas */
	rect: Bounds
	onEnd: () => void
	ownerTag?: string
	token?: string
	sourceFileId?: string
}

/** The state before the step is seen this long; it also gathers the edits of a held spin button */
const LEAD_IN_MS = 250
/** The result is seen this long */
const HOLD_MS = 500
/** Between the paragraphs of a text, which wait for a click in the show */
const PARAGRAPH_MS = 600

const NEXT_KEYS = [' ', 'Enter', 'ArrowRight', 'ArrowDown', 'PageDown']

/** Give it a new `key` to play again */
export function StepPreview({
	doc,
	view,
	stepId,
	toEnd,
	canvas,
	rect,
	onEnd,
	ownerTag,
	token,
	sourceFileId
}: StepPreviewProps) {
	const { t } = useTranslation()
	const rootRef = React.useRef<HTMLDivElement>(null)
	// As at the start: an edit made meanwhile must not move the end
	const [{ positions, start, last }] = React.useState(() => {
		const positions = buildPositions(doc, view.id)
		const n = getSteps(doc, view.id).findIndex(({ id }) => id === stepId) + 1
		// A step with a text by paragraph has several positions
		const own = positions.flatMap(({ steps }, index) => (steps === n ? [index] : []))
		return {
			positions,
			start: Math.max(0, own[0] - 1),
			last: toEnd ? positions.length - 1 : own[own.length - 1]
		}
	})
	const [current, setCurrent] = React.useState(() => ({
		position: start,
		endsAt: Date.now() + LEAD_IN_MS
	}))
	const [finishTick, setFinishTick] = React.useState(0)
	const { position, endsAt } = current

	function advance() {
		if (position >= last) {
			onEnd()
			return
		}
		setCurrent({
			position: position + 1,
			endsAt: Date.now() + positionDuration(doc, view.id, positions, position + 1)
		})
	}

	function handleNext() {
		if (!toEnd) {
			onEnd()
		} else if (position > start && Date.now() < endsAt) {
			setCurrent({ position, endsAt: Date.now() })
			setFinishTick((n) => n + 1)
		} else {
			advance()
		}
	}

	/** When it goes on by itself; `undefined` = by click */
	function continuesAt(): number | undefined {
		if (position === start) return endsAt
		if (position >= last) return endsAt + HOLD_MS
		if (!toEnd && positions[position + 1].steps === positions[position].steps) {
			return endsAt + PARAGRAPH_MS
		}
		return autoStartAt(doc, view.id, positions, position, endsAt)
	}

	function handleKeyDown(e: KeyboardEvent) {
		const focused = document.activeElement
		if (e.key === 'Escape') onEnd()
		else if (
			toEnd &&
			NEXT_KEYS.includes(e.key) &&
			// A focused field or button elsewhere keeps its keys
			(focused === document.body || rootRef.current?.contains(focused))
		) {
			if (!e.repeat) handleNext()
		} else return
		// In the capture phase: the editor does not get it
		e.preventDefault()
		e.stopPropagation()
	}

	const keyDownRef = React.useRef(handleKeyDown)
	keyDownRef.current = handleKeyDown

	useRunAt(continuesAt(), advance, position)

	React.useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => keyDownRef.current(e)
		window.addEventListener('keydown', onKeyDown, true)
		return () => window.removeEventListener('keydown', onKeyDown, true)
	}, [])

	// Only a run that takes keys takes the focus: one after an edit must leave it in the panel
	React.useLayoutEffect(() => {
		const root = rootRef.current
		if (!toEnd || !root) return
		const before = document.activeElement
		root.focus({ preventScroll: true })
		return () => {
			const focused = document.activeElement
			if (focused !== root && focused !== document.body) return
			if (before instanceof HTMLElement) before.focus({ preventScroll: true })
		}
	}, [toEnd])

	return (
		<div
			ref={rootRef}
			className="c-step-preview"
			role="application"
			aria-label={
				toEnd
					? t('Playing the steps: click or press Space for the next one, Escape to stop')
					: t('Preview')
			}
			tabIndex={-1}
			style={{
				left: canvas.x,
				top: canvas.y,
				width: canvas.width,
				height: canvas.height
			}}
			onClick={handleNext}
		>
			<div
				className="c-step-preview__slide"
				style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
			>
				<PresentationSlide
					view={view}
					doc={doc}
					isVisible
					noEmbeds
					position={position}
					animate
					finishTick={finishTick}
					ownerTag={ownerTag}
					token={token}
					sourceFileId={sourceFileId}
				/>
			</div>
		</div>
	)
}

// vim: ts=4
