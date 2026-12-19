// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useImageUpload`: an upload that outlives its post must not land in the next one. */

import { jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'

import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

// Ignores the abort signal, like a request that had already finished
let finish: (res: { contentId: string }) => void
const api = {
	files: {
		uploadBlob: jest.fn(
			() =>
				new Promise<{ contentId: string }>((resolve) => {
					finish = resolve
				})
		)
	}
}
await mockRealCore()
await mockCloudilloReact({ useApi: () => ({ api }) })
mockI18n()

const { useImageUpload } = await import('../hooks/useImageUpload.js')

const file = new File(['x'], 'x.svg', { type: 'image/svg+xml' })

function startUpload() {
	const hook = renderHook(() => useImageUpload())
	act(() => {
		void hook.result.current.uploadSvg(file)
	})
	expect(hook.result.current.isUploading).toBe(true)
	return hook.result
}

test('a finished upload is attached', async () => {
	const result = startUpload()
	await act(async () => finish({ contentId: 'f1' }))
	expect(result.current.attachmentIds).toEqual(['f1'])
	expect(result.current.isUploading).toBe(false)
})

test('an upload resolving after reset() adds nothing', async () => {
	const result = startUpload()
	act(() => result.current.reset())
	await act(async () => finish({ contentId: 'f1' }))
	expect(result.current.attachmentIds).toEqual([])
	expect(result.current.attachmentType).toBeUndefined()
})

test('abortUpload() clears isUploading and drops a late result', async () => {
	const result = startUpload()
	act(() => result.current.abortUpload())
	expect(result.current.isUploading).toBe(false)
	await act(async () => finish({ contentId: 'f1' }))
	expect(result.current.attachmentIds).toEqual([])
})

// vim: ts=4
