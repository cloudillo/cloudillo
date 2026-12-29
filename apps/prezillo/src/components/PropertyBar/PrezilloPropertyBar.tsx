// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { FloatingPropertyBar } from '@cloudillo/canvas-tools'
import { Button } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useY } from 'react-yjs'
import type * as Y from 'yjs'

import type { Bounds, ObjectId, PrezilloObject, YPrezilloDocument } from '../../crdt'
import { getObject, isLocked } from '../../crdt'
import type { SelectionProps } from '../PropertiesPanel/common-value'
import type { CanvasModeProps } from '../PropertiesPanel/PrezilloPropertiesPanel'
import { type BarSlot, type CanvasModeControls, computeBarSlots } from './bar-slots'
import {
	AlignSlot,
	ArrangeSlot,
	ArrowsSlot,
	type BarCommands,
	FillSlot,
	FontSlot,
	MoreSlot,
	StrokeSlot,
	TextColorSlot,
	type TextSlotProps
} from './popovers'

export interface PrezilloPropertyBarProps
	extends Pick<TextSlotProps, 'quillRef' | 'editingTextId'>,
		CanvasModeProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	selectedIds: Set<ObjectId>
	/** Screen-space bounds of the selection; null hides the bar */
	screenBounds: Bounds | null
	/** Rotation of the selection in degrees */
	rotation?: number
	/** Height at the top of the window the bar must not cover */
	topReserved?: number
	/** The app's part of the ⋯ menu */
	commands: BarCommands
	onCropImage?: (id: ObjectId) => void
	/** While set, the bar only ends the mode */
	mode?: CanvasModeControls | null
	/** Shows a message to the user, e.g. how many objects an edit skipped */
	onNotice?: (message: string) => void
}

/** Shortcuts next to the selection to what the properties panel has. Needs an `EditProvider`. */
export function PrezilloPropertyBar({
	doc,
	yDoc,
	selectedIds,
	screenBounds,
	rotation,
	topReserved,
	commands,
	onCropImage,
	mode,
	quillRef,
	editingTextId,
	onNotice,
	onEnterMode,
	canvasMode,
	stepActive
}: PrezilloPropertyBarProps) {
	const { t } = useTranslation()
	useY(doc.o)
	// A layer's lock covers its objects
	useY(doc.c)

	// No useMemo: recalculated on every render triggered by useY
	const objects = [...selectedIds].flatMap((id): PrezilloObject[] => {
		const object = getObject(doc, id)
		return object ? [object] : []
	})
	if (objects.length === 0) return null

	// The slots follow what can be edited, which leaves only `more` when everything is locked
	const editable = objects.filter(({ id }) => !isLocked(doc, id))
	const props: SelectionProps = { doc, yDoc, objects: editable, onNotice }

	function renderSlot(slot: BarSlot) {
		switch (slot) {
			case 'arrange':
				return <ArrangeSlot key={slot} {...props} />
			case 'font':
				return (
					<FontSlot
						key={slot}
						{...props}
						quillRef={quillRef}
						editingTextId={editingTextId}
					/>
				)
			case 'align':
				return <AlignSlot key={slot} {...props} />
			case 'textColor':
				return <TextColorSlot key={slot} {...props} />
			case 'fill':
				return (
					<FillSlot
						key={slot}
						{...props}
						onEnterMode={onEnterMode}
						canvasMode={canvasMode}
					/>
				)
			case 'stroke':
				return <StrokeSlot key={slot} {...props} />
			case 'arrows':
				return <ArrowsSlot key={slot} {...props} />
			case 'more':
				return (
					<MoreSlot
						key={slot}
						{...props}
						objects={objects}
						commands={commands}
						onEnterMode={onEnterMode}
						stepActive={stepActive}
						onCropImage={onCropImage}
					/>
				)
			case 'done':
				return renderModeButton(slot, t('Done'), mode?.onDone)
			case 'cancel':
				return renderModeButton(slot, t('Cancel'), mode?.onCancel)
			case 'reset':
				return renderModeButton(slot, t('Reset'), mode?.onReset)
		}
	}

	function renderModeButton(slot: BarSlot, label: string, onClick?: () => void) {
		if (!onClick) return null
		return (
			<Button key={slot} variant="ghost" size="sm" immediate onClick={onClick}>
				{label}
			</Button>
		)
	}

	return (
		// The marker keeps an open text edit while the bar is used, see `app.tsx`
		<div data-property-bar style={{ display: 'contents' }}>
			<FloatingPropertyBar
				screenBounds={screenBounds}
				rotation={rotation}
				topReserved={topReserved}
				aria-label={t('Properties')}
			>
				{computeBarSlots(
					editable.map(({ type }) => type),
					mode?.kind
				).map(renderSlot)}
			</FloatingPropertyBar>
		</div>
	)
}

// vim: ts=4
