/** @jest-environment node */
// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { readCapped } from '../read-capped'

function chunked(...sizes: number[]): Response {
	let i = 0
	let n = 0
	return new Response(
		new ReadableStream<Uint8Array>({
			pull(ctrl) {
				if (i >= sizes.length) return ctrl.close()
				const chunk = new Uint8Array(sizes[i++])
				for (let k = 0; k < chunk.length; k++) chunk[k] = n++ & 0xff
				ctrl.enqueue(chunk)
			}
		})
	)
}

const seq = (len: number) => Array.from({ length: len }, (_, k) => k & 0xff)

describe('readCapped', () => {
	it('reads a body under the cap whole', async () => {
		const { bytes, truncated } = await readCapped(chunked(3, 4, 5), 100)
		expect(truncated).toBe(false)
		expect([...bytes]).toEqual(seq(12))
	})

	it('is not truncated at exactly the cap', async () => {
		const { bytes, truncated } = await readCapped(chunked(5, 5), 10)
		expect(truncated).toBe(false)
		expect(bytes.length).toBe(10)
	})

	it('keeps the first max bytes and flags an over-cap body', async () => {
		const { bytes, truncated } = await readCapped(chunked(4, 4, 4, 4), 6)
		expect(truncated).toBe(true)
		expect([...bytes]).toEqual(seq(6))
	})

	it('returns empty bytes for a bodyless response', async () => {
		const { bytes, truncated } = await readCapped(new Response(null), 10)
		expect(truncated).toBe(false)
		expect(bytes.length).toBe(0)
	})
})

// vim: ts=4
