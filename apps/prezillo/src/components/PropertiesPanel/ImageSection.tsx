// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { Button, PropertySection, TextArea } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type * as Y from 'yjs'

import type { ImageObject, ObjectId, YPrezilloDocument } from '../../crdt'
import { getObject, isLocked, resetPropertyGroup, updateObject } from '../../crdt'
import { useLockableProperty } from '../../hooks'
import { useEdit } from '../../hooks/useEdit'
import { InheritMarker } from './InheritMarker'
import type { CanvasMode } from './PrezilloPropertiesPanel'

export interface ImageSectionProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	object: ImageObject
	/** Opens the file picker to swap the file of the image */
	onReplaceImage?: (id: ObjectId) => void
	/** Enters crop mode; missing while the image can't enter it */
	onCropImage?: (id: ObjectId) => void
	canvasMode?: CanvasMode | null
	/** A step is selected: the crop can only be edited on *Slide* */
	stepActive?: boolean
}

/** Mount it with the object id as its `key`: it holds an alt text that is not written yet */
export function ImageSection({
	doc,
	yDoc,
	object,
	onReplaceImage,
	onCropImage,
	canvasMode,
	stepActive
}: ImageSectionProps) {
	const { t } = useTranslation()
	const edit = useEdit()
	const { id, alt = '' } = object
	// Writes made during a canvas mode belong to its one undo step
	const mergeKey = canvasMode?.id === id ? canvasMode.mergeKey : undefined
	const pictureLock = useLockableProperty(yDoc, doc, id, 'picture')
	const cropBlocked = stepActive ? t('Edit on Slide') : undefined
	const altLock = useLockableProperty(yDoc, doc, id, 'alt')

	// Written on blur, so that typing is one undo step
	const [localAlt, setLocalAlt] = React.useState(alt)
	const pendingAltRef = React.useRef<string | null>(null)

	const showStoredAlt = React.useCallback(() => {
		const stored = getObject(doc, id)
		setLocalAlt((stored?.type === 'image' && stored.alt) || '')
	}, [doc, id])

	const flushPendingAlt = React.useCallback(() => {
		const pending = pendingAltRef.current
		if (pending === null) return
		pendingAltRef.current = null
		// It can be locked while the text is typed
		if (isLocked(doc, id)) showStoredAlt()
		else edit(() => updateObject(yDoc, doc, id, { alt: pending.trim() }), mergeKey)
	}, [edit, yDoc, doc, id, mergeKey, showStoredAlt])

	function resetAlt() {
		// Or the blur would write it back
		pendingAltRef.current = null
		edit(() => resetPropertyGroup(yDoc, doc, id, 'alt'), mergeKey)
		showStoredAlt()
	}

	// Selecting something else unmounts the section, without a blur
	React.useEffect(() => flushPendingAlt, [flushPendingAlt])

	// Changed elsewhere: by someone else, or by undo
	React.useEffect(() => {
		if (pendingAltRef.current === null) setLocalAlt(alt)
	}, [alt])

	return (
		<PropertySection title={t('Image')} persistKey="image">
			<div className="c-hbox flex-wrap g-1 mb-2">
				{onReplaceImage && (
					<Button size="sm" onClick={() => onReplaceImage(id)}>
						{t('Replace…')}
					</Button>
				)}
				{onCropImage && (
					<Button
						size="sm"
						disabled={canvasMode?.kind === 'crop' || undefined}
						disabledReason={cropBlocked}
						onClick={() => onCropImage(id)}
					>
						{t('Crop')}
					</Button>
				)}
				{object.crop && (
					<Button
						size="sm"
						disabledReason={cropBlocked}
						onClick={() =>
							edit(() => updateObject(yDoc, doc, id, { crop: undefined }), mergeKey)
						}
					>
						{t('Reset crop')}
					</Button>
				)}
				<InheritMarker
					kind="appearance"
					// The reset would change the crop
					isInstance={pictureLock.isInstance && (pictureLock.isLocked || !stepActive)}
					isLocked={pictureLock.isLocked}
					onReset={() =>
						edit(() => resetPropertyGroup(yDoc, doc, id, 'picture'), mergeKey)
					}
				/>
			</div>
			<div className="c-property-row">
				<span className="c-property-group-label flex-fill">{t('Alt text')}</span>
				<InheritMarker
					kind="appearance"
					isInstance={altLock.isInstance}
					isLocked={altLock.isLocked}
					onReset={resetAlt}
				/>
			</div>
			<TextArea
				value={localAlt}
				rows={2}
				onChange={(evt: React.ChangeEvent<HTMLTextAreaElement>) => {
					setLocalAlt(evt.target.value)
					pendingAltRef.current = evt.target.value
				}}
				onBlur={flushPendingAlt}
				placeholder={t("Describe the image for people who can't see it")}
				aria-label={t('Alt text')}
				className="c-input--full"
			/>
		</PropertySection>
	)
}

// vim: ts=4
