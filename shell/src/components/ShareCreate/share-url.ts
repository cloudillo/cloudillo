// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient, CreateRefRequest, Ref } from '@cloudillo/core'

/** URL for reusing an existing ref, or undefined when it has no code (or is not in `refs`). */
export function reuseShareUrl(
	refs: Ref[],
	refId: string,
	href: string,
	params?: string
): string | undefined {
	const code = refs.find((r) => r.id === refId)?.code
	if (!code) return undefined
	return params ? `${href}/s/${code}?${params}` : `${href}/s/${code}`
}

/** Create a ref and build its URL. A ref without a code is deleted (best effort) and rejected. */
export async function createShareUrl(
	api: Pick<ApiClient, 'refs'>,
	data: CreateRefRequest,
	href: string
): Promise<{ refId: string; url: string }> {
	const ref = await api.refs.create(data)
	if (!ref.code) {
		await api.refs.delete(ref.id).catch(() => {})
		throw new Error('Share link response carries no code')
	}
	return { refId: ref.id, url: `${href}/s/${ref.code}` }
}

// vim: ts=4
