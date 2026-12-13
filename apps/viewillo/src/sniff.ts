// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { MIME_DOCX, MIME_XLSX } from '@cloudillo/core'

/**
 * The type of a file whose metadata gave only a generic one. The shell routes only docx, xlsx
 * and markdown here, so this tells those apart; anything else stays `undefined`.
 */
export function sniffType(bytes: Uint8Array): string | undefined {
	if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
		// Local ZIP headers hold the entry names in plain text
		const head = new TextDecoder('latin1').decode(bytes.subarray(0, 64 * 1024))
		if (head.includes('word/document.xml')) return MIME_DOCX
		if (head.includes('xl/workbook.xml')) return MIME_XLSX
		return undefined
	}
	return bytes.subarray(0, 8 * 1024).includes(0) ? undefined : 'text/markdown'
}

// vim: ts=4
