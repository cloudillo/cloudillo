// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useStepEditing`: the preview of a step, and what it gives of the selected one */

import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import {
	createCanvasUndo,
	createStep,
	deleteStep,
	getOrCreateDocument,
	type PrezilloObject,
	setCamera,
	toViewId
} from '../crdt'
import { useStepEditing } from '../hooks/useStepEditing'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const V1 = toViewId('V1')
const V2 = toViewId('V2')

let cleanUp = () => {}
afterEach(() => cleanUp())

function setup() {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, false)
	const ids = [1, 2].map(() => createStep(yDoc, doc, V1))
	const shown: { current?: ReturnType<typeof useStepEditing> } = {}
	let props = {
		prezillo: { baseDoc: doc, activeViewId: V1, activeStepId: ids[1] as string | null },
		canvasObjects: [{ id: 'A' }, { id: 'B' }] as PrezilloObject[],
		isReadOnly: false,
		isPresentationMode: false
	}
	function Harness() {
		shown.current = useStepEditing(props)
		return null
	}
	const root = createRoot(document.createElement('div'))
	const render = (more: Partial<typeof props> = {}) => {
		props = { ...props, ...more }
		act(() => root.render(<Harness />))
	}
	render()
	cleanUp = () => act(() => root.unmount())
	return {
		...{ yDoc, doc, ids, render },
		now: () => shown.current!,
		play: (id: string) => act(() => shown.current!.playStep(id)),
		prezillo: props.prezillo
	}
}

it('ends the preview when its step is deleted, and an undo does not start it again', () => {
	const { yDoc, doc, ids, render, now, play } = setup()
	const undo = createCanvasUndo(yDoc, doc)
	play(ids[0])
	expect(now().preview).toMatchObject({ stepId: ids[0], toEnd: false })
	deleteStep(yDoc, doc, ids[1])
	render()
	expect(now().preview).not.toBeNull()
	deleteStep(yDoc, doc, ids[0])
	render()
	expect(now().preview).toBeNull()
	undo.undo()
	render()
	expect(now().steps.map(({ id }) => id)).toContain(ids[0])
	expect(now().preview).toBeNull()
})

it('ends the preview when the slide or the presentation mode changes', () => {
	const { ids, render, now, play, prezillo } = setup()
	play(ids[0])
	render({ isPresentationMode: true })
	expect(now().preview).toBeNull()
	play(ids[0])
	render({ prezillo: { ...prezillo, activeViewId: V2 } })
	expect(now().preview).toBeNull()
})

it('gives the camera and the objects of the selected step', () => {
	const { yDoc, doc, ids, render, now } = setup()
	doc.o.set('A', { t: 'R', vi: V1, xy: [0, 0], wh: [1, 1] } as never)
	doc.se.set(`${ids[1]}/A/x`, { e: 'pulse' })
	setCamera(yDoc, doc, ids[1], { c: [1, 2], z: 2 })
	render()
	expect(now().stepObjects.map(({ id }) => id)).toEqual(['A'])
	expect(now().stepCamera).toEqual({ c: [1, 2], z: 2 })
	expect(now().activeStepNumber).toBe(2)
})

// vim: ts=4
