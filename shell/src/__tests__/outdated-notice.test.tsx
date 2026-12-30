// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The old-format notice in Files: who sees it, and how a mass upgrade is run and reported. */

import type { ApiClient } from '@cloudillo/core'
import { jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'

import type { MigrateOptions, MigrateResult } from '../doc-schema/migrate-runner.js'
import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

const HOST = 'host.example'
/** One object, as the hook returns: a new one per render would count again */
const HOST_SCHEMAS = { 'cloudillo/quillo': { docSchema: 1 } }

const auth = { idTag: 'me.example' }
const homeApi = { idTag: 'home.example' }
const toast = { error: jest.fn() }

await mockRealCore()
await mockCloudilloReact({
	useAuth: () => [auth],
	useApi: () => ({ api: homeApi }),
	useToast: () => toast
})
mockI18n(true)
jest.unstable_mockModule('../../package.json', () => ({ version: '1', default: {} }))

const runMigrations = jest.fn<(opts: MigrateOptions) => Promise<MigrateResult>>()
jest.unstable_mockModule('../doc-schema/migrate-runner.js', () => ({ runMigrations }))

const { mergeResults, OutdatedNotice } = await import('../apps/files/components/OutdatedNotice.js')
const { hasNoOutdated } = await import('../doc-schema/host-schemas-store.js')

const onUpgraded = jest.fn()
const onShowKept = jest.fn()

async function open(
	accessLevels: string[],
	{
		showing = false,
		seen = false,
		next = '',
		extra = [] as object[],
		schemas = HOST_SCHEMAS,
		roles = [] as string[] | undefined,
		fail = false
	} = {}
) {
	const data = accessLevels.map((accessLevel, i) => ({
		fileId: `f${i}`,
		id: `f${i}`,
		contentType: 'cloudillo/quillo',
		accessLevel,
		...extra[i]
	}))
	const listPaginated = jest.fn(async () => {
		if (fail) throw new Error('offline')
		return { data, meta: { next } }
	})
	const notice = (restoreVersion: number, heldRoles = roles) => (
		<OutdatedNotice
			api={{ files: { listPaginated } } as unknown as ApiClient}
			host={HOST}
			hostSchemas={schemas}
			roles={heldRoles}
			seen={seen}
			showing={showing}
			onShow={() => {}}
			onShowKept={onShowKept}
			restoreVersion={restoreVersion}
			onUpgraded={onUpgraded}
		/>
	)
	const view = render(notice(0))
	await advance(0)
	/** An original was restored, and `accessLevel` is held on it */
	async function restored(accessLevel: string) {
		data.push({ ...data[0], fileId: 'restored', id: 'restored', accessLevel })
		view.rerender(notice(1))
		await advance(0)
	}
	/** The roles held become `heldRoles`, which give `accessLevel` on every document */
	async function rolesChanged(heldRoles: string[], accessLevel: string) {
		for (const file of data) file.accessLevel = accessLevel
		view.rerender(notice(0, heldRoles))
		// Files renders again while the new count is on its way
		view.rerender(notice(0, heldRoles))
		await advance(0)
	}
	return { ...view, restored, rolesChanged, listPaginated }
}
const advance = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms))
/** A `Button` fires `onClick` only after its press delay */
async function press(label: string) {
	fireEvent.click(screen.getByText(label))
	await advance(300)
}
/** Opens the dialog and confirms it */
async function startAll() {
	await press('Upgrade all')
	await press('Upgrade')
}
const result = (res: Partial<MigrateResult>): MigrateResult => ({
	done: 0,
	failed: [],
	inUse: [],
	warnings: [],
	skipped: [],
	undecided: [],
	untrusted: [],
	handled: [],
	...res
})
/** Starts an upgrade that ends with `res` */
async function upgrade(res: Partial<MigrateResult>) {
	runMigrations.mockResolvedValue(result(res))
	await open(['write', 'write'])
	await startAll()
}

