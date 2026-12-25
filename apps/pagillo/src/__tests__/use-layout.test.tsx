// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useLayout` and the banners when a font download fails or the engine stops (worker stubbed). */

import { jest } from '@jest/globals'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import '../i18n.js'
import { type LayoutState, useLayout } from '../layout/useLayout.js'
import { Banners, EngineStopped } from '../view/Banners.js'
import { type MainToWorker, retryDelay, type WorkerToMain } from '../worker/protocol.js'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

class FakeWorker {
	static all: FakeWorker[] = []
	onmessage?: (e: { data: WorkerToMain }) => void
	posted: MainToWorker[] = []
	terminated = false
	constructor() {
		FakeWorker.all.push(this)
	}
	postMessage(msg: MainToWorker) {
		this.posted.push(msg)
	}
	terminate() {
		this.terminated = true
	}
	/** Messages of one type main has sent. */
	got(type: MainToWorker['type']) {
		return this.posted.filter((m) => m.type === type)
	}
	send(...msgs: WorkerToMain[]) {
		act(() => {
			for (const data of msgs) this.onmessage?.({ data })
		})
	}
	/** One pass with a single page. */
	layout() {
		const page = { page: { sec: 's', index: 0 }, items: [], lines: [] }
		this.send(
			{ type: 'pages', rev: 1, pages: [page] } as unknown as WorkerToMain,
			{
				type: 'layout',
				rev: 1,
				seq: 0,
				pageCount: 1,
				sections: [{ id: 's', pages: 1 }],
				overset: []
			} as WorkerToMain
		)
	}
}

let layout: LayoutState
let host: HTMLElement
let unmount = () => {}

/** The hook with the banners `app.tsx` shows for it, after a first layout. */
function open(): FakeWorker {
	const yDoc = new Y.Doc()
	function Host() {
		layout = useLayout(yDoc, { synced: false, canWrite: false })
		return (
			<>
				<Banners fontError={layout.fontError} onRetryFonts={layout.retryFonts} />
				{layout.failed && (
					<EngineStopped message={layout.failed} onRestart={layout.restart} />
				)}
			</>
		)
	}
	host = document.createElement('div')
	document.body.append(host)
	const root = createRoot(host)
	unmount = () => act(() => root.unmount())
	act(() => root.render(<Host />))
	const [worker] = FakeWorker.all
	worker.layout()
	return worker
}

const button = (label: string) =>
	[...host.querySelectorAll('button')].find((b) => b.textContent === label)

/** Click, then wait past `Button`'s 200 ms press animation. */
async function press(label: string) {
	const b = button(label)
	if (!b) throw new Error(`no button: ${label}`)
	act(() => b.click())
	await act(() => new Promise((r) => setTimeout(r, 300)))
}

beforeEach(() => {
	FakeWorker.all = []
	Object.assign(globalThis, { Worker: FakeWorker })
	jest.spyOn(console, 'warn').mockImplementation(() => {})
	jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
	unmount()
	host?.remove()
	Reflect.deleteProperty(globalThis, 'Worker')
	jest.restoreAllMocks()
})

it('doubles the font retry delay up to 30 s', () => {
	expect([0, 1, 2, 3, 4, 5, 50].map(retryDelay)).toEqual([
		2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000
	])
})

it('keeps the pages on a font error, until the next layout clears it', () => {
	const worker = open()
	const { pages } = layout
	expect(pages.size).toBe(1)
	expect(button('Retry now')).toBeUndefined()

	worker.send({ type: 'fontError', message: 'font x: HTTP 503' })
	expect(layout.fontError).toBe('font x: HTTP 503')
	expect(layout.failed).toBeUndefined()
	expect(layout.pages).toBe(pages)
	expect(worker.terminated).toBe(false)
	expect(button('Retry now')).toBeDefined()

	worker.layout()
	expect(layout.fontError).toBeUndefined()
	expect(button('Retry now')).toBeUndefined()
})

it('retries the fonts in the same worker', async () => {
	const worker = open()
	const { pages } = layout
	worker.send({ type: 'fontError', message: 'x' })
	await press('Retry now')
	expect(worker.got('retryFonts')).toHaveLength(1)
	expect(FakeWorker.all).toEqual([worker])
	expect(layout.pages).toBe(pages)
})

it('restarts a stopped engine in a new worker', async () => {
	const worker = open()
	act(() => {
		layout.setSpell(true, ['illo'])
		layout.setViewport([0, 1])
	})
	worker.send({ type: 'fontError', message: 'x' }, { type: 'error', message: 'boom' })
	expect(layout.failed).toBe('boom')
	expect(worker.terminated).toBe(true)
	expect(button('Reload')).toBeDefined()

	await press('Restart layout')
	expect(FakeWorker.all).toHaveLength(2)
	expect(layout.failed).toBeUndefined()
	expect(layout.fontError).toBeUndefined()
	expect(layout.pages.size).toBe(0)

	const next = FakeWorker.all[1]
	expect(next.got('init')).toHaveLength(1)
	expect(next.got('spell.config')).toEqual([{ type: 'spell.config', on: true, words: ['illo'] }])
	// The same pages as before are not taken for a repeat: the page list's effect gets through.
	act(() => layout.setViewport([0, 1]))
	expect(next.got('viewport')).toEqual([{ type: 'viewport', pages: [0, 1] }])
	next.layout()
	expect(layout.pages.size).toBe(1)
})

it('clears a font error on restart', () => {
	const worker = open()
	worker.send({ type: 'fontError', message: 'x' })
	act(() => layout.restart())
	expect(FakeWorker.all).toHaveLength(2)
	expect(layout.fontError).toBeUndefined()
})

// vim: ts=4
