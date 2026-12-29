// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Media insertion for the canvas tools: the Image and Document tools both open
 * the shell's picker, place the object at the given canvas center and switch the
 * tool back through `onInsertComplete` — one implementation keyed by kind.
 */

import {
	type DocLinkResult,
	type DocPickResult,
	getAppBus,
	type MediaFileResolvedPush,
	type MediaPickResult
} from '@cloudillo/core'
import type { EditFn, Editor } from '@cloudillo/crdt'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type * as Y from 'yjs'

import type {
	DocumentObject,
	ImageObject,
	ObjectId,
	PrezilloObject,
	YPrezilloDocument
} from '../crdt/index.js'
import {
	addObject,
	findViewAtPoint,
	getObject,
	getViewOrigin,
	isLocked,
	updateObject
} from '../crdt/index.js'

export type MediaInsertKind = 'image' | 'document'

export interface UseMediaInsertHandlerOptions {
	yDoc: Y.Doc
	/** Where objects are inserted: the step document while a step is selected */
	doc: YPrezilloDocument
	/** The real document: file ids belong to the whole slide, and `followUp` needs its Yjs map */
	baseDoc: YPrezilloDocument
	/** The object goes on a template (see `onObjectCreated`), not on the slide under it */
	templateSelected?: boolean
	edit: EditFn
	/** Swaps in the final file id within the undo step of the insert; does nothing when read-only */
	followUp: Editor<unknown>['followUp']
	enabled: boolean
	documentFileId?: string // For visibility comparison in the picker
	/** Runs inside the insert's `edit`, so its writes join that undo step */
	onObjectCreated?: (id: ObjectId) => void
	onInsertComplete?: () => void // Called after insertion to switch tool
	/** Called when `replaceImage` has written the new file, which can be long after the call */
	onImageReplaced?: (id: ObjectId) => void
}

// Default sizes (aspect ratio determined by the actual image for images)
const DEFAULT_IMAGE_SIZE = 300
const DEFAULT_DOC_WIDTH = 400
const DEFAULT_DOC_HEIGHT = 300

// Module-level: the temp ID -> object ID mapping must survive re-renders. `doc` is the real one.
const pendingTempIds = new Map<
	string,
	{ yDoc: Y.Doc; doc: YPrezilloDocument; objectId: ObjectId; replace?: boolean }
>()
// Final ids that arrived before anything waited for them: the push can overtake the picker's result
const earlyFinalIds = new Map<string, string>()

/** The final id of a temp one, if it has arrived already; any other id as it is */
function takeFinalId(id: string): string {
	const finalId = earlyFinalIds.get(id) ?? id
	earlyFinalIds.delete(id)
	return finalId
}

/**
 * Register a temp file ID for resolution.
 * Used by PPTX import to share the same resolution listener as MediaPicker.
 * @param doc - The real document, not that of a step
 */
export function registerPendingImageTempId(
	tempId: string,
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId
): void {
	const fileId = takeFinalId(tempId)
	if (fileId === tempId) pendingTempIds.set(tempId, { yDoc, doc, objectId })
	else updateObject(yDoc, doc, objectId, { fileId })
}

/**
 * Add an object given in canvas coordinates to the slide under its center, which the fade-in at a
 * step needs; off the slides it stays in canvas coordinates.
 */
export function addObjectOnSlide(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	object: PrezilloObject
): ObjectId {
	const { x, y, width, height } = object
	const viewId = findViewAtPoint(doc, x + width / 2, y + height / 2)
	const origin = viewId && getViewOrigin(doc, viewId)
	if (!origin) return addObject(yDoc, doc, object)
	const onSlide = { ...object, x: x - origin.x, y: y - origin.y }
	return addObject(yDoc, doc, onSlide, undefined, undefined, viewId)
}

