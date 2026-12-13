// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Smart Upload Hook
 *
 * Wraps useUploadQueue with import/conversion detection.
 * When files with convertible MIME types are uploaded, presents
 * the user with a choice to upload as-is or convert to a native document.
 */

import { effectiveContentType } from '@cloudillo/core'
import { friendlyError, useAuth, useToast } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'

import { useContextAwareApi, useCtx, useCurrentContextIdTag } from '../../../context/index.js'
import { getImportHandlers, type ImportHandler } from '../../../manifest-registry.js'
import { convertToApp } from '../convert-to-app.js'
import { type UseUploadQueueOptions, useUploadQueue } from './useUploadQueue.js'

// ============================================
// TYPES
// ============================================

export interface PendingConversion {
	file: globalThis.File
	handlers: ImportHandler[]
}

// ============================================
// HOOK
// ============================================

export function useSmartUpload(options?: UseUploadQueueOptions) {
	const { t } = useTranslation()
	const [auth] = useAuth()
	const toast = useToast()
	const { api } = useContextAwareApi()
	const contextIdTag = useCurrentContextIdTag()
	// URL form of the context (`~` at home); `ownerTag` below is the real idTag and
	// belongs in the resId, not in the context segment.
	const urlCtx = useCtx().base
	const navigate = useNavigate()

	const uploadQueue = useUploadQueue(options)
	const [pendingConversions, setPendingConversions] = React.useState<PendingConversion[]>([])

	/**
	 * Handle files for upload — detects convertible types and shows dialog
	 */
	const handleFilesForUpload = React.useCallback(
		function handleFilesForUpload(files: globalThis.File[]) {
			// Skip import detection for remote uploads — just upload as files
			if (options?.apiOverride) {
				uploadQueue.addFiles(files)
				return
			}

			const plainFiles: globalThis.File[] = []
			const convertible: PendingConversion[] = []

			for (const file of files) {
				const handlers = getImportHandlers(detectMimeType(file))
				if (handlers.length > 0) {
					convertible.push({ file, handlers })
				} else {
					plainFiles.push(file)
				}
			}

			// Upload non-convertible files immediately
			if (plainFiles.length > 0) {
				uploadQueue.addFiles(plainFiles)
			}

			// Show dialog for convertible files
			if (convertible.length > 0) {
				setPendingConversions((prev) => [...prev, ...convertible])
			}
		},
		[uploadQueue.addFiles, options?.apiOverride]
	)

	/**
	 * Upload a convertible file as-is (user chose "Upload as file")
	 */
	const uploadAsFile = React.useCallback(
		function uploadAsFile(file: globalThis.File) {
			uploadQueue.addFiles([file])
			setPendingConversions((prev) => prev.filter((pc) => pc.file !== file))
		},
		[uploadQueue.addFiles]
	)

	/**
	 * Convert a file using the selected handler (user chose "Convert to...")
	 */
	const startConversion = React.useCallback(
		async function startConversion(file: globalThis.File, handler: ImportHandler) {
			if (!api) return

			// Remove from pending
			setPendingConversions((prev) => prev.filter((pc) => pc.file !== file))

			try {
				const ownerTag = contextIdTag || auth?.idTag
				if (!ownerTag) throw new Error('[SmartUpload] Missing owner tag for import')

				const path = await convertToApp({
					api,
					handler,
					fileName: file.name,
					sourceMimeType: detectMimeType(file),
					data: await file.arrayBuffer(),
					parentId: options?.parentId,
					channel: options?.channel,
					ownerTag,
					urlCtx,
					t
				})
				navigate(path)
			} catch (err) {
				console.error('[SmartUpload] Conversion failed:', err)
				toast.error(friendlyError(t, err))
			}
		},
		[
			api,
			auth?.idTag,
			contextIdTag,
			urlCtx,
			navigate,
			options?.parentId,
			options?.channel,
			t,
			toast
		]
	)

	/**
	 * Dismiss all pending conversions (upload all as files)
	 */
	const dismissAll = React.useCallback(
		function dismissAll() {
			const files = pendingConversions.map((pc) => pc.file)
			if (files.length > 0) {
				uploadQueue.addFiles(files)
			}
			setPendingConversions([])
		},
		[pendingConversions, uploadQueue.addFiles]
	)

	return {
		// Pass through upload queue interface
		...uploadQueue,
		// Smart upload additions
		handleFilesForUpload,
		pendingConversions,
		uploadAsFile,
		startConversion,
		dismissAll
	}
}

// ============================================
// HELPERS
// ============================================

/**
 * Detect MIME type with extension-based fallback.
 * Browsers often report .md files as "" or "text/plain" or "text/x-markdown", and
 * .docx/.xlsx as "" or "application/octet-stream".
 */
function detectMimeType(file: globalThis.File): string {
	if (file.type === 'text/x-markdown') return 'text/markdown'
	return effectiveContentType(file.type, file.name) || 'application/octet-stream'
}

// vim: ts=4
