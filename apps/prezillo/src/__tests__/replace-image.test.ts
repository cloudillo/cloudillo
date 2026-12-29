// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Replacing the file of an image, whose final id can arrive before or after the picker's result. */

import { getAppBus, type MediaFileResolvedPush, type MediaPickResult } from '@cloudillo/core'
import { createEditor } from '@cloudillo/crdt'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import * as Y from 'yjs'

import { getOrCreateDocument, type StoredObject, toObjectId, updateObject } from '../crdt'
import { useImageHandler } from '../hooks/useMediaInsertHandler'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

const ID = toObjectId('I1')
const IMAGE = { t: 'I', xy: [0, 0], wh: [100, 50], fid: 'old', cp: [0, 0, 0.5, 1] }
let root: Root | undefined

afterEach(() => {
	act(() => root?.unmount())
	jest.restoreAllMocks()
})

function load() {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	doc.o.set(ID, IMAGE as unknown as StoredObject)
	const undo = new Y.UndoManager(doc.o, { trackedOrigins: new Set([yDoc.clientID]) })
	const editor = createEditor({ yDoc, undo, canEdit: () => true })

	const bus = getAppBus()
	let onResolved: ((msg: MediaFileResolvedPush) => void) | undefined
	jest.spyOn(bus, 'on').mockImplementation((type, handler) => {
		if (type === 'media:file.resolved') onResolved = handler as typeof onResolved
		return bus
	})
	let finishPick!: (fileId: string) => void
	jest.spyOn(bus, 'pickMedia').mockImplementation(
		() =>
			new Promise((resolve) => {
				finishPick = (fileId) => resolve({ fileId } as MediaPickResult)
			})
	)
	// console.log of the handler
	jest.spyOn(console, 'log').mockImplementation(() => {})

	const onImageReplaced = jest.fn()
	let handler!: ReturnType<typeof useImageHandler>
	function Harness() {
		handler = useImageHandler({
			yDoc,
			doc,
			baseDoc: doc,
			edit: (fn, mergeKey) => editor.edit(null, fn, mergeKey),
			followUp: editor.followUp,
			enabled: true,
			onImageReplaced
		})
		return null
	}
	root = createRoot(document.createElement('div'))
	act(() => root?.render(h(Harness)))

	return {
		yDoc,
		doc,
		onImageReplaced,
		stored: () => doc.o.get(ID),
		resolve: (tempId: string, finalId: string) =>
			onResolved?.({ payload: { tempId, finalId } } as MediaFileResolvedPush),
		/** `meanwhile` runs while the picker is open */
		async replace(fileId: string, meanwhile?: () => void) {
			await act(async () => {
				const done = handler.replaceImage(ID)
				meanwhile?.()
				finishPick(fileId)
				await done
			})
		}
	}
}

const { cp: _cp, ...UNCROPPED } = IMAGE

it('writes a final id at once, without the crop of the old file', async () => {
	const { stored, replace, onImageReplaced } = load()
	await replace('new')
	expect(stored()).toEqual({ ...UNCROPPED, fid: 'new' })
	expect(onImageReplaced).toHaveBeenCalledWith(ID)
})

it('writes a temp id only when it is resolved', async () => {
	const { stored, replace, resolve } = load()
	await replace('@later')
	expect(stored()).toEqual(IMAGE)
	resolve('@later', 'new')
	expect(stored()).toEqual({ ...UNCROPPED, fid: 'new' })
})

it('takes an id that was resolved before the picker returned', async () => {
	const { stored, replace, resolve } = load()
	await replace('@early', () => resolve('@early', 'new'))
	expect(stored()).toEqual({ ...UNCROPPED, fid: 'new' })
})

it.each(['locked', 'removed'])('does not write to an image that was %s meanwhile', async (how) => {
	const { yDoc, doc, stored, replace, resolve, onImageReplaced } = load()
	const change = () => {
		if (how === 'locked') updateObject(yDoc, doc, ID, { locked: true })
		else doc.o.delete(ID)
	}
	await replace(`@${how}`)
	change()
	resolve(`@${how}`, 'new')
	expect(stored()?.t === 'I' ? stored() : undefined).toEqual(
		how === 'locked' ? { ...IMAGE, k: true } : undefined
	)
	expect(onImageReplaced).not.toHaveBeenCalled()
})

// vim: ts=4
