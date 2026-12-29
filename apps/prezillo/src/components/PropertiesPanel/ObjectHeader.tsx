// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	Button,
	IcDocument,
	IcEllipse,
	IcHide,
	IcImage,
	IcLine,
	IcLocked,
	IcPoll,
	IcQrCode,
	IcRectangle,
	IcShow,
	IcText,
	IcUnlocked,
	InlineEditForm
} from '@cloudillo/react'
import type { TFunction } from 'i18next'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useY } from 'react-yjs'
import type * as Y from 'yjs'

import type { ObjectId, PrezilloObject, PropertyGroup, YPrezilloDocument } from '../../crdt'
import {
	getTemplate,
	getTemplateIdForPrototype,
	isLocked,
	isPropertyGroupLocked,
	lockedContainerOf,
	PROPERTY_GROUPS,
	resetChangesSlide,
	resetPropertyGroup,
	toggleObjectLock,
	toggleObjectVisibility,
	updateObject
} from '../../crdt'
import { useEdit } from '../../hooks/useEdit'
import { IcShape, IcSymbol, IcTable } from '../../icons.js'
import { objectLabel } from '../ObjectShape'
import { type SelectionProps, useSelectionLock } from './common-value'

const TYPE_ICONS: Partial<Record<PrezilloObject['type'], React.ComponentType<{ size?: number }>>> =
	{
		rect: IcRectangle,
		ellipse: IcEllipse,
		line: IcLine,
		connector: IcLine,
		text: IcText,
		statevar: IcText,
		image: IcImage,
		document: IcDocument,
		qrcode: IcQrCode,
		pollframe: IcPoll,
		tablegrid: IcTable,
		symbol: IcSymbol
	}

/** The groups an instance overrides; only meaningful for instances */
function overriddenGroups(doc: YPrezilloDocument, objectId: ObjectId): PropertyGroup[] {
	return PROPERTY_GROUPS.filter((group) => !isPropertyGroupLocked(doc, objectId, group))
}

/** "2 rectangles", for each object type */
function typeCountLabel(t: TFunction, type: PrezilloObject['type'], count: number): string {
	const plural = (defaultValue_one: string) => ({ count, defaultValue_one })
	switch (type) {
		case 'rect':
			return t('{{count}} rectangles', plural('{{count}} rectangle'))
		case 'ellipse':
			return t('{{count}} ellipses', plural('{{count}} ellipse'))
		case 'line':
			return t('{{count}} lines', plural('{{count}} line'))
		case 'path':
			return t('{{count}} paths', plural('{{count}} path'))
		case 'polygon':
			return t('{{count}} polygons', plural('{{count}} polygon'))
		case 'text':
			return t('{{count}} texts', plural('{{count}} text'))
		case 'image':
			return t('{{count}} images', plural('{{count}} image'))
		case 'embed':
			return t('{{count}} embeds', plural('{{count}} embed'))
		case 'document':
			return t('{{count}} documents', plural('{{count}} document'))
		case 'connector':
			return t('{{count}} connectors', plural('{{count}} connector'))
		case 'qrcode':
			return t('{{count}} QR codes', plural('{{count}} QR code'))
		case 'pollframe':
			return t('{{count}} poll frames', plural('{{count}} poll frame'))
		case 'tablegrid':
			return t('{{count}} tables', plural('{{count}} table'))
		case 'symbol':
			return t('{{count}} symbols', plural('{{count}} symbol'))
		case 'statevar':
			return t('{{count}} live values', plural('{{count}} live value'))
		case 'unknown':
			return t('{{count}} unsupported objects', plural('{{count}} unsupported object'))
	}
}

export interface ObjectHeaderProps extends Omit<SelectionProps, 'onNotice'> {
	/** A step is selected: resets that would change the whole slide are blocked */
	stepActive?: boolean
}

/** What is selected, with its visibility and lock. Keep it outside `LockedFields` */
export function ObjectHeader({ doc, yDoc, objects, stepActive }: ObjectHeaderProps) {
	const [object] = objects
	return objects.length === 1 ? (
		<SingleHeader
			key={object.id}
			doc={doc}
			yDoc={yDoc}
			object={object}
			stepActive={stepActive}
		/>
	) : (
		<MultiHeader doc={doc} yDoc={yDoc} objects={objects} />
	)
}

