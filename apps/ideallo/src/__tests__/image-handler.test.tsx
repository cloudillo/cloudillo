// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The Image tool hands control to the shell's MediaPicker and gets it back through
 * `onInsertComplete` - which is also how the tool is switched back to select. The effect that opens
 * the picker is keyed on `activeTool` alone, so a path that skips that callback leaves the tool
 * armed and inert: re-clicking the button sets the same tool, nothing changes, and no pointer
 * handler covers 'image' either.
 *
 * `getAppBus` is a singleton and cannot be module-mocked here (the `jest` global is not injected
 * under ESM), so `pickMedia` is patched on the real instance and restored afterwards.
 */

import { getAppBus } from '@cloudillo/core'
import { act, renderHook } from '@testing-library/react'
import * as Y from 'yjs'

import { getOrCreateDocument } from '../crdt/document.js'
import type { NewObjectInput } from '../crdt/index.js'
import { addObject, DEFAULT_STYLE } from '../crdt/index.js'
import { registerPendingImageTempId, useImageHandler } from '../hooks/useMediaInsertHandler.js'

type PickMedia = ReturnType<typeof getAppBus>['pickMedia']

function setup(pickMedia: PickMedia) {
	const bus = getAppBus()
	const realPickMedia = bus.pickMedia
	bus.pickMedia = pickMedia

	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc)
	let completed = 0
	const view = renderHook(() =>
		useImageHandler({
			yDoc,
			doc,
			edit: (fn) => fn(),
			followUp: (_map, _key, fn) => fn(),
			enabled: true,
			onInsertComplete: () => {
				completed++
			}
		})
	)
	return {
		view,
		completed: () => completed,
		restore: () => {
			bus.pickMedia = realPickMedia
			view.unmount()
		}
	}
}

describe('useImageHandler', () => {
	it('hands the tool back when the picker throws', async () => {
		const fixture = setup((() => Promise.reject(new Error('picker exploded'))) as PickMedia)
		// The hook logs the failure; the assertion is about the callback, not the console
		const realError = console.error
		console.error = () => {}
		try {
			await act(async () => {
				await fixture.view.result.current.insertImage(0, 0)
			})
			expect(fixture.completed()).toBe(1)
		} finally {
			console.error = realError
			fixture.restore()
		}
	})

	it('hands the tool back when the picker is cancelled', async () => {
		const fixture = setup((() => Promise.resolve(undefined)) as PickMedia)
		try {
			await act(async () => {
				await fixture.view.result.current.insertImage(0, 0)
			})
			expect(fixture.completed()).toBe(1)
		} finally {
			fixture.restore()
		}
	})
})

describe('media:file.resolved', () => {
	const IMAGE: NewObjectInput = {
		type: 'image',
		x: 0,
		y: 0,
		width: 100,
		height: 100,
		rotation: 0,
		pivotX: 0.5,
		pivotY: 0.5,
		locked: false,
		style: { ...DEFAULT_STYLE },
		fileId: '@tmp'
	}

	it.each([
		[true, 'final'],
		[false, '@tmp']
	])('with write access %s leaves the file id %s', (canWrite, expected) => {
		const bus = getAppBus()
		const realOn = bus.on
		let resolve: ((msg: unknown) => void) | undefined
		bus.on = ((type: string, handler: (msg: unknown) => void) => {
			if (type === 'media:file.resolved') resolve = handler
		}) as typeof bus.on

		const yDoc = new Y.Doc()
		const doc = getOrCreateDocument(yDoc)
		const id = addObject(yDoc, doc, IMAGE)
		registerPendingImageTempId('@tmp', yDoc, doc, id)
		const view = renderHook(() =>
			useImageHandler({
				yDoc,
				doc,
				edit: (fn) => (canWrite ? fn() : undefined),
				followUp: (_map, _key, fn) => {
					if (canWrite) fn()
				},
				enabled: true
			})
		)
		try {
			resolve?.({ payload: { tempId: '@tmp', finalId: 'final' } })
			expect((doc.o.get(id) as { fid?: string }).fid).toBe(expected)
		} finally {
			bus.on = realOn
			view.unmount()
		}
	})
})

// vim: ts=4