beforeEach(() => {
	localStorage.clear()
	jest.useFakeTimers()
	jest.clearAllMocks()
	jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
	jest.restoreAllMocks()
	jest.useRealTimers()
})

describe('who sees the notice', () => {
	it.each(['', 'c1'])('not a reader (next page: "%s")', async (next) => {
		const { container } = await open(['read', 'comment'], { next })
		expect(container.childElementCount).toBe(0)
	})

	it('a user who can write one of the documents', async () => {
		await open(['read', 'write'], { next: 'c1' })
		expect(screen.getByText('More than 1 documents use an old format')).toBeTruthy()
		expect(screen.getByText('Upgrade all')).toBeTruthy()
	})

	/** Converted by swap, which its writers may not do */
	const theirs = {
		contentType: 'cloudillo/calcillo',
		docSchema: 1,
		owner: { idTag: 'other.example' }
	}

	it('not a writer who may upgrade none of the documents', async () => {
		const { container } = await open(['write'], { extra: [theirs] })
		expect(container.childElementCount).toBe(0)
	})

	it('counts only the documents the user may upgrade, unless all are listed', async () => {
		const { unmount } = await open(['write', 'write'], { extra: [theirs] })
		expect(screen.getByText('1 documents use an old format')).toBeTruthy()
		unmount()
		await open(['write', 'write'], { extra: [theirs], showing: true })
		expect(screen.getByText('2 documents use an old format')).toBeTruthy()
	})

	it('a reader while the list shows only those documents, without the upgrade', async () => {
		await open(['read'], { showing: true })
		expect(screen.getByText('Show all files')).toBeTruthy()
		expect(screen.queryByText('Upgrade all')).toBeNull()
	})
})

describe('the count', () => {
	it('is taken again when an original was restored', async () => {
		const { restored } = await open(['write'])
		expect(screen.getByText('1 documents use an old format')).toBeTruthy()
		await restored('write')
		expect(screen.getByText('2 documents use an old format')).toBeTruthy()
	})

	/** The requests of a new visit */
	async function visit(...args: Parameters<typeof open>) {
		const { listPaginated, unmount } = await open(...args)
		unmount()
		return listPaginated.mock.calls.length
	}

	it('that finds nothing to upgrade is the last one until the schemas change', async () => {
		expect(await visit(['read'])).toBe(1)
		expect(await visit(['read'])).toBe(0)
		const schemas = { 'cloudillo/quillo': { docSchema: 2 } }
		expect(await visit(['read'], { schemas })).toBe(1)
		expect(await visit(['read'], { schemas })).toBe(0)
	})

	it('is taken again after a day', async () => {
		const day = 24 * 60 * 60 * 1000
		const start = Date.now()
		expect(await visit(['read'])).toBe(1)
		jest.setSystemTime(start + day - 60_000)
		expect(await visit(['read'])).toBe(0)
		jest.setSystemTime(start + day + 60_000)
		expect(await visit(['read'])).toBe(1)
	})

	it('is taken again when a role was gained, not when one was lost', async () => {
		expect(await visit(['read'], { roles: ['follower'] })).toBe(1)
		expect(await visit(['read'], { roles: ['follower', 'supporter'] })).toBe(1)
		expect(await visit(['read'], { roles: ['supporter'] })).toBe(0)
	})

	it('is taken again when a role is gained while open', async () => {
		const { rolesChanged, listPaginated } = await open(['read'], { roles: ['follower'] })
		expect(hasNoOutdated(HOST, HOST_SCHEMAS, ['follower'])).toBe(true)
		const gained = ['follower', 'contributor']
		await rolesChanged(gained, 'write')
		expect(listPaginated).toHaveBeenCalledTimes(2)
		expect(screen.getByText('1 documents use an old format')).toBeTruthy()
		expect(hasNoOutdated(HOST, HOST_SCHEMAS, gained)).toBe(false)
	})

	it('is taken again when it had a next page', async () => {
		expect(await visit(['read'], { next: 'c1' })).toBe(1)
		expect(await visit(['read'])).toBe(1)
		expect(await visit(['read'])).toBe(0)
	})

	it('is taken on every visit while there is something to upgrade', async () => {
		expect(await visit(['write'])).toBe(1)
		expect(await visit(['write'])).toBe(1)
	})

	it.each([{ seen: true }, { showing: true }])(
		'is taken in spite of the record: %j',
		async (opts) => {
			await visit([])
			expect(await visit(['write'], opts)).toBe(1)
			// It found one, so the record is gone
			expect(await visit(['write'])).toBe(1)
		}
	)

	it('records nothing when it failed', async () => {
		jest.spyOn(console, 'warn').mockImplementation(() => {})
		expect(await visit([], { fail: true })).toBe(1)
		expect(await visit([])).toBe(1)
	})

	it('records nothing until the roles are loaded', async () => {
		// Not `undefined`, which would select the default
		const notLoaded = { roles: null as unknown as undefined }
		expect(await visit(['read'], notLoaded)).toBe(1)
		expect(await visit(['read'], notLoaded)).toBe(1)
	})
})

