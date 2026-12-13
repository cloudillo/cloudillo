// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useLoaded` keyed loading, and `fileAppName`; `.tsx` so jest runs it in jsdom (jest.config.cjs). */

import { jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'

jest.unstable_mockModule('../context/index.js', () => ({
	useApiContext: () => ({}),
	useContextRolesFor: () => undefined
}))

const { useLoaded } = await import('../lib/use-loaded.js')
const { fileAppName } = await import('../apps/files/utils.js')

function deferred<T>() {
	let resolve: (v: T) => void = () => {}
	let reject: (e: Error) => void = () => {}
	const promise = new Promise<T>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

type Props = { load: (() => Promise<string>) | null; k: string; dep: unknown }

function render(initial: Props) {
	return renderHook(({ load, k, dep }: Props) => useLoaded(load, 'thing', k, [dep]), {
		initialProps: initial
	})
}

describe('useLoaded', () => {
	it('is undefined while pending, then the value', async () => {
		const d = deferred<string>()
		const { result } = render({ load: () => d.promise, k: 'a', dep: 1 })
		expect(result.current).toBeUndefined()
		await act(async () => d.resolve('A'))
		expect(result.current).toBe('A')
	})

	it('keeps the old value across a reload under the same key', async () => {
		const d1 = deferred<string>()
		const { result, rerender } = render({ load: () => d1.promise, k: 'a', dep: 1 })
		await act(async () => d1.resolve('A'))
		const d2 = deferred<string>()
		rerender({ load: () => d2.promise, k: 'a', dep: 2 })
		expect(result.current).toBe('A')
		await act(async () => d2.resolve('A2'))
		expect(result.current).toBe('A2')
	})

	it('is undefined under a new key until its load resolves', async () => {
		const d1 = deferred<string>()
		const { result, rerender } = render({ load: () => d1.promise, k: 'a', dep: 1 })
		await act(async () => d1.resolve('A'))
		const d2 = deferred<string>()
		rerender({ load: () => d2.promise, k: 'b', dep: 1 })
		expect(result.current).toBeUndefined()
		await act(async () => d2.resolve('B'))
		expect(result.current).toBe('B')
	})

	it('is null without a load', () => {
		const { result } = render({ load: null, k: 'a', dep: 1 })
		expect(result.current).toBeNull()
	})

	it('is null when the load fails', async () => {
		const error = jest.spyOn(console, 'error').mockImplementation(() => {})
		const d = deferred<string>()
		const { result } = render({ load: () => d.promise, k: 'a', dep: 1 })
		await act(async () => d.reject(new Error('boom')))
		expect(result.current).toBeNull()
		expect(error).toHaveBeenCalled()
		error.mockRestore()
	})
})

describe('fileAppName', () => {
	const mime = { 'cloudillo/quillo': 'app/quillo' }

	it('picks the MIME handler, the viewer for an unhandled BLOB, nothing for an unhandled doc', () => {
		expect(
			fileAppName(mime, { contentType: 'cloudillo/quillo', fileName: 'a', fileType: 'CRDT' })
		).toBe('quillo')
		expect(
			fileAppName(mime, { contentType: 'application/x-foo', fileName: 'a', fileType: 'BLOB' })
		).toBe('view')
		expect(
			fileAppName(mime, { contentType: 'cloudillo/nope', fileName: 'a', fileType: 'CRDT' })
		).toBeUndefined()
	})
})

// vim: ts=4
