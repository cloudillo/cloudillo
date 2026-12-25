// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { Gradient } from '@cloudillo/canvas-tools'
import { GradientPicker } from '@cloudillo/canvas-tools'
import {
	ColorInput,
	IcReset,
	PropertyField,
	PropertySection,
	Segmented,
	SegmentedItem
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type * as Y from 'yjs'

import type { ViewNode, YPrezilloDocument } from '../../crdt'
import {
	getViewTemplate,
	resetViewBackgroundToTemplate,
	resolveViewBackground,
	setViewBackgroundOverride,
	updateView
} from '../../crdt'
import { useEdit } from '../../hooks/useEdit'

type BackgroundType = 'solid' | 'gradient'

export interface BackgroundSectionProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	view: ViewNode
}

export function BackgroundSection({ doc, yDoc, view }: BackgroundSectionProps) {
	const { t } = useTranslation()
	const edit = useEdit()
	// Check if view has a template
	const templateId = getViewTemplate(doc, view.id)
	const hasTemplate = !!templateId

	// Resolve background with template inheritance
	const resolvedBackground = React.useMemo(
		() => resolveViewBackground(doc, view.id),
		[doc, view.id, view.backgroundColor, view.backgroundGradient, templateId]
	)

	// Check if background is overridden (only relevant when template is assigned)
	const isOverridden =
		hasTemplate &&
		(resolvedBackground.overrides.backgroundColor ||
			resolvedBackground.overrides.backgroundGradient)

	// Determine current background type from resolved values
	const backgroundType: BackgroundType = React.useMemo(() => {
		const gradient = resolvedBackground.backgroundGradient
		if (gradient && gradient.type !== 'solid' && gradient.stops && gradient.stops.length >= 2) {
			return 'gradient'
		}
		return 'solid'
	}, [resolvedBackground.backgroundGradient])

	const [activeType, setActiveType] = React.useState<BackgroundType>(backgroundType)

	// Sync activeType when resolved background changes
	React.useEffect(() => {
		setActiveType(backgroundType)
	}, [backgroundType])

	/** One of the two, the other one null */
	const setBackground = React.useCallback(
		(color: string | null, gradient: Gradient | null) => {
			edit(() => {
				if (hasTemplate) {
					setViewBackgroundOverride(yDoc, doc, view.id, 'backgroundColor', color)
					setViewBackgroundOverride(yDoc, doc, view.id, 'backgroundGradient', gradient)
				} else {
					updateView(yDoc, doc, view.id, {
						backgroundColor: color ?? undefined,
						backgroundGradient: gradient ?? undefined
					})
				}
			})
		},
		[edit, yDoc, doc, view.id, hasTemplate]
	)

	const handleGradientChange = (gradient: Gradient) => {
		// User switched to solid in the picker
		if (gradient.type === 'solid') setBackground(gradient.color ?? '#ffffff', null)
		else setBackground(null, gradient)
	}

	// Handle type switch
	const handleTypeSwitch = (type: BackgroundType) => {
		setActiveType(type)

		if (type === 'solid') {
			// Switch to solid - use first stop color if gradient exists
			setBackground(
				resolvedBackground.backgroundGradient?.stops?.[0]?.color ??
					resolvedBackground.backgroundColor ??
					'#ffffff',
				null
			)
		} else {
			// Switch to gradient - create default gradient from current color
			setBackground(null, {
				type: 'linear',
				angle: 180,
				stops: [
					{ color: resolvedBackground.backgroundColor ?? '#ffffff', position: 0 },
					{ color: '#e0e0e0', position: 1 }
				]
			})
		}
	}

	// Handle reset to template
	const handleResetToTemplate = React.useCallback(() => {
		edit(() => resetViewBackgroundToTemplate(yDoc, doc, view.id, 'all'))
	}, [edit, yDoc, doc, view.id])

	// Get current gradient value for picker (from resolved background)
	const gradientValue: Gradient = React.useMemo(() => {
		if (activeType === 'solid') {
			return { type: 'solid', color: resolvedBackground.backgroundColor ?? '#ffffff' }
		}

		if (
			resolvedBackground.backgroundGradient &&
			resolvedBackground.backgroundGradient.type !== 'solid'
		) {
			return resolvedBackground.backgroundGradient
		}

		// Default gradient
		return {
			type: 'linear',
			angle: 180,
			stops: [
				{ color: resolvedBackground.backgroundColor ?? '#ffffff', position: 0 },
				{ color: '#e0e0e0', position: 1 }
			]
		}
	}, [activeType, resolvedBackground.backgroundColor, resolvedBackground.backgroundGradient])

	return (
		<PropertySection title={t('Background')} defaultExpanded>
			{/* Template inheritance indicator */}
			{hasTemplate && !isOverridden && (
				<div className="c-background-inherited-badge">{t('From template')}</div>
			)}

			{/* Reset to template button when overridden */}
			{isOverridden && (
				<div className="c-hbox jc-end mb-2">
					<button
						type="button"
						className="c-button xs"
						onClick={handleResetToTemplate}
						title={t('Reset to template background')}
					>
						<IcReset />
						{t('Reset to Template')}
					</button>
				</div>
			)}

			{/* Type selector */}
			<Segmented
				size="sm"
				fill
				className="mb-2"
				aria-label={t('Background type')}
				value={activeType}
				onChange={(v) => handleTypeSwitch(v as BackgroundType)}
			>
				<SegmentedItem value="solid">{t('Solid')}</SegmentedItem>
				<SegmentedItem value="gradient">{t('Gradient')}</SegmentedItem>
			</Segmented>

			{/* Solid color picker */}
			{activeType === 'solid' && (
				<PropertyField label={t('Color')}>
					<ColorInput
						value={resolvedBackground.backgroundColor ?? '#ffffff'}
						onChange={(color) => setBackground(color, null)}
					/>
				</PropertyField>
			)}

			{/* Gradient picker */}
			{activeType === 'gradient' && (
				<GradientPicker
					value={gradientValue}
					onChange={handleGradientChange}
					aspectRatio={view.width / view.height}
					showPresets
					maxPresets={8}
				/>
			)}
		</PropertySection>
	)
}

// vim: ts=4