/** Type counts of several objects; the toggles bring all of them to the same state */
function MultiHeader({ doc, yDoc, objects }: ObjectHeaderProps) {
	const { t } = useTranslation()
	const edit = useEdit()
	const { locked, layerLocked, toggleLock } = useSelectionLock({ doc, yDoc, objects })

	const counts = new Map<PrezilloObject['type'], number>()
	for (const { type } of objects) counts.set(type, (counts.get(type) ?? 0) + 1)
	const types = [...counts].map(([type, count]) => typeCountLabel(t, type, count)).join(', ')

	const visible = objects.every((object) => object.visible)

	function toggleVisible() {
		edit(() => {
			for (const { id } of objects) updateObject(yDoc, doc, id, { visible: !visible })
		})
	}

	return (
		<div className="c-object-header">
			<div className="c-object-header-row">
				<span className="flex-fill">
					<strong>{t('{{count}} objects', { count: objects.length })}</strong>
					{` · ${types}`}
				</span>
				<LockVisibilityButtons
					visible={visible}
					locked={locked}
					layerLocked={layerLocked}
					onToggleVisible={toggleVisible}
					onToggleLocked={toggleLock}
				/>
			</div>
		</div>
	)
}

interface LockVisibilityButtonsProps {
	visible: boolean
	locked: boolean
	/** The lock is the layer's, so it cannot be opened here */
	layerLocked: boolean
	onToggleVisible: () => void
	onToggleLocked: () => void
}

function LockVisibilityButtons({
	visible,
	locked,
	layerLocked,
	onToggleVisible,
	onToggleLocked
}: LockVisibilityButtonsProps) {
	const { t } = useTranslation()
	return (
		<>
			<Button
				variant="ghost"
				size="xs"
				icon={visible ? <IcShow /> : <IcHide />}
				aria-label={visible ? t('Hide') : t('Show')}
				onClick={onToggleVisible}
			/>
			<Button
				variant="ghost"
				size="xs"
				icon={locked ? <IcLocked /> : <IcUnlocked />}
				aria-label={locked ? t('Unlock') : t('Lock')}
				disabledReason={
					layerLocked
						? t('Its layer is locked. Unlock the layer in the Layers tab.')
						: undefined
				}
				onClick={onToggleLocked}
			/>
		</>
	)
}

interface SingleHeaderProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	object: PrezilloObject
	stepActive?: boolean
}

/** Name, visibility, lock and template summary of one object */
function SingleHeader({ doc, yDoc, object, stepActive }: SingleHeaderProps) {
	const { t } = useTranslation()
	const edit = useEdit()
	// The template's name
	useY(doc.tpl)
	const [renaming, setRenaming] = React.useState(false)

	const { id } = object
	const stored = doc.o.get(id)
	const locked = isLocked(doc, id)
	const layerLocked = lockedContainerOf(doc, stored?.p) !== undefined
	const label = objectLabel(t, doc, object)
	const TypeIcon = TYPE_ICONS[object.type] ?? IcShape

	// Resetting an instance whose prototype is gone would lose its only values
	const protoId = stored?.proto as ObjectId | undefined
	const isLinked = protoId !== undefined && doc.o.has(protoId)
	const templateId = isLinked ? getTemplateIdForPrototype(doc, protoId) : undefined
	const templateName = templateId && getTemplate(doc, templateId)?.name
	const overrides = isLinked ? overriddenGroups(doc, id) : []
	const resettable = overrides.filter(
		(group) => !(stepActive && resetChangesSlide(doc, id, group))
	)

	function rename(name: string) {
		edit(() => updateObject(yDoc, doc, id, { name }))
		setRenaming(false)
	}

	function resetAll() {
		edit(() => {
			for (const group of resettable) resetPropertyGroup(yDoc, doc, id, group)
		})
	}

	return (
		<div className="c-object-header">
			<div className="c-object-header-row">
				<TypeIcon size={14} />
				{renaming && !locked ? (
					<InlineEditForm
						value={object.name ?? ''}
						placeholder={label}
						inputLabel={t('Name')}
						onSave={rename}
						onCancel={() => setRenaming(false)}
						size="small"
					/>
				) : (
					<button
						type="button"
						className="c-object-header-name"
						disabled={locked}
						onClick={() => setRenaming(true)}
						title={locked ? label : t('Rename')}
					>
						{object.name || label}
					</button>
				)}
				<LockVisibilityButtons
					visible={object.visible}
					locked={locked}
					layerLocked={layerLocked}
					onToggleVisible={() => edit(() => toggleObjectVisibility(yDoc, doc, id))}
					onToggleLocked={() => edit(() => toggleObjectLock(yDoc, doc, id))}
				/>
			</div>
			{isLinked && (
				<div className="c-object-header-template">
					<span>
						{templateName
							? t('From template {{name}}', { name: templateName })
							: t('From template')}
					</span>
					{overrides.length > 0 && (
						<>
							<span>
								{t('{{count}} overrides', {
									count: overrides.length,
									defaultValue_one: '{{count}} override'
								})}
							</span>
							<Button
								variant="link"
								size="xs"
								// `false` would win over the reason
								disabled={locked || undefined}
								disabledReason={
									resettable.length === 0 ? t('Edit on Slide') : undefined
								}
								onClick={resetAll}
							>
								{t('Reset all')}
							</Button>
						</>
					)}
				</div>
			)}
		</div>
	)
}

// vim: ts=4