describe('the dialog before a run', () => {
	const force = () => screen.getByRole('checkbox', { hidden: true })

	it('starts nothing when cancelled', async () => {
		await open(['write'])
		await press('Upgrade all')
		await press('Cancel')
		expect(runMigrations).not.toHaveBeenCalled()
		expect(screen.queryByText('Upgrade all documents?')).toBeNull()
	})

	it('interrupts others only when that is turned on', async () => {
		runMigrations.mockResolvedValue(result({ failed: ['a'] }))
		await open(['write'])
		await press('Upgrade all')
		expect((force() as HTMLInputElement).checked).toBe(false)
		fireEvent.click(force())
		await press('Upgrade')
		expect(runMigrations.mock.calls[0][0].force).toBe(true)

		// The switch was for that run only
		await press('Try again')
		expect(runMigrations.mock.calls[1][0].force).toBe(false)
	})
})

describe('a running upgrade', () => {
	it('is cancelled, finishing what is in progress', async () => {
		runMigrations.mockReturnValue(new Promise(() => {}))
		await open(['write'])
		await startAll()
		const { signal } = runMigrations.mock.calls[0][0]
		expect(screen.getByText('Upgrading documents: 0 of 1')).toBeTruthy()
		expect(screen.getByRole('progressbar', { name: 'Upgrading documents' })).toBeTruthy()

		await press('Cancel')
		expect(signal.aborted).toBe(true)
		expect(screen.getByText('Finishing the documents in progress…')).toBeTruthy()
	})

	it('is aborted when the notice goes away', async () => {
		runMigrations.mockReturnValue(new Promise(() => {}))
		const { unmount } = await open(['write'])
		await startAll()
		const { signal } = runMigrations.mock.calls[0][0]
		expect(signal.aborted).toBe(false)
		unmount()
		expect(signal.aborted).toBe(true)
	})
})

