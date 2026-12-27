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
import { updateObject } from '../../crdt'
import { type UseLockablePropertyResult, useLockableProperty } from '../../hooks'
import { InheritMarker } from './InheritMarker'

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
	const objectId = object.id as ObjectId
	const qrObject = object as QrCodeObject

	const url = useLockableProperty(yDoc, doc, objectId, 'qrUrl')
	const colors = useLockableProperty(yDoc, doc, objectId, 'qrColors')
	const errorCorrection = useLockableProperty(yDoc, doc, objectId, 'qrErrorCorrection')

	// Local state for URL input - only sync to CRDT on blur
	const [localUrl, setLocalUrl] = React.useState(qrObject.url || '')
	const pendingUrlRef = React.useRef<string | null>(null)

	const editUrl = url.editUnlocking
	const flushPendingUrl = React.useCallback(() => {
		const pending = pendingUrlRef.current
		if (pending === null) return
		pendingUrlRef.current = null
		editUrl(() => updateObject(yDoc, doc, objectId, { url: pending }))
	}, [editUrl, yDoc, doc, objectId])

	// Flush on unmount, and into the old object when another one is selected
	React.useEffect(() => flushPendingUrl, [flushPendingUrl])

	// Sync local state when external value changes (only if no pending edit)
	React.useEffect(() => {
		if (pendingUrlRef.current === null) {
			setLocalUrl(qrObject.url || '')
		}
	}, [qrObject.url])

	// Only show for qrcode objects
	if (object.type !== 'qrcode') return null

	return (
		<PropertySection title={t('QR Code')} persistKey="qr">
			<GroupLabel label="URL" group={url} />
			<Input
				value={localUrl}
				onChange={(evt: React.ChangeEvent<HTMLInputElement>) => {
					setLocalUrl(evt.target.value)
					pendingUrlRef.current = evt.target.value
				}}
				onBlur={flushPendingUrl}
				placeholder="https://cloudillo.org"
				aria-label="URL"
				className="c-input--full mb-2"
			/>

			<GroupLabel label={t('Level')} group={errorCorrection} />
			<NativeSelect
				value={qrObject.errorCorrection || 'medium'}
				onChange={(evt) => {
					const value = evt.target.value as QrErrorCorrection
					errorCorrection.editUnlocking(() =>
						updateObject(yDoc, doc, objectId, { errorCorrection: value })
					)
				}}
				aria-label={t('Level')}
				className="c-input--full mb-2"
			>
				{ERROR_CORRECTION_OPTIONS.map((opt) => (
					<option key={opt.value} value={opt.value}>
						{t(opt.label)}
					</option>
				))}
			</NativeSelect>

			<GroupLabel label={t('Colors')} group={colors} />
			<PropertyField label="FG" labelWidth={30}>
				<ColorInput
					value={qrObject.foreground || '#000000'}
					onChange={(foreground) =>
						colors.editUnlocking(() =>
							updateObject(yDoc, doc, objectId, { foreground })
						)
					}
				/>
			</PropertyField>
			<PropertyField label="BG" labelWidth={30}>
				<ColorInput
					value={qrObject.background || '#ffffff'}
					onChange={(background) =>
						colors.editUnlocking(() =>
							updateObject(yDoc, doc, objectId, { background })
						)
					}
				/>
			</PropertyField>
		</PropertySection>
	)
}

function GroupLabel({ label, group }: { label: string; group: UseLockablePropertyResult }) {
	return (
		<div className="c-property-row">
			<span className="c-property-group-label flex-fill">{label}</span>
			<InheritMarker
				kind="appearance"
				isInstance={group.isInstance}
				isLocked={group.isLocked}
				onReset={group.handleReset}
			/>
		</div>
	)
}

// vim: ts=4
