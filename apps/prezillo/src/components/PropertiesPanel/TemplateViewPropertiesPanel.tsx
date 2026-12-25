// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Inline template properties shown in the Properties section of the sidebar
 * (not the full sidebar takeover). Mirrors ViewPropertiesPanel pattern.
 */

import type { Gradient } from '@cloudillo/canvas-tools'
import { GradientPicker } from '@cloudillo/canvas-tools'
import {
	ColorInput,
	IcDelete,
	Input,
	NumberInput,
	PropertyField,
	PropertySection,
	Segmented,
	SegmentedItem
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useY } from 'react-yjs'
import type * as Y from 'yjs'

import type { SnapGuide, TemplateId, YPrezilloDocument } from '../../crdt'
import {
	addSnapGuide,
	getTemplate,
	removeSnapGuide,
	updateSnapGuide,
	updateTemplate
} from '../../crdt'
import { useEdit } from '../../hooks/useEdit'
import { IcHorizontalGuide, IcVerticalGuide } from '../../icons.js'
import { mergeClasses } from '../../utils'

export interface TemplateViewPropertiesPanelProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	templateId: TemplateId
}

type BackgroundType = 'solid' | 'gradient'

export function TemplateViewPropertiesPanel({
	doc,
	yDoc,
	templateId
}: TemplateViewPropertiesPanelProps) {
	const { t } = useTranslation()
	const edit = useEdit()
	useY(doc.tpl)

	const template = getTemplate(doc, templateId)

	const backgroundType: BackgroundType = React.useMemo(() => {
		const gradient = template?.backgroundGradient
		if (gradient && gradient.type !== 'solid' && gradient.stops && gradient.stops.length >= 2) {
			return 'gradient'
		}
		return 'solid'
	}, [template?.backgroundGradient])

	const [activeType, setActiveType] = React.useState<BackgroundType>(backgroundType)

	React.useEffect(() => {
		setActiveType(backgroundType)
	}, [backgroundType])

	const gradientValue: Gradient = React.useMemo(() => {
		if (activeType === 'solid') {
			return { type: 'solid', color: template?.backgroundColor ?? '#ffffff' }
		}

		if (template?.backgroundGradient && template.backgroundGradient.type !== 'solid') {
			return template.backgroundGradient
		}

		return {
			type: 'linear',
			angle: 180,
			stops: [
				{ color: template?.backgroundColor ?? '#ffffff', position: 0 },
				{ color: '#e0e0e0', position: 1 }
			]
		}
	}, [activeType, template?.backgroundColor, template?.backgroundGradient])

	if (!template) {
		return <div className="c-empty-message">{t('Template not found')}</div>
	}

	const handleNameChange = (name: string) => {
		edit(() => updateTemplate(yDoc, doc, templateId, { name }), `${templateId}:name`)
	}

	const handleWidthChange = (width: number) => {
		edit(() => updateTemplate(yDoc, doc, templateId, { width }), `${templateId}:width`)
	}

	const handleHeightChange = (height: number) => {
		edit(() => updateTemplate(yDoc, doc, templateId, { height }), `${templateId}:height`)
	}

	/** One of the two, the other one null */
	const setBackground = (color: string | null, gradient: Gradient | null) => {
		edit(() =>
			updateTemplate(yDoc, doc, templateId, {
				backgroundColor: color,
				backgroundGradient: gradient
			})
		)
	}

	const handleSolidColorChange = (color: string) => {
		setBackground(color, null)
	}

	const handleGradientChange = (gradient: Gradient) => {
		if (gradient.type === 'solid') setBackground(gradient.color ?? '#ffffff', null)
		else setBackground(null, gradient)
	}

	const handleTypeSwitch = (type: BackgroundType) => {
		setActiveType(type)

		if (type === 'solid') {
			const color =
				template.backgroundGradient?.stops?.[0]?.color ??
				template.backgroundColor ??
				'#ffffff'
			setBackground(color, null)
		} else {
			const currentColor = template.backgroundColor ?? '#ffffff'
			const gradient: Gradient = {
				type: 'linear',
				angle: 180,
				stops: [
					{ color: currentColor, position: 0 },
					{ color: '#e0e0e0', position: 1 }
				]
			}
			setBackground(null, gradient)
		}
	}

	const handleAddGuide = (direction: 'horizontal' | 'vertical') => {
		edit(() =>
			addSnapGuide(yDoc, doc, templateId, {
				direction,
				position: 0.5,
				absolute: false
			})
		)
	}

	const handleUpdateGuide = (index: number, updates: Partial<SnapGuide>) => {
		const currentGuide = template.snapGuides[index]
		if (!currentGuide) return
		// Typing a position, not one of the toggles
		const typing = Object.keys(updates).join() === 'position'
		const mergeKey = typing ? `${templateId}:guide:${index}` : undefined
		edit(
			() => updateSnapGuide(yDoc, doc, templateId, index, { ...currentGuide, ...updates }),
			mergeKey
		)
	}

	const handleRemoveGuide = (index: number) => {
		edit(() => removeSnapGuide(yDoc, doc, templateId, index))
	}

	return (
		<div className="c-vbox g-2">
			{/* General Section */}
			<PropertySection title={t('General')} defaultExpanded>
				<PropertyField label={t('Name')}>
					<Input
						value={template.name}
						onChange={(e) => handleNameChange(e.target.value)}
					/>
				</PropertyField>
				<div className="c-hbox g-2">
					<PropertyField label={t('Width')}>
						<NumberInput
							value={template.width}
							onChange={handleWidthChange}
							min={100}
							max={7680}
						/>
					</PropertyField>
					<PropertyField label={t('Height')}>
						<NumberInput
							value={template.height}
							onChange={handleHeightChange}
							min={100}
							max={4320}
						/>
					</PropertyField>
				</div>
			</PropertySection>

			{/* Background Section */}
			<PropertySection title={t('Background')} defaultExpanded>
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

				{activeType === 'solid' && (
					<PropertyField label={t('Color')}>
						<ColorInput
							value={template.backgroundColor ?? '#ffffff'}
							onChange={handleSolidColorChange}
						/>
					</PropertyField>
				)}

				{activeType === 'gradient' && (
					<GradientPicker
						value={gradientValue}
						onChange={handleGradientChange}
						aspectRatio={template.width / template.height}
						showPresets
						maxPresets={8}
					/>
				)}
			</PropertySection>

			{/* Snap Guides Section */}
			<PropertySection
				title={t('Snap Guides')}
				defaultExpanded={template.snapGuides.length > 0}
			>
				<div className="c-template-properties__guides">
					{template.snapGuides.length === 0 ? (
						<p className="c-template-properties__guides-empty">
							No snap guides defined. Add guides to help with object alignment.
						</p>
					) : (
						<div className="c-template-properties__guides-list">
							{template.snapGuides.map((guide, index) => (
								<SnapGuideEditor
									key={index}
									guide={guide}
									templateWidth={template.width}
									templateHeight={template.height}
									onChange={(updates) => handleUpdateGuide(index, updates)}
									onDelete={() => handleRemoveGuide(index)}
								/>
							))}
						</div>
					)}
					<div className="c-hbox g-1 mt-2">
						<button
							type="button"
							className="c-button xs flex-1"
							onClick={() => handleAddGuide('horizontal')}
							title={t('Add horizontal guide')}
						>
							<IcHorizontalGuide />H
						</button>
						<button
							type="button"
							className="c-button xs flex-1"
							onClick={() => handleAddGuide('vertical')}
							title={t('Add vertical guide')}
						>
							<IcVerticalGuide />V
						</button>
					</div>
				</div>
			</PropertySection>
		</div>
	)
}

