// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * `convertToApp` creates the native document, names it, parks the source bytes for the app and
 * returns the path to open it at. Text is normalised here, once: a BOM must not reach the app.
 */

import type { ApiClient, AppManifest } from '@cloudillo/core'
import { MAX_FILE_PREVIEW_BYTES } from '@cloudillo/core'
import { jest } from '@jest/globals'
import type { TFunction } from 'i18next'

import { canConvert, convertToApp, fetchConvertSource } from '../apps/files/convert-to-app.js'
import type { File } from '../apps/files/types.js'
import type { ImportHandler } from '../manifest-registry.js'
import { consumePendingImport } from '../message-bus/handlers/import.js'
import { appPath, HOME_BASE } from '../routes.js'

function setup(capabilities: string[] = []) {
	const create = jest.fn(async (_req: Record<string, unknown>) => ({ id: 'f1', contentId: 'c1' }))
	const update = jest.fn(async (_id: string, _req: Record<string, unknown>) => ({}))
	const api = { files: { create, update } } as unknown as ApiClient
	const handler: ImportHandler = {
		manifest: { id: 'calcillo', capabilities } as unknown as AppManifest,
		targetMimeType: 'cloudillo/calcillo',
		label: 'Spreadsheet'
	}
	const run = (opts: {
		fileName?: string
		sourceMimeType?: string
		data?: ArrayBuffer
		parentId?: string
	}) =>
		convertToApp({
			api,
			handler,
			fileName: opts.fileName ?? 'sheet.csv',
			sourceMimeType: opts.sourceMimeType ?? 'application/octet-stream',
			data: opts.data ?? new Uint8Array([1, 2, 3]).buffer,
			parentId: opts.parentId,
			channel: 'chan',
			ownerTag: 'alice.org',
			urlCtx: HOME_BASE,
			t: ((s: string) => s) as unknown as TFunction
		})
	return { create, update, run }
}

beforeEach(() => {
	// setPendingImport arms a 5-minute cleanup timer
	jest.useFakeTimers()
})
afterEach(() => {
	consumePendingImport('alice.org:c1')
	jest.useRealTimers()
})

describe('convertToApp', () => {
	it('creates CRDT by default, RTDB when the app declares rtdb', async () => {
		const crdt = setup()
		await crdt.run({})
		expect(crdt.create.mock.calls[0][0].fileType).toBe('CRDT')
		const rtdb = setup(['rtdb'])
		await rtdb.run({})
		expect(rtdb.create.mock.calls[0][0].fileType).toBe('RTDB')
	})

	it('names the document without the extension, or Untitled document', async () => {
		const s = setup()
		await s.run({ fileName: 'budget.xlsx' })
		await s.run({ fileName: '.xlsx' })
		expect(s.update.mock.calls[0][1]).toEqual({ fileName: 'budget' })
		expect(s.update.mock.calls[1][1]).toEqual({ fileName: 'Untitled document' })
	})

	it('sends the channel only without a parent', async () => {
		const s = setup()
		await s.run({})
		await s.run({ parentId: 'p1' })
		expect(s.create.mock.calls[0][0]).toMatchObject({ channel: 'chan', parentId: undefined })
		expect(s.create.mock.calls[1][0]).toMatchObject({ channel: undefined, parentId: 'p1' })
	})

	it('returns the app path with import=1 and parks the bytes', async () => {
		const s = setup()
		const path = await s.run({ data: new Uint8Array([1, 2, 3]).buffer })
		expect(path).toBe(appPath(HOME_BASE, 'calcillo', 'alice.org:c1', { import: 1 }))
		expect(consumePendingImport('alice.org:c1')?.data).toBe(btoa('\x01\x02\x03'))
	})

	it('strips a UTF-8 BOM from text input', async () => {
		const s = setup()
		const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('a,b')])
		await s.run({ sourceMimeType: 'text/csv', data: bytes.buffer })
		expect(consumePendingImport('alice.org:c1')?.data).toBe(btoa('a,b'))
	})
})

describe('canConvert', () => {
	const file = { fileType: 'BLOB', contentId: 'c1', status: 'A' } as unknown as File
	const ok = {
		isSingleSelect: true,
		isRemoteBrowsing: false,
		isManagedView: false,
		canCreate: true
	}

	it('allows a plain local BLOB', () => {
		expect(canConvert(file, ok)).toBe(true)
	})

	it.each([
		['multi-select', file, { ...ok, isSingleSelect: false }],
		['remote browsing', file, { ...ok, isRemoteBrowsing: true }],
		['managed view', file, { ...ok, isManagedView: true }],
		['no create right', file, { ...ok, canCreate: false }],
		['non-BLOB', { ...file, fileType: 'CRDT' }, ok],
		['processing', { ...file, contentId: '@pending' }, ok],
		['mirrored', { ...file, upstream: { idTag: 'up.org' } }, ok],
		['broken', { ...file, brokenAt: 1 }, ok]
	])('refuses %s', (_name, f, opts) => {
		expect(canConvert(f as File, opts)).toBe(false)
	})
})

describe('fetchConvertSource', () => {
	const realFetch = globalThis.fetch
	afterEach(() => {
		globalThis.fetch = realFetch
	})
	const respond = (res: Response) => {
		globalThis.fetch = jest.fn(async () => res) as unknown as typeof fetch
	}

	it('throws on a failed fetch', async () => {
		respond(new Response('x', { status: 404 }))
		await expect(fetchConvertSource('u')).rejects.toThrow('404')
	})

	it('refuses a body over the cap', async () => {
		respond(new Response(new Uint8Array(MAX_FILE_PREVIEW_BYTES + 1)))
		await expect(fetchConvertSource('u')).resolves.toBe('tooLarge')
	})

	it('returns a small body', async () => {
		respond(new Response('abc'))
		const data = await fetchConvertSource('u')
		expect(new TextDecoder().decode(data as ArrayBuffer)).toBe('abc')
	})
})

// vim: ts=4
