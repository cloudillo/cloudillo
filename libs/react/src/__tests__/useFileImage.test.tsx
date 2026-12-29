// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * An SVG `<image>` does not reliably fire `onLoad` for an already-cached href, and React
 * reuses the same element across a variant change — so a load event for the previous href
 * cannot be told apart from one for the current one. `useFileImage` therefore drives its
 * state from a per-URL `new Image()` probe, and only resets to `'loading'` when the *file*
 * changes, not when a zoom picks a different rendition of it.
 */

import { act, renderHook } from '@testing-library/react'

const { useFileImage } = await import('../useFileImage.js')

/** URLs the stubbed browser cache reports as already decoded. */
const cached = new Set<string>()

/** The most recent probe, so a test can fail it. */
let lastProbe: StubImage | undefined

class StubImage {
	src = ''
	onload: (() => void) | null = null
	onerror: (() => void) | null = null
	constructor() {
		lastProbe = this
	}
	get complete(): boolean {
		return cached.has(this.src)
	}
	get naturalWidth(): number {
		return cached.has(this.src) ? 640 : 0
	}
}

describe('useFileImage', () => {
	beforeEach(() => {
		cached.clear()
		globalThis.Image = StubImage as unknown as typeof Image
	})

	it('settles a cached image at `loaded` without any onLoad', () => {
		const { result } = renderHook(() => useFileImage('alice.example', 'cached', 300, 200))
		cached.add(result.current.url as string)

		// Re-render as a remount would: the probe runs again and must stick.
		const { result: second } = renderHook(() =>
			useFileImage('alice.example', 'cached', 300, 200)
		)

		expect(second.current.state).toBe('loaded')
	})

	it('refuses a URL with no owner tag', () => {
		const { result } = renderHook(() => useFileImage(undefined, 'no-owner', 300, 200))

		expect(result.current.url).toBeUndefined()
		expect(result.current.state).toBe('error')
	})

	it('resets to `loading` when the file itself changes', () => {
		cached.add('https://cl-o.alice.example/api/files/reset-a?variant=vis.sd')
		const { result, rerender } = renderHook(
			({ fileId }: { fileId: string }) => useFileImage('alice.example', fileId, 300, 200),
			{ initialProps: { fileId: 'reset-a' } }
		)
		expect(result.current.state).toBe('loaded')

		rerender({ fileId: 'reset-b' })
		expect(result.current.state).toBe('loading')
	})

	it('keeps the painted href across a token rotation', () => {
		cached.add('https://cl-o.alice.example/api/files/rotation?variant=vis.sd&token=tok-1')
		const { result, rerender } = renderHook(
			({ token }: { token: string }) =>
				useFileImage('alice.example', 'rotation', 300, 200, token),
			{ initialProps: { token: 'tok-1' } }
		)
		expect(result.current.state).toBe('loaded')
		const url = result.current.url

		rerender({ token: 'tok-2' })
		expect(result.current.url).toBe(url)
		expect(result.current.state).toBe('loaded')
	})

	it('retries a failed load with the rotated token', () => {
		const { result, rerender } = renderHook(
			({ token }: { token: string }) =>
				useFileImage('alice.example', 'retry', 300, 200, token),
			{ initialProps: { token: 'tok-1' } }
		)
		act(() => {
			lastProbe?.onerror?.()
		})
		expect(result.current.state).toBe('error')

		rerender({ token: 'tok-2' })
		expect(result.current.url).toContain('token=tok-2')
	})

	it('keeps the old url until a new variant has loaded', () => {
		cached.add('https://cl-o.alice.example/api/files/switch?variant=vis.sd')
		const { result, rerender } = renderHook(
			({ w }: { w: number }) => useFileImage('alice.example', 'switch', w, w),
			{ initialProps: { w: 300 } }
		)
		rerender({ w: 700 })
		expect(result.current.state).toBe('loaded')
		expect(result.current.url).toContain('vis.sd')
		expect(lastProbe?.src).toContain('vis.md')

		act(() => lastProbe?.onload?.())
		expect(result.current.url).toContain('vis.md')
		expect(result.current.state).toBe('loaded')
	})

	it('keeps the old picture when a new variant fails', () => {
		cached.add('https://cl-o.alice.example/api/files/failing?variant=vis.sd')
		const { result, rerender } = renderHook(
			({ w }: { w: number }) => useFileImage('alice.example', 'failing', w, w),
			{ initialProps: { w: 300 } }
		)
		rerender({ w: 700 })
		act(() => lastProbe?.onerror?.())
		expect(result.current.url).toContain('vis.sd')
		expect(result.current.state).toBe('loaded')
	})

	it('does not start a mount with a rendition of another token', () => {
		cached.add('https://cl-o.alice.example/api/files/token?variant=vis.sd&token=tok-1')
		const mount = (token: string) =>
			renderHook(() => useFileImage('alice.example', 'token', 300, 200, token))
		const first = mount('tok-1')
		expect(first.result.current.state).toBe('loaded')
		first.unmount()

		const { result } = mount('tok-2')
		expect(result.current.url).toContain('token=tok-2')
		expect(result.current.state).toBe('loading')
		act(() => lastProbe?.onerror?.())
		expect(result.current.state).toBe('error')
	})

	it('starts a second mount with the rendition that is known', () => {
		cached.add('https://cl-o.alice.example/api/files/remount?variant=vis.sd')
		renderHook(() => useFileImage('alice.example', 'remount', 300, 200)).unmount()

		const states: string[] = []
		const { result } = renderHook(() => {
			const image = useFileImage('alice.example', 'remount', 700, 500)
			states.push(image.state)
			return image
		})
		expect(result.current.url).toContain('vis.sd')
		act(() => lastProbe?.onload?.())
		expect(result.current.url).toContain('vis.md')
		expect(new Set(states)).toEqual(new Set(['loaded']))
	})
})

// vim: ts=4
