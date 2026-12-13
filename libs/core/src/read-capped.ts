// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Reads at most `max` bytes of a response body, cancelling the stream past that. */
export async function readCapped(
	res: Response,
	max: number
): Promise<{ bytes: Uint8Array<ArrayBuffer>; truncated: boolean }> {
	if (!res.body) return { bytes: new Uint8Array(0), truncated: false }
	const reader = res.body.getReader()
	const chunks: Uint8Array[] = []
	let total = 0
	while (total <= max) {
		const { done, value } = await reader.read()
		if (done) break
		chunks.push(value)
		total += value.length
	}
	const truncated = total > max
	if (truncated) await reader.cancel().catch(() => {})
	const bytes = new Uint8Array(Math.min(total, max))
	let at = 0
	for (const c of chunks) {
		const part = c.subarray(0, bytes.length - at)
		bytes.set(part, at)
		at += part.length
		if (at >= bytes.length) break
	}
	return { bytes, truncated }
}

// vim: ts=4
