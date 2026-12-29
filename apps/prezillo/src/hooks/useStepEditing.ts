// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The steps of the active slide for the editor: what the selected one does, and playing one */

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type { PrezilloObject, StoredCamera, StoredChange } from '../crdt'
import { getEntries, getSteps } from '../crdt'
import type { UsePrezilloDocumentResult } from './usePrezilloDocument'

export interface UseStepEditingOptions {
	/** It re-renders on every change of the steps */
	prezillo: Pick<UsePrezilloDocumentResult, 'baseDoc' | 'activeViewId' | 'activeStepId'>
	/** What is on the canvas */
	canvasObjects: PrezilloObject[]
	isReadOnly: boolean
	isPresentationMode: boolean
}

export function useStepEditing({
	prezillo: { baseDoc, activeViewId, activeStepId },
	canvasObjects,
	isReadOnly,
	isPresentationMode
}: UseStepEditingOptions) {
	const { t } = useTranslation()

	const steps = activeViewId ? getSteps(baseDoc, activeViewId) : []
	/** 1-based; 0 = *Slide* */
	const activeStepNumber = steps.findIndex(({ id }) => id === activeStepId) + 1
	const stepLabel = activeStepNumber
		? isReadOnly
			? t('Step {{n}}', { n: activeStepNumber })
			: t('Editing step {{n}}', { n: activeStepNumber })
		: undefined
	// Only what is on the canvas: an object hidden at the step has no badge
	let stepObjects: PrezilloObject[] = []
	let stepCamera: StoredCamera | undefined
	let stepChanges: ReadonlyMap<string, StoredChange> | undefined
	let stepEffects: ReturnType<typeof getEntries>['effects'] | undefined
	if (activeStepId) {
		const { changes, effects, camera } = getEntries(baseDoc, activeStepId)
		stepCamera = camera
		stepChanges = changes
		stepEffects = effects
		stepObjects = canvasObjects.filter(({ id }) => changes.has(id) || effects.has(id))
	}

	// The step played over the slide; `run` starts it anew
	const [preview, setPreview] = React.useState<{
		stepId: string
		toEnd: boolean
		run: number
	} | null>(null)
	React.useEffect(() => setPreview(null), [activeViewId, isPresentationMode])
	// Deleted, maybe by a peer. An undo must not play it again.
	if (preview && !steps.some(({ id }) => id === preview.stepId)) setPreview(null)

	function playStep(stepId: string, toEnd = false) {
		// Not a counter in the state: selecting a step may have just cleared it
		setPreview({ stepId, toEnd, run: performance.now() })
	}
	const endPreview = () => setPreview(null)

	return {
		steps,
		activeStepNumber,
		stepLabel,
		stepObjects,
		stepCamera,
		stepChanges,
		stepEffects,
		preview,
		playStep,
		endPreview
	}
}

// vim: ts=4
