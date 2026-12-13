// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Convert source bytes into a new native document via the import pipeline:
 * create → rename → setPendingImport, then returns the app path (with `import=1`) to open.
 * Shared by smart upload and the Files context menu's "Convert to…" action.
 */

import { type ApiClient, MAX_FILE_PREVIEW_BYTES, readCapped } from '@cloudillo/core'
import type { TFunction } from 'i18next'

import type { ImportHandler } from '../../manifest-registry.js'
import { setPendingImport } from '../../message-bus/handlers/import.js'
import { appPath, type CtxBase } from '../../routes.js'
import { arrayBufferToBase64 } from '../../utils.js'
import { type File, isFileProcessing } from './types.js'

/**
 * "Convert to…" is offered for a local, single BLOB. Mirrored/broken rows are skipped — their
 * bytes live on the upstream node.
 */
export function canConvert(
	file: File,
	opts: {
		isSingleSelect: boolean
		isRemoteBrowsing?: boolean
		isManagedView: boolean
		canCreate?: boolean
	}
): boolean {
	return (
		opts.isSingleSelect &&
		!opts.isRemoteBrowsing &&
		!opts.isManagedView &&
		!!opts.canCreate &&
		file.fileType === 'BLOB' &&
		!isFileProcessing(file) &&
		!file.upstream?.idTag &&
		!file.brokenAt
	)
}

/** The source bytes to convert, or `'tooLarge'` past the browser-side parse cap. */
export async function fetchConvertSource(url: string): Promise<ArrayBuffer | 'tooLarge'> {
	// The SW attaches auth to API fetches, as for viewer media GETs
	const res = await fetch(url)
	if (!res.ok) throw new Error(`[convertToApp] Fetch failed: ${res.status}`)
	const { bytes, truncated } = await readCapped(res, MAX_FILE_PREVIEW_BYTES)
	return truncated ? 'tooLarge' : (bytes.buffer as ArrayBuffer)
}

export interface ConvertToAppOptions {
	api: ApiClient
	handler: ImportHandler
	fileName: string
	sourceMimeType: string
	/** Raw source bytes; `text/*` is normalised to UTF-8 here */
	data: ArrayBuffer
	parentId?: string | null
	/** Only used when there is no `parentId` */
	channel?: string
	/** Real idTag of the owning context (goes into the resId) */
	ownerTag: string
	/** URL form of the context (`~` at home) */
	urlCtx: CtxBase
	t: TFunction
}

export async function convertToApp({
	api,
	handler,
	fileName,
	sourceMimeType,
	data,
	parentId,
	channel,
	ownerTag,
	urlCtx,
	t
}: ConvertToAppOptions): Promise<string> {
	// As `File.text()` does: BOM stripped, bad bytes → U+FFFD
	if (sourceMimeType.startsWith('text/')) {
		data = new TextEncoder().encode(new TextDecoder().decode(data)).buffer as ArrayBuffer
	}
	// Create document (RTDB for apps like notillo, CRDT for others)
	const fileType = handler.manifest.capabilities?.includes('rtdb') ? 'RTDB' : 'CRDT'
	const res = await api.files.create({
		fileType,
		contentType: handler.targetMimeType,
		parentId: parentId || undefined,
		channel: parentId ? undefined : channel
	})
	if (!res?.contentId) throw new Error('[convertToApp] Failed to create document: no fileId')

	// Set filename (strip extension)
	const baseName = fileName.replace(/\.[^.]+$/, '')
	await api.files.update(res.id, { fileName: baseName || t('Untitled document') })

	const resId = `${ownerTag}:${res.contentId}`
	setPendingImport(resId, {
		sourceMimeType,
		fileName,
		data: arrayBufferToBase64(new Uint8Array(data))
	})

	return appPath(urlCtx, handler.manifest.id, resId, { import: 1 })
}

// vim: ts=4
