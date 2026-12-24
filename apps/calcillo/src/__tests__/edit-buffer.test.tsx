/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The open cell edit that the grid and the embed share

import { act, cleanup, renderHook } from '@testing-library/react'

import { readCodecCtx } from '../crdt/doc'
import { insertRows } from '../crdt/mutations'
import { type EditBuffer, useEditBuffer } from '../grid/useEditBuffer'
import type { CommitResult } from '../session/session'
import { openSheet } from './helpers'

afterEach(cleanup)

function start(text: string, orig = text) {
	const { s, sheet, yDoc } = openSheet()
	const { result } = renderHook(() => useEditBuffer<EditBuffer>(s))
	const ctx = readCodecCtx(yDoc, sheet)
	act(() => result.current.setEdit({ text, orig, caret: text.length, ctx }))
	const written: string[] = []
	let done = 0
	/** Commits, and answers the write with `res` */
	const commit = (res: CommitResult | null = {}) => {
		let ok: boolean | undefined
		act(() => {
			ok = result.current.commit(
				(e) => {
					written.push(e.text)
					return res
				},
				() => {
					done++
				}
			)
		})
		return ok
	}
	return { yDoc, sheet, result, written, commit, done: () => done }
}

describe('useEditBuffer', () => {
	it('keeps a rejected edit open with the message, which the next change clears', () => {
		const { result, commit, done } = start('x', '')
		expect(commit({ error: 'no' })).toBe(false)
		expect(result.current.edit).toMatchObject({ text: 'x', error: 'no', focusAt: { caret: 1 } })
		act(() => result.current.change('x', 0)) // only the caret
		expect(result.current.edit).toMatchObject({ caret: 0, error: 'no' })
		act(() => result.current.change('xy', 2))
		expect(result.current.edit).toMatchObject({ text: 'xy', error: undefined })
		expect(done()).toBe(0)
	})

	it('writes a changed text only', () => {
		const same = start('x')
		expect(same.commit()).toBe(true)
		expect([same.written, same.done(), same.result.current.edit]).toEqual([[], 1, null])
		const changed = start('y', 'x')
		expect(changed.commit()).toBe(true)
		expect([changed.written, changed.done()]).toEqual([['y'], 1])
	})

	it('closes without `done` when the cell is gone', () => {
		const { result, commit, done } = start('y', 'x')
		expect(commit(null)).toBe(true)
		expect([done(), result.current.edit]).toEqual([0, null])
	})

	it('is closed at once for a second commit in the same event', () => {
		const { result, written } = start('y', 'x')
		const write = (e: EditBuffer) => {
			written.push(e.text)
			return {}
		}
		act(() => {
			result.current.commit(write, () => {})
			result.current.commit(write, () => {})
		})
		expect(written).toEqual(['y'])
	})

	it('references follow an inserted row, before and in a commit', () => {
		const { yDoc, sheet, result, written, commit } = start('=A3', '')
		insertRows(yDoc, sheet, 0, 1)
		act(() => result.current.follow())
		expect(result.current.edit).toMatchObject({ text: '=A4', focusAt: { caret: 3 } })
		insertRows(yDoc, sheet, 0, 1) // not notified yet
		commit()
		expect(written).toEqual(['=A5'])
	})
})

// vim: ts=4
