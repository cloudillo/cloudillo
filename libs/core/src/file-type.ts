// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Files above this are refused rather than parsed (previewed or converted) in the browser */
export const MAX_FILE_PREVIEW_BYTES = 20 * 1024 * 1024

/** Types a browser or an older node stores when it does not know better */
export function isGenericType(contentType: string): boolean {
	return (
		contentType === '' ||
		contentType === 'application/octet-stream' ||
		contentType === 'text/plain'
	)
}

export const MIME_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
export const MIME_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** Extensions whose viewer app (viewillo) is resolved by MIME type */
const EXT_MIME: Record<string, string> = {
	docx: MIME_DOCX,
	xlsx: MIME_XLSX,
	md: 'text/markdown',
	markdown: 'text/markdown'
}

/** Lower-cased extension of a file name, `undefined` when it has none */
export function extOf(fileName: string): string | undefined {
	return fileName.includes('.') ? fileName.split('.').pop()?.toLowerCase() : undefined
}

/**
 * The type to resolve a viewer app by: a generic stored type is replaced by the one the file
 * name's extension implies, when there is one. Specific types stay as they are.
 */
export function effectiveContentType(contentType = '', fileName?: string): string {
	if (!fileName || !isGenericType(contentType)) return contentType
	const ext = extOf(fileName)
	return ext && Object.hasOwn(EXT_MIME, ext) ? EXT_MIME[ext] : contentType
}

// vim: ts=4
