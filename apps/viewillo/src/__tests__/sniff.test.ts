// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { MIME_DOCX } from '@cloudillo/core'

import { sniffType } from '../sniff.js'

const bytes = (s: string) => new Uint8Array([...s].map((c) => c.charCodeAt(0)))

describe('sniffType', () => {
	it('tells a docx ZIP by its entry names', () => {
		expect(sniffType(bytes('PK\x03\x04....word/document.xml...'))).toBe(MIME_DOCX)
	})

	it('takes plain text for markdown', () => {
		expect(sniffType(bytes('# Title\n\nSome text'))).toBe('text/markdown')
	})

	it('leaves binary with a NUL byte generic', () => {
		expect(sniffType(bytes('\x89PNG\x00\x00'))).toBeUndefined()
	})
})

// vim: ts=4