function useMediaInsertHandler(kind: MediaInsertKind, options: UseMediaInsertHandlerOptions) {
	const {
		yDoc,
		doc,
		baseDoc,
		templateSelected,
		edit,
		followUp,
		enabled,
		documentFileId,
		onObjectCreated,
		onInsertComplete,
		onImageReplaced
	} = options
	const { t } = useTranslation()

	// Track if we're currently inserting (to prevent double-opens)
	const [isInserting, setIsInserting] = React.useState(false)

	const onImageReplacedRef = React.useRef(onImageReplaced)
	onImageReplacedRef.current = onImageReplaced

	const writeReplacement = React.useCallback(
		(yDoc: Y.Doc, doc: YPrezilloDocument, id: ObjectId, fileId: string) => {
			// It can be removed or locked while the picker is open or the file uploads
			if (getObject(doc, id)?.type !== 'image' || isLocked(doc, id)) return
			edit(() => {
				// The crop is in fractions of the old image, and would stretch the new one
				updateObject(yDoc, doc, id, { fileId, crop: undefined })
			})
			onImageReplacedRef.current?.(id)
		},
		[edit]
	)

	// Set up listener for file ID resolution messages. Only images get temp IDs,
	// and the bus keeps ONE handler per message type — registering from the
	// document hook too would just take the slot from a future subscriber.
	React.useEffect(() => {
		if (kind !== 'image') return
		const bus = getAppBus()

		const handleFileResolved = (msg: MediaFileResolvedPush) => {
			const { tempId, finalId } = msg.payload
			const pending = pendingTempIds.get(tempId)

			if (pending) {
				console.log('[ImageHandler] Resolving temp ID:', tempId, '->', finalId)
				// Refused when write access was lost during the upload
				if (pending.replace) {
					writeReplacement(pending.yDoc, pending.doc, pending.objectId, finalId)
				} else {
					followUp(pending.doc.o, pending.objectId, () =>
						updateObject(pending.yDoc, pending.doc, pending.objectId, {
							fileId: finalId
						})
					)
				}
				pendingTempIds.delete(tempId)
			} else {
				earlyFinalIds.set(tempId, finalId)
			}
		}

		bus.on('media:file.resolved', handleFileResolved)

		return () => {
			bus.off('media:file.resolved', handleFileResolved)
		}
	}, [kind, followUp, writeReplacement])

	const insert = React.useCallback(
		async (centerX: number = 0, centerY: number = 0, link?: DocLinkResult) => {
			// A pre-resolved `link` (pasted `cl:` ref) skips the picker and works with any tool
			if ((!enabled && !link) || isInserting) return

			setIsInserting(true)

			try {
				const bus = getAppBus()
				const result =
					kind === 'image'
						? await bus.pickMedia({
								mediaType: 'image/*',
								documentFileId,
								title: t('Insert Image')
							})
						: (link ??
							(await bus.pickDocument({
								sourceFileId: documentFileId,
								title: t('Embed Document')
							})))

				if (!result) {
					// User cancelled the picker
					onInsertComplete?.()
					return
				}

				let obj: Omit<ImageObject, 'id'> | Omit<DocumentObject, 'id'>
				if (kind === 'image') {
					const picked = result as MediaPickResult
					const [width, height] = picked.dim || [DEFAULT_IMAGE_SIZE, DEFAULT_IMAGE_SIZE]
					obj = {
						type: 'image',
						x: centerX - width / 2,
						y: centerY - height / 2,
						width,
						height,
						fileId: takeFinalId(picked.fileId),
						rotation: 0,
						pivotX: 0.5,
						pivotY: 0.5,
						opacity: 1,
						visible: true,
						locked: false,
						hidden: false
					}
				} else {
					const picked = result as DocPickResult
					obj = {
						type: 'document',
						x: centerX - DEFAULT_DOC_WIDTH / 2,
						y: centerY - DEFAULT_DOC_HEIGHT / 2,
						width: DEFAULT_DOC_WIDTH,
						height: DEFAULT_DOC_HEIGHT,
						fileId: picked.fileId,
						contentType: picked.contentType,
						appId: picked.appId,
						...(link?.nav && { navState: link.nav }),
						rotation: 0,
						pivotX: 0.5,
						pivotY: 0.5,
						opacity: 1,
						visible: true,
						locked: false,
						hidden: false
					}
				}

				const objectId = edit(() => {
					const add = templateSelected ? addObject : addObjectOnSlide
					const id = add(yDoc, doc, obj as PrezilloObject)
					onObjectCreated?.(id)
					return id
				})

				if (objectId && kind === 'image' && obj.fileId.startsWith('@')) {
					pendingTempIds.set(obj.fileId, { yDoc, doc: baseDoc, objectId })
				}

				// A paste didn't start from the tool, so it has no tool to switch back
				if (!link) onInsertComplete?.()
			} catch (error) {
				console.error(
					kind === 'image' ? 'Failed to insert image:' : 'Failed to embed document:',
					error
				)
				// Without this the tool stays on 'image': the effect that opens the
				// picker is keyed on activeTool alone, so re-clicking the button changes
				// nothing and the tool is inert until the user switches away and back.
				if (!link) onInsertComplete?.()
			} finally {
				setIsInserting(false)
			}
		},
		[
			enabled,
			isInserting,
			kind,
			yDoc,
			doc,
			baseDoc,
			templateSelected,
			edit,
			documentFileId,
			onObjectCreated,
			onInsertComplete,
			t
		]
	)

	/** Swaps the file of an existing image, as one undo step */
	const replaceImage = React.useCallback(
		async (id: ObjectId) => {
			if (isInserting) return
			setIsInserting(true)
			try {
				const picked = await getAppBus().pickMedia({
					mediaType: 'image/*',
					documentFileId,
					title: t('Replace image')
				})
				if (!picked) return
				const fileId = takeFinalId(picked.fileId)
				if (fileId.startsWith('@')) {
					// Written once the id is final: `followUp` would join the step that inserted the
					// image, and one undo would then remove the image itself
					pendingTempIds.set(fileId, {
						yDoc,
						doc: baseDoc,
						objectId: id,
						replace: true
					})
				} else {
					writeReplacement(yDoc, baseDoc, id, fileId)
				}
			} catch (error) {
				console.error('Failed to replace image:', error)
			} finally {
				setIsInserting(false)
			}
		},
		[isInserting, documentFileId, t, yDoc, baseDoc, writeReplacement]
	)

	return React.useMemo(
		() => ({
			isInserting,
			insert,
			replaceImage
		}),
		[isInserting, insert, replaceImage]
	)
}

export interface UseImageHandlerOptions extends UseMediaInsertHandlerOptions {}

/**
 * Image tool handler: opens the MediaPicker and places the image at the given center, or swaps the
 * file of an existing image.
 */
export function useImageHandler(options: UseImageHandlerOptions) {
	const { insert, isInserting, replaceImage } = useMediaInsertHandler('image', options)
	return React.useMemo(
		() => ({ isInserting, insertImage: insert, replaceImage }),
		[isInserting, insert, replaceImage]
	)
}

export interface UseDocumentHandlerOptions extends UseMediaInsertHandlerOptions {}

/** Document tool handler: opens the DocumentPicker and places the embed at the given center. */
export function useDocumentHandler(options: UseDocumentHandlerOptions) {
	const { insert, isInserting } = useMediaInsertHandler('document', options)
	return React.useMemo(() => ({ isInserting, insertDocument: insert }), [isInserting, insert])
}

// vim: ts=4
