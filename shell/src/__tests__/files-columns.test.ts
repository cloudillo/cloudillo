// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Files list columns: the Date column's timestamp per sort key, sizes, and sort toggling */

import { formatFileSize } from '@cloudillo/core'

import { nextSort } from '../apps/files/atoms.js'
import type { File } from '../apps/files/types.js'
import { getDateForField } from '../apps/files/utils.js'
import { formatBytes } from '../utils.js'

const base: File = {
	id: 'e1',
	contentId: 'c1',
	fileName: 'a.txt',
	contentType: 'text/plain',
	createdAt: '2026-01-01T00:00:00Z',
	preset: ''
}

describe('getDateForField', () => {
	const used: File = {
		...base,
		userData: { modifiedAt: '2026-02-01T00:00:00Z', accessedAt: '2026-03-01T00:00:00Z' }
	}
	it('follows the sort key', () => {
		expect(getDateForField(used, 'modified')).toBe('2026-02-01T00:00:00Z')
		expect(getDateForField(used, 'recent')).toBe('2026-03-01T00:00:00Z')
		expect(getDateForField(used, 'created')).toBe('2026-01-01T00:00:00Z')
	})
	it('falls back to createdAt like the backend sort', () => {
		expect(getDateForField(base, 'modified')).toBe(base.createdAt)
		expect(getDateForField(base, 'recent')).toBe(base.createdAt)
	})
})

describe('formatBytes', () => {
	// separators follow the runtime locale
	const n = (v: number) =>
		new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(v)
	it('keeps the unit shape, one decimal above bytes', () => {
		expect(formatBytes(0)).toBe('0 B')
		expect(formatBytes(512)).toBe('512 B')
		expect(formatBytes(1536)).toBe(`${n(1.5)} KB`)
		expect(formatBytes(2.5 * 1024 * 1024)).toBe(`${n(2.5)} MB`)
		expect(formatBytes(1024 ** 5)).toBe(`${n(1024)} TB`)
	})
})

describe('formatFileSize', () => {
	it('marks the size of a live document as approximate', () => {
		expect(formatFileSize({ size: 512, fileType: 'CRDT' })).toBe('~512 B')
		expect(formatFileSize({ size: 512, fileType: 'RTDB' })).toBe('~512 B')
		expect(formatFileSize({ size: 512, fileType: 'BLOB' })).toBe('512 B')
		expect(formatFileSize({ size: 0 })).toBe('0 B')
	})
	it('gives nothing without a size', () => {
		expect(formatFileSize({ fileType: 'CRDT' })).toBeUndefined()
	})
})

describe('nextSort', () => {
	it('flips the same field, starts a new one at its default', () => {
		expect(nextSort({ field: 'name', dir: 'asc' }, 'name')).toEqual({
			field: 'name',
			dir: 'desc'
		})
		expect(nextSort({ field: 'name', dir: 'asc' }, 'size')).toEqual({
			field: 'size',
			dir: 'desc'
		})
		expect(nextSort({ field: 'size', dir: 'desc' }, 'name')).toEqual({
			field: 'name',
			dir: 'asc'
		})
	})
})

// vim: ts=4
