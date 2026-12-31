// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type ApiClient, DEFAULT_UPLOAD_PROFILE, UploadError } from '@cloudillo/core'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { useContextAwareApi } from '../../../context/index.js'
import { getUploadErrorMessage } from '../../../upload-errors.js'

export interface UploadItem {
	id: string
	file: globalThis.File
	progress: number
	status: 'queued' | 'uploading' | 'complete' | 'error'
	error?: string
	fileId?: string
	existed?: boolean
	/** A new version of an existing BLOB entry (`files.replaceContent`), not a new file */
	replace?: { entryId: string; expectedFileId: string }
}

export interface UseUploadQueueOptions {
	parentId?: string | null
	onUploadComplete?: () => void
	apiOverride?: ApiClient | null
	/** Absolute `@tenant~name` room the uploads go into */
	channel?: string
}

let uploadIdCounter = 0

export function useUploadQueue(options?: UseUploadQueueOptions) {
	const { t } = useTranslation()
	const { api } = useContextAwareApi()
	const [queue, setQueue] = React.useState<UploadItem[]>([])
	const [isUploading, setIsUploading] = React.useState(false)
	const processingRef = React.useRef(false)

	const { parentId, onUploadComplete, apiOverride, channel } = options || {}

	// Add files to the upload queue
	const addFiles = React.useCallback(function addFiles(files: globalThis.File[]) {
		const newItems: UploadItem[] = files.map((file) => ({
			id: `upload-${++uploadIdCounter}`,
			file,
			progress: 0,
			status: 'queued' as const
		}))

		setQueue((prev) => [...prev, ...newItems])
	}, [])

	// Queue a new version of `entryId`; `expectedFileId` is its current contentId (If-Match)
	const addReplacement = React.useCallback(function addReplacement(
		file: globalThis.File,
		entryId: string,
		expectedFileId: string
	) {
		setQueue((prev) => [
			...prev,
			{
				id: `upload-${++uploadIdCounter}`,
				file,
				progress: 0,
				status: 'queued' as const,
				replace: { entryId, expectedFileId }
			}
		])
	}, [])

	// Remove an item from the queue
	const removeItem = React.useCallback(function removeItem(id: string) {
		setQueue((prev) => prev.filter((item) => item.id !== id))
	}, [])

	// Clear completed items
	const clearCompleted = React.useCallback(function clearCompleted() {
		setQueue((prev) => prev.filter((item) => item.status !== 'complete'))
	}, [])

	// Clear all items
	const clearAll = React.useCallback(function clearAll() {
		setQueue([])
	}, [])

	// Process the queue
	React.useEffect(
		function processQueue() {
			const effectiveApi = apiOverride ?? api
			if (!effectiveApi || processingRef.current) return

			const nextItem = queue.find((item) => item.status === 'queued')
			if (!nextItem) {
				if (isUploading) {
					setIsUploading(false)
				}
				return
			}

			processingRef.current = true
			setIsUploading(true)

			// Mark item as uploading
			setQueue((prev) =>
				prev.map((item) =>
					item.id === nextItem.id ? { ...item, status: 'uploading' as const } : item
				)
			)

			;(async function uploadFile() {
				try {
					if (nextItem.replace) {
						await effectiveApi.files.replaceContent(
							nextItem.replace.entryId,
							nextItem.file,
							nextItem.replace.expectedFileId,
							{ contentType: nextItem.file.type }
						)
						// No onUploadComplete: no new row, and the swap lands later via filesChanged
						setQueue((prev) =>
							prev.map((item) =>
								item.id === nextItem.id
									? { ...item, status: 'complete' as const, progress: 100 }
									: item
							)
						)
						return
					}
					// Upload the file
					const result = await effectiveApi.files.uploadBlob(
						DEFAULT_UPLOAD_PROFILE, // preset
						nextItem.file.name,
						nextItem.file,
						nextItem.file.type,
						// Inside a folder the server inherits its room; channel only at a root
						parentId ? { parentId } : channel ? { channel } : undefined
					)

					// Mark as complete
					setQueue((prev) =>
						prev.map((item) =>
							item.id === nextItem.id
								? {
										...item,
										status: 'complete' as const,
										progress: 100,
										fileId: result.contentId,
										existed: result.existed
									}
								: item
						)
					)

					// Notify completion
					onUploadComplete?.()
				} catch (err) {
					console.error('[Files] upload failed', err)
					// Mark as error
					setQueue((prev) =>
						prev.map((item) =>
							item.id === nextItem.id
								? {
										...item,
										status: 'error' as const,
										error:
											err instanceof UploadError && err.status === 412
												? t(
														'This file changed while you were uploading. Try again.'
													)
												: getUploadErrorMessage(t, err)
									}
								: item
						)
					)
				} finally {
					processingRef.current = false
				}
			})()
		},
		[api, apiOverride, queue, parentId, channel, onUploadComplete, isUploading, t]
	)

	const stats = React.useMemo(
		function computeStats() {
			const total = queue.length
			const completed = queue.filter((item) => item.status === 'complete').length
			const errors = queue.filter((item) => item.status === 'error').length
			const pending = queue.filter(
				(item) => item.status === 'queued' || item.status === 'uploading'
			).length

			return { total, completed, errors, pending }
		},
		[queue]
	)

	return {
		queue,
		isUploading,
		stats,
		addFiles,
		addReplacement,
		removeItem,
		clearCompleted,
		clearAll
	}
}

// vim: ts=4
