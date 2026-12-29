// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Properties panel for view/slide editing (shown when no objects are selected)
 */

import { Field, NumberInput, PropertySection } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useY } from 'react-yjs'
import type * as Y from 'yjs'

import { MAX_ZOOM, MIN_ZOOM } from '../../animation/camera'
import type { StoredCamera, ViewId, YPrezilloDocument } from '../../crdt'
import { cameraKey, getEntries, getView, updateEntry } from '../../crdt'
import { useEdit } from '../../hooks/useEdit'
import { NotesEditor } from '../NotesEditor'
import { TemplateSelector } from '../TemplateSelector'
import { EntryGroup, TimingFields } from './AnimationSection'
import { BackgroundSection } from './BackgroundSection'
import { parseNumber } from './common-value'

export interface ViewPropertiesPanelProps {
	/** The real document, not that of a step: this is about the whole slide */
	doc: YPrezilloDocument
	yDoc: Y.Doc
	activeViewId: ViewId
	/** Document synced (speaker notes are created lazily only then) */
	synced: boolean
	/** null = *Slide* */
	activeStepId: string | null
	/** Plays the step once on the canvas */
	onPlayStep: (id: string) => void
}

export function ViewPropertiesPanel({
	doc,
	yDoc,
	activeViewId,
	synced,
	activeStepId,
	onPlayStep
}: ViewPropertiesPanelProps) {
	// Subscribe to view changes
	useY(doc.v)
	const { t } = useTranslation()

	const view = getView(doc, activeViewId)

	if (!view) {
		return <div className="c-empty-message">{t('View not found')}</div>
	}

	return (
		<div className="c-vbox g-2">
			{activeStepId && (
				<CameraSection
					doc={doc}
					yDoc={yDoc}
					stepId={activeStepId}
					onPlayStep={onPlayStep}
				/>
			)}
			<TemplateSelector doc={doc} yDoc={yDoc} viewId={activeViewId} />
			<BackgroundSection doc={doc} yDoc={yDoc} view={view} />
			<PropertySection title={t('Speaker notes')}>
				<NotesEditor
					yDoc={yDoc}
					doc={doc}
					viewId={activeViewId}
					synced={synced}
					ariaLabel={t('Speaker notes')}
				/>
			</PropertySection>
		</div>
	)
}

interface CameraSectionProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	stepId: string
	onPlayStep: (id: string) => void
}

/** Options of the camera of a step; nothing if the step has none */
export function CameraSection({ doc, yDoc, stepId, onPlayStep }: CameraSectionProps) {
	useY(doc.se)
	const { t } = useTranslation()
	const edit = useEdit()

	const { camera } = getEntries(doc, stepId)
	if (!camera) return null
	const { z, r = 0 } = camera

	const write = (patch: Partial<StoredCamera>, field: string) =>
		edit(() => updateEntry(yDoc, doc, cameraKey(stepId), patch), `camera:${stepId}:${field}`)

	return (
		<PropertySection title={t('Camera')}>
			<EntryGroup name={t('Camera')} hideName>
				<Field label={t('Zoom')} orientation="horizontal" size="sm">
					<NumberInput
						suffix="%"
						value={Math.round(z * 100)}
						parse={parseNumber}
						min={MIN_ZOOM * 100}
						max={MAX_ZOOM * 100}
						step={5}
						onChange={(value) => write({ z: value / 100 }, 'z')}
					/>
				</Field>
				<Field label={t('Rotation')} orientation="horizontal" size="sm">
					<NumberInput
						suffix="°"
						value={r}
						parse={parseNumber}
						min={-360}
						max={360}
						onChange={(value) => write({ r: value || undefined }, 'r')}
					/>
				</Field>
				<TimingFields
					timings={[camera]}
					onChange={(patch, field) => {
						write(patch, field)
						// Zoom and rotation do not play: the frame on the canvas shows them
						onPlayStep(stepId)
					}}
				/>
			</EntryGroup>
		</PropertySection>
	)
}

// vim: ts=4
