// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * QR Code property editor section
 */

import { ColorInput, Input, NativeSelect, PropertyField, PropertySection } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type * as Y from 'yjs'

import type {
	ObjectId,
	PrezilloObject,
	QrCodeObject,
	QrErrorCorrection,
	YPrezilloDocument
} from '../../crdt'
import {
	isInstance,
	isPropertyGroupLocked,
	resetPropertyGroup,
	unlockPropertyGroup,
	updateObject
} from '../../crdt'
import { useEdit } from '../../hooks/useEdit'
import { PropertyGroupHeader } from './PropertyGroupHeader'

export interface QRCodeSectionProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	object: PrezilloObject
}

const ERROR_CORRECTION_OPTIONS: { value: QrErrorCorrection; label: string }[] = [
	{ value: 'low', label: 'Low (7%)' },
	{ value: 'medium', label: 'Medium (15%)' },
	{ value: 'quartile', label: 'Quartile (25%)' },
	{ value: 'high', label: 'High (30%)' }
]

export function QRCodeSection({ doc, yDoc, object }: QRCodeSectionProps) {
	const { t } = useTranslation()
	const edit = useEdit()
	const objectId = object.id as ObjectId

	const qrObject = object as QrCodeObject

	// Check if this object is an instance of a template prototype
	const objectIsInstance = isInstance(doc, objectId)

	// Check lock state for each property group
	const urlLocked = isPropertyGroupLocked(doc, objectId, 'qrUrl')
	const colorsLocked = isPropertyGroupLocked(doc, objectId, 'qrColors')
	const errorCorrectionLocked = isPropertyGroupLocked(doc, objectId, 'qrErrorCorrection')

	// Unlock/reset handlers
	const handleUnlockUrl = React.useCallback(() => {
		edit(() => unlockPropertyGroup(yDoc, doc, objectId, 'qrUrl'))
	}, [edit, yDoc, doc, objectId])

	const handleResetUrl = React.useCallback(() => {
		edit(() => resetPropertyGroup(yDoc, doc, objectId, 'qrUrl'))
	}, [edit, yDoc, doc, objectId])

	const handleUnlockColors = React.useCallback(() => {
		edit(() => unlockPropertyGroup(yDoc, doc, objectId, 'qrColors'))
	}, [edit, yDoc, doc, objectId])

	const handleResetColors = React.useCallback(() => {
		edit(() => resetPropertyGroup(yDoc, doc, objectId, 'qrColors'))
	}, [edit, yDoc, doc, objectId])

	const handleUnlockErrorCorrection = React.useCallback(() => {
		edit(() => unlockPropertyGroup(yDoc, doc, objectId, 'qrErrorCorrection'))
	}, [edit, yDoc, doc, objectId])

	const handleResetErrorCorrection = React.useCallback(() => {
		edit(() => resetPropertyGroup(yDoc, doc, objectId, 'qrErrorCorrection'))
	}, [edit, yDoc, doc, objectId])

	// Determine disabled states
	const urlDisabled = objectIsInstance && urlLocked
	const colorsDisabled = objectIsInstance && colorsLocked
	const errorCorrectionDisabled = objectIsInstance && errorCorrectionLocked

	// Local state for URL input - only sync to CRDT on blur
	const [localUrl, setLocalUrl] = React.useState(qrObject.url || '')

	// Refs to track pending changes for flush on unmount
	const pendingUrlRef = React.useRef<string | null>(null)
	const objectIdRef = React.useRef(object.id)
	objectIdRef.current = object.id

	// Flush pending URL change to CRDT
	const flushPendingUrl = React.useCallback(() => {
		const url = pendingUrlRef.current
		if (url !== null && !urlDisabled) {
			edit(() => updateObject(yDoc, doc, objectIdRef.current as ObjectId, { url }))
			pendingUrlRef.current = null
		}
	}, [edit, yDoc, doc, urlDisabled])

	// Flush pending changes on unmount
	React.useEffect(() => {
		return () => {
			flushPendingUrl()
		}
	}, [flushPendingUrl])

	// Sync local state when external value changes (only if no pending edit)
	React.useEffect(() => {
		if (pendingUrlRef.current === null) {
			setLocalUrl(qrObject.url || '')
		}
	}, [qrObject.url])

	const handleUrlChange = React.useCallback(
		(e: React.ChangeEvent<HTMLInputElement>) => {
			if (urlDisabled) return
			const value = e.target.value
			setLocalUrl(value)
			pendingUrlRef.current = value
		},
		[urlDisabled]
	)

	const handleUrlBlur = React.useCallback(() => {
		flushPendingUrl()
	}, [flushPendingUrl])

	const handleErrorCorrectionChange = React.useCallback(
		(e: React.ChangeEvent<HTMLSelectElement>) => {
			if (errorCorrectionDisabled) return
			edit(() =>
				updateObject(yDoc, doc, objectId, {
					errorCorrection: e.target.value as QrErrorCorrection
				})
			)
		},
		[edit, yDoc, doc, objectId, errorCorrectionDisabled]
	)

	const handleForegroundChange = React.useCallback(
		(color: string) => {
			if (colorsDisabled) return
			edit(() =>
				updateObject(yDoc, doc, objectId, {
					foreground: color
				})
			)
		},
		[edit, yDoc, doc, objectId, colorsDisabled]
	)

	const handleBackgroundChange = React.useCallback(
		(color: string) => {
			if (colorsDisabled) return
			edit(() =>
				updateObject(yDoc, doc, objectId, {
					background: color
				})
			)
		},
		[edit, yDoc, doc, objectId, colorsDisabled]
	)

	// Only show for qrcode objects
	if (object.type !== 'qrcode') return null

	return (
		<PropertySection title={t('QR Code')} defaultExpanded>
			{/* URL with lock */}
			<PropertyGroupHeader
				label="URL"
				isInstance={objectIsInstance}
				isLocked={urlLocked}
				onUnlock={handleUnlockUrl}
				onReset={handleResetUrl}
			/>
			<div className={urlDisabled ? 'c-property-field--locked mb-2' : 'mb-2'}>
				<Input
					value={localUrl}
					onChange={handleUrlChange}
					onBlur={handleUrlBlur}
					placeholder="https://cloudillo.org"
					className="c-input--full"
					disabled={urlDisabled}
				/>
			</div>

			{/* Error correction level with lock */}
			<PropertyGroupHeader
				label={t('Level')}
				isInstance={objectIsInstance}
				isLocked={errorCorrectionLocked}
				onUnlock={handleUnlockErrorCorrection}
				onReset={handleResetErrorCorrection}
			/>
			<div className={errorCorrectionDisabled ? 'c-property-field--locked mb-2' : 'mb-2'}>
				<NativeSelect
					value={qrObject.errorCorrection || 'medium'}
					onChange={handleErrorCorrectionChange}
					className="c-input--full"
					disabled={errorCorrectionDisabled}
				>
					{ERROR_CORRECTION_OPTIONS.map((opt) => (
						<option key={opt.value} value={opt.value}>
							{t(opt.label)}
						</option>
					))}
				</NativeSelect>
			</div>

			{/* Colors with lock */}
			<PropertyGroupHeader
				label={t('Colors')}
				isInstance={objectIsInstance}
				isLocked={colorsLocked}
				onUnlock={handleUnlockColors}
				onReset={handleResetColors}
			/>
			<div className={colorsDisabled ? 'c-property-field--locked' : ''}>
				<PropertyField label="FG" labelWidth={30}>
					<ColorInput
						value={qrObject.foreground || '#000000'}
						onChange={handleForegroundChange}
						disabled={colorsDisabled}
					/>
				</PropertyField>

				<PropertyField label="BG" labelWidth={30}>
					<ColorInput
						value={qrObject.background || '#ffffff'}
						onChange={handleBackgroundChange}
						disabled={colorsDisabled}
					/>
				</PropertyField>
			</div>
		</PropertySection>
	)
}

// vim: ts=4