/**
 * Editor for a single snap guide
 */
interface SnapGuideEditorProps {
	guide: SnapGuide
	templateWidth: number
	templateHeight: number
	onChange: (updates: Partial<SnapGuide>) => void
	onDelete: () => void
}

function SnapGuideEditor({
	guide,
	templateWidth,
	templateHeight,
	onChange,
	onDelete
}: SnapGuideEditorProps) {
	const { t } = useTranslation()
	const displayValue = guide.absolute ? guide.position : Math.round(guide.position * 100)

	const handleValueChange = (value: number) => {
		if (guide.absolute) {
			onChange({ position: value })
		} else {
			onChange({ position: value / 100 })
		}
	}

	const handleModeToggle = () => {
		const maxValue = guide.direction === 'horizontal' ? templateHeight : templateWidth
		if (guide.absolute) {
			onChange({ absolute: false, position: guide.position / maxValue })
		} else {
			onChange({ absolute: true, position: Math.round(guide.position * maxValue) })
		}
	}

	const handleDirectionToggle = () => {
		const newDirection = guide.direction === 'horizontal' ? 'vertical' : 'horizontal'
		onChange({ direction: newDirection })
	}

	return (
		<div className="c-snap-guide-editor">
			<button
				type="button"
				className={mergeClasses('c-snap-guide-editor__direction', guide.direction)}
				onClick={handleDirectionToggle}
				title={
					guide.direction === 'horizontal'
						? t('Horizontal (click to toggle)')
						: t('Vertical (click to toggle)')
				}
			>
				{guide.direction === 'horizontal' ? <IcHorizontalGuide /> : <IcVerticalGuide />}
			</button>
			<div className="c-snap-guide-editor__value">
				<NumberInput
					aria-label={t('Guide position')}
					value={displayValue}
					onChange={handleValueChange}
					min={0}
					max={
						guide.absolute
							? guide.direction === 'horizontal'
								? templateHeight
								: templateWidth
							: 100
					}
					step={guide.absolute ? 1 : 1}
				/>
				<button
					type="button"
					className={mergeClasses(
						'c-snap-guide-editor__mode',
						guide.absolute && 'absolute'
					)}
					onClick={handleModeToggle}
					title={guide.absolute ? t('Absolute (px)') : t('Percentage (%)')}
				>
					{guide.absolute ? 'px' : '%'}
				</button>
			</div>
			<button
				type="button"
				className="c-snap-guide-editor__delete"
				onClick={onDelete}
				title={t('Delete guide')}
			>
				<IcDelete />
			</button>
		</div>
	)
}

// vim: ts=4
