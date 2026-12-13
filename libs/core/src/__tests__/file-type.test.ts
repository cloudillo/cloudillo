// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { effectiveContentType, extOf } from '../file-type'

describe('effectiveContentType', () => {
	it("maps a generic type to the extension's viewer-app type", () => {
		expect(effectiveContentType('application/octet-stream', 'a.DOCX')).toBe(
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
		)
		expect(effectiveContentType('', 'notes.md')).toBe('text/markdown')
	})

	it('keeps a specific type, and a generic one with no mapped extension', () => {
		expect(effectiveContentType('application/pdf', 'a.docx')).toBe('application/pdf')
		expect(effectiveContentType('text/plain', 'a.txt')).toBe('text/plain')
	})
})

describe('extOf', () => {
	it('returns the lower-cased last extension, or undefined', () => {
		expect(extOf('a.B.MD')).toBe('md')
		expect(extOf('noext')).toBeUndefined()
	})
})

// vim: ts=4
