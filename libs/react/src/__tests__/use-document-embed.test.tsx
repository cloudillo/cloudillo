// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** A headless migration requests no embeds: the shell would refuse them. */

import { jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'

const bus = {
	embedMode: undefined as string | undefined,
	requestEmbed: jest.fn(async () => ({ embedUrl: '/apps/quillo/index.html', nonce: 'n' }))
}
const core = await import('@cloudillo/core')
jest.unstable_mockModule('@cloudillo/core', () => ({ ...core, getAppBus: () => bus }))

const { useDocumentEmbed } = await import('../components/DocumentEmbed/useDocumentEmbed.js')

const options = {
	targetFileId: 'target',
	targetContentType: 'cloudillo/quillo',
	sourceFileId: 'source'
}

async function embed(mode?: string) {
	bus.embedMode = mode
	const { result } = renderHook(() => useDocumentEmbed(options))
	await act(async () => {})
	return result.current
}

beforeEach(() => {
	jest.clearAllMocks()
})

it('requests nothing during a headless migration', async () => {
	expect((await embed('migrate')).status).toBe('loading')
	expect(bus.requestEmbed).not.toHaveBeenCalled()
})

it('requests the embed otherwise', async () => {
	expect((await embed()).status).toBe('ready')
	expect(bus.requestEmbed).toHaveBeenCalledTimes(1)
})

// vim: ts=4
