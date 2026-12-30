// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { ConvertError, type ConvertErrorReason } from '@cloudillo/crdt'

import { CALCILLO_SCHEMA } from '../schema'
import { answerUpgrade, runUpgrade } from '../upgrade'

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

beforeEach(() => {
	jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
	jest.restoreAllMocks()
})

const fail = (reason: ConvertErrorReason, details?: string[]) =>
	Promise.reject(new ConvertError(reason, `it is ${reason}`, details))

describe('answerUpgrade', () => {
	async function answer(run: Promise<{ warnings: string[] }>) {
		const listeners = new Set<(isSynced: boolean) => void>()
		const provider = {
			on: (_type: string, cb: (isSynced: boolean) => void) => listeners.add(cb),
			off: (_type: string, cb: (isSynced: boolean) => void) => listeners.delete(cb)
		} as unknown as Parameters<typeof answerUpgrade>[1]
		const answers: unknown[] = []
		const bus = { answerMigrate: (a: unknown) => void answers.push(a) }
		await answerUpgrade(run, provider, bus, (key) => `hu:${key}`)
		const sync = (isSynced: boolean) => {
			for (const cb of [...listeners]) cb(isSynced)
		}
		return { answers, listeners, sync }
	}

	it('success, with its warnings translated', async () => {
		const { answers } = await answer(Promise.resolve({ warnings: ['w'] }))
		expect(answers).toEqual([{ ok: true, schema: CALCILLO_SCHEMA, warnings: ['hu:w'] }])
	})

	it('in use', async () => {
		expect((await answer(fail('in-use'))).answers).toEqual([{ ok: false, inUse: true }])
	})

	it('failed checks, with what they found', async () => {
		const { answers } = await answer(fail('check', ['a', 'b']))
		expect(answers).toEqual([{ ok: false, error: 'it is check\na\nb' }])
	})

	it('an unknown outcome waits for the next sync, and is answered once', async () => {
		const { answers, listeners, sync } = await answer(fail('unknown'))
		sync(false)
		expect(answers).toEqual([])
		sync(true)
		sync(true)
		expect(answers).toEqual([{ ok: false, error: 'it is unknown' }])
		expect(listeners.size).toBe(0)
	})
})

describe('runUpgrade', () => {
	async function run(upgrade: (force: boolean) => Promise<unknown>, confirmed = false) {
		const forced: boolean[] = []
		const asked: string[] = []
		const told: string[] = []
		await runUpgrade(
			(force) => {
				forced.push(force)
				return upgrade(force)
			},
			{
				confirm: async (title) => {
					asked.push(title)
					return confirmed
				},
				tell: async (title) => {
					told.push(title)
				}
			} as Parameters<typeof runUpgrade>[1],
			(key) => key
		)
		return { forced, asked, told }
	}
	const inUse = (force: boolean) => (force ? Promise.resolve() : fail('in-use'))

	it('success says nothing', async () => {
		expect(await run(async () => {})).toEqual({ forced: [false], asked: [], told: [] })
	})

	it('in use: "Upgrade anyway" forces it, cancel does not', async () => {
		const asked = ['Spreadsheet is in use']
		expect(await run(inUse, true)).toEqual({ forced: [false, true], asked, told: [] })
		expect(await run(inUse)).toEqual({ forced: [false], asked, told: [] })
	})

	it.each([
		['busy', 'Upgrade already running'],
		['denied', 'You cannot upgrade this spreadsheet'],
		['unknown', 'Upgrade not confirmed'],
		['failed', 'Upgrade failed']
	] as const)('%s has its own message', async (reason, title) => {
		expect(await run(() => fail(reason))).toEqual({ forced: [false], asked: [], told: [title] })
	})

	it('any other error is a failure', async () => {
		const { told } = await run(() => Promise.reject(new Error('x')))
		expect(told).toEqual(['Upgrade failed'])
	})
})

// vim: ts=4