describe('the result', () => {
	it('tells a partial failure, and refreshes the list', async () => {
		await upgrade({ done: 3, failed: ['a'], undecided: ['b', 'c'] })
		expect(screen.getByText('Documents upgraded: 3')).toBeTruthy()
		expect(screen.getByText('Failed: 1')).toBeTruthy()
		expect(screen.getByText(/^Need a decision: 2\./)).toBeTruthy()
		expect(onUpgraded).toHaveBeenCalledTimes(1)
	})

	it('tells that an app needs trust, not a decision', async () => {
		await upgrade({ untrusted: ['a'] })
		expect(
			screen.getByText(/^Need your trust: 1\. Trust the app from host\.example/)
		).toBeTruthy()
		expect(screen.queryByText(/^Need a decision/)).toBeNull()
	})

	it('repeats the run for the documents left, forced or not', async () => {
		await upgrade({ done: 1, failed: ['a'], inUse: ['b', 'c'], skipped: ['d'] })
		expect(runMigrations.mock.calls[0][0]).toMatchObject({ force: false, only: undefined })
		expect(screen.getByText(/^In use by others: 2\./)).toBeTruthy()

		runMigrations.mockResolvedValue(result({ done: 1, inUse: ['c'], handled: ['a', 'b', 'c'] }))
		await press('Try again')
		expect(runMigrations.mock.calls[1][0]).toMatchObject({
			force: false,
			only: new Set(['a', 'b', 'c'])
		})
		expect(screen.getByText('Documents upgraded: 2')).toBeTruthy()
		expect(screen.getByText(/^In use by others: 1\./)).toBeTruthy()
		expect(screen.getByText('Skipped, cannot be upgraded by you: 1')).toBeTruthy()
		expect(screen.queryByText(/^Failed/)).toBeNull()

		runMigrations.mockResolvedValue(result({ done: 1, handled: ['c'] }))
		await press('Upgrade them anyway')
		expect(runMigrations.mock.calls[2][0]).toMatchObject({ force: true, only: new Set(['c']) })
		expect(screen.getByText('Documents upgraded: 3')).toBeTruthy()
		expect(screen.queryByText('Try again')).toBeNull()
	})

	it('keeps the documents a cancelled repetition did not reach', async () => {
		await upgrade({ failed: ['a'], inUse: ['b', 'c'] })
		// Cancelled after the first one
		let finish: (res: MigrateResult) => void = () => {}
		runMigrations.mockReturnValue(
			new Promise((resolve) => {
				finish = resolve
			})
		)
		await press('Try again')
		await press('Cancel')
		finish(result({ done: 1, handled: ['a'] }))
		await advance(300)
		expect(screen.getByText('Documents upgraded: 1')).toBeTruthy()
		expect(screen.getByText(/^In use by others: 2\./)).toBeTruthy()
		expect(screen.queryByText(/^Failed/)).toBeNull()
	})

	it('forgets the documents a finished repetition did not reach: they were upgraded', async () => {
		await upgrade({ failed: ['a', 'b'] })
		// `a` converted past the frame timeout, so it left the outdated list
		runMigrations.mockResolvedValue(result({ failed: ['b'], handled: ['b'] }))
		await press('Try again')
		expect(runMigrations.mock.calls[1][0].only).toEqual(new Set(['a', 'b']))
		expect(screen.getByText('Failed: 1')).toBeTruthy()

		runMigrations.mockResolvedValue(result({ failed: ['b'], handled: ['b'] }))
		await press('Try again')
		expect(runMigrations.mock.calls[2][0].only).toEqual(new Set(['b']))
	})

	it('lists the losses, and links to the originals', async () => {
		await upgrade({ done: 1, warnings: [{ file: 'Budget', lines: ['A chart was dropped'] }] })
		expect(screen.getByText('Budget')).toBeTruthy()
		expect(screen.getByText('A chart was dropped')).toBeTruthy()
		await press('Show originals')
		expect(onShowKept).toHaveBeenCalledTimes(1)
	})

	it('refreshes nothing when nothing was upgraded', async () => {
		await upgrade({ failed: ['a', 'b'] })
		expect(screen.getByText('Failed: 2')).toBeTruthy()
		expect(onUpgraded).not.toHaveBeenCalled()
	})

	it('is an error when the list could not be read at all', async () => {
		await upgrade({ listError: new Error('offline') })
		expect(toast.error).toHaveBeenCalledTimes(1)
		expect(screen.queryByText(/^Documents upgraded/)).toBeNull()
	})

	it('mentions a list that could not be read to the end', async () => {
		await upgrade({ done: 1, listError: new Error('offline') })
		expect(toast.error).not.toHaveBeenCalled()
		expect(screen.getByText('Documents upgraded: 1')).toBeTruthy()
		expect(screen.getByText(/^The list could not be read to the end/)).toBeTruthy()
	})
})

describe('mergeResults', () => {
	it('does not carry over the list error of the first run', () => {
		const merged = mergeResults(result({ listError: 'x' }), result({}), new Set(), true)
		expect(merged.listError).toBeUndefined()
	})
})

// vim: ts=4
