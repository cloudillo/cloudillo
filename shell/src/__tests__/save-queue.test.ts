// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { jest } from '@jest/globals'

import { createSaveQueue, type SaveFn } from '../apps/feed/save-queue.js'

function deferred() {
	let resolve!: () => void
	let reject!: (e: Error) => void
	const promise = new Promise<void>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

const ok = () => jest.fn<SaveFn>(async () => {})
const failing = () =>
	jest.fn<SaveFn>(async () => {
		throw new Error('offline')
	})
const tick = (ms: number) => jest.advanceTimersByTimeAsync(ms)

beforeEach(() => {
	jest.useFakeTimers()
})
afterEach(() => {
	jest.useRealTimers()
})

test('the debounce keeps only the last save', async () => {
	const q = createSaveQueue(1000)
	const [a, b] = [ok(), ok()]
	q.schedule(a)
	await tick(900)
	q.schedule(b)
	await tick(900)
	expect(b).not.toHaveBeenCalled()
	await tick(100)
	expect(a).not.toHaveBeenCalled()
	expect(b).toHaveBeenCalledTimes(1)
})

test('cancel drops the pending save', async () => {
	const q = createSaveQueue(1000)
	const a = ok()
	q.schedule(a)
	q.cancel()
	await tick(5000)
	expect(await q.flush()).toBe(true)
	expect(a).not.toHaveBeenCalled()
})

test('saves never overlap: the second sees the id set by the first', async () => {
	const q = createSaveQueue(1000)
	const create = deferred()
	let id: string | undefined
	const seen: (string | undefined)[] = []
	q.schedule(async () => {
		seen.push(id)
		await create.promise
		id = '@1'
	})
	await tick(1000)
	q.schedule(async () => {
		seen.push(id)
	})
	await tick(3000)
	expect(seen).toEqual([undefined])
	create.resolve()
	await tick(0)
	expect(seen).toEqual([undefined, '@1'])
})

test('flush saves the pending edit and one made meanwhile', async () => {
	const q = createSaveQueue(1000)
	const first = deferred()
	const late = ok()
	q.schedule(() => first.promise)
	const flushed = q.flush()
	await tick(0)
	q.schedule(late)
	first.resolve()
	expect(await flushed).toBe(true)
	expect(late).toHaveBeenCalledTimes(1)
	await tick(5000)
	expect(late).toHaveBeenCalledTimes(1)
})

test('a failed save is not retried on a timer, only by the next flush', async () => {
	const q = createSaveQueue(1000)
	const save = failing()
	q.schedule(save)
	expect(await q.flush()).toBe(false)
	await tick(5000)
	expect(save).toHaveBeenCalledTimes(1)
	save.mockImplementation(async () => {})
	expect(await q.flush()).toBe(true)
	expect(save).toHaveBeenCalledTimes(2)
})

test('flush retries a save that failed in the background', async () => {
	const q = createSaveQueue(1000)
	const save = failing()
	q.schedule(save)
	await tick(1000)
	expect(save).toHaveBeenCalledTimes(1)
	expect(await q.flush()).toBe(false)
	expect(save).toHaveBeenCalledTimes(2)
})

test('a newer edit replaces a failed save, even one queued behind it', async () => {
	const q = createSaveQueue(1000)
	const running = deferred()
	const old = jest.fn<SaveFn>(() => running.promise)
	const newer = ok()
	q.schedule(old)
	await tick(1000)
	q.schedule(newer)
	await tick(1000)
	running.reject(new Error('offline'))
	await tick(0)
	expect(newer).toHaveBeenCalledTimes(1)
	expect(await q.flush()).toBe(true)
	expect(old).toHaveBeenCalledTimes(1)
})

test('flush times out, stops, and lets later edits autosave', async () => {
	const q = createSaveQueue(1000)
	const hung = deferred()
	const late = ok()
	q.schedule(() => hung.promise)
	const flushed = q.flush(10_000)
	await tick(0)
	q.schedule(late)
	await tick(10_000)
	expect(await flushed).toBe(false)
	hung.resolve()
	await tick(0)
	expect(late).not.toHaveBeenCalled()
	await tick(1000)
	expect(late).toHaveBeenCalledTimes(1)
})

test('hold waits for the running save and keeps the pending one for resume', async () => {
	const q = createSaveQueue(1000)
	const running = deferred()
	const pending = ok()
	q.schedule(() => running.promise)
	await tick(1000)
	q.schedule(pending)
	let held = false
	const hold = q.hold().then(() => {
		held = true
	})
	await tick(5000)
	expect(held).toBe(false)
	running.resolve()
	await hold
	await tick(5000)
	expect(pending).not.toHaveBeenCalled()
	q.resume()
	await tick(1000)
	expect(pending).toHaveBeenCalledTimes(1)
})

test('hold times out, and a later save still waits for the hung one', async () => {
	const q = createSaveQueue(1000)
	const hung = deferred()
	const later = ok()
	q.schedule(() => hung.promise)
	await tick(1000)
	const hold = q.hold(10_000)
	await tick(10_000)
	expect(await hold).toBe(false)
	q.resume()
	q.schedule(later)
	await tick(5000)
	expect(later).not.toHaveBeenCalled()
	hung.resolve()
	await tick(0)
	expect(later).toHaveBeenCalledTimes(1)
	expect(await q.hold()).toBe(true)
})

test('reset ends the session: queued saves die and a hung one blocks nothing', async () => {
	const q = createSaveQueue(1000)
	const hung = deferred()
	let oldIsCurrent: (() => boolean) | undefined
	const [queued, fresh] = [ok(), ok()]
	q.schedule((isCurrent) => {
		oldIsCurrent = isCurrent
		return hung.promise
	})
	await tick(1000)
	q.schedule(queued)
	await tick(1000)
	expect(oldIsCurrent?.()).toBe(true)
	q.reset()
	expect(oldIsCurrent?.()).toBe(false)

	q.schedule(fresh)
	expect(await q.flush()).toBe(true)
	expect(fresh).toHaveBeenCalledTimes(1)

	// A late failure of the old save must not bring it back
	hung.reject(new Error('offline'))
	await tick(5000)
	expect(await q.flush()).toBe(true)
	expect(queued).not.toHaveBeenCalled()
	expect(fresh).toHaveBeenCalledTimes(1)
})

test('a flush the session ended under reports false', async () => {
	const q = createSaveQueue(1000)
	const running = deferred()
	q.schedule(() => running.promise)
	const flushed = q.flush()
	await tick(0)
	q.reset()
	running.resolve()
	expect(await flushed).toBe(false)
})

// vim: ts=4
