// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Overlay for an embedded view: source chip, view-drift actions, interact / done, sizing
 * and an overflow menu. Every menu item and button appears only when its callback is provided.
 * Render it as the `children` of `ViewEmbedFrame`.
 */

import type { EmbedReadOnlyReason, EmbedViewKind } from '@cloudillo/core'
import * as React from 'react'

import { useLibTranslation } from '../../i18n.js'
import {
	IcAlignCenter,
	IcAlignLeft,
	IcAlignRight,
	IcChangeView,
	IcConfirm,
	IcCopyLink,
	IcEdit,
	IcEmbedSize,
	IcInteract,
	IcMore,
	IcOpenExternal,
	IcRemove,
	IcResetView,
	IcRetry,
	IcUnlink,
	IcUseCurrentView
} from '../../icons.js'
import { AppIcon } from '../AppIcon/index.js'
import { Button } from '../Button/index.js'
import { Menu, MenuDivider, MenuItem } from '../Menu/index.js'
import { Popover } from '../Popover/index.js'
import { Tag } from '../Tag/index.js'
import { Tooltip } from '../Tooltip/index.js'
import { mergeClasses } from '../utils.js'
import { EmbedSizingControls } from './EmbedSizingControls.js'
import type { EmbedViewSettings } from './sizing.js'

export interface EmbedActions {
	onOpenSource?: () => void
	onCopyLink?: () => void
	onRemove?: () => void
	onSizing?: (settings: EmbedViewSettings) => void
	/** Persist the view the source drifted to */
	onUseCurrentView?: (nav: string) => void
	onResetView?: () => void
	onUnlink?: () => void
	onChangeView?: () => void
	/** Shows the "Allow editing" toggle; `editable` is its current state */
	onEditableChange?: (editable: boolean) => unknown
	editable?: boolean
	/** Host-controlled interact mode (canvas hosts): asked to enter / leave it */
	onActivate?: () => void
	onDeactivate?: () => void
}

export interface EmbedChromeProps {
	title: string
	appId?: string
	owner?: string
	/** Always show the bar; inside `ViewEmbedFrame` visibility follows the frame's selection */
	selected?: boolean
	/** The source reported a view other than the stored one */
	drifted?: boolean
	/** `nav` of the drifted view, for `onUseCurrentView` */
	currentNav?: string
	/** The shell opened it read-only although write access was asked for */
	readOnlyReason?: EmbedReadOnlyReason
	/** Requests the embed again; offered while the document's host has not answered */
	onRetry?: () => void
	actions: EmbedActions
	/** Needed with `actions.onSizing` to show the sizing controls */
	kind?: EmbedViewKind
	settings?: EmbedViewSettings
	/** Interact mode is on: shows "Done" instead of "Interact" */
	active?: boolean
	onInteract?: () => void
	onDone?: () => void
	/** Extra host controls, rendered at the end of the bar */
	children?: React.ReactNode
}

const ALIGNS = [
	['left', 'Align left', IcAlignLeft],
	['center', 'Align center', IcAlignCenter],
	['right', 'Align right', IcAlignRight]
] as const

export function EmbedChrome({
	title,
	appId,
	owner,
	selected,
	drifted,
	currentNav,
	readOnlyReason,
	onRetry,
	actions,
	kind,
	settings,
	active,
	onInteract,
	onDone,
	children
}: EmbedChromeProps) {
	const { t } = useLibTranslation()
	// The grant round-trip (a confirm dialog) is in flight: a second click must not race it
	const [pending, setPending] = React.useState(false)
	const {
		onOpenSource,
		onCopyLink,
		onRemove,
		onSizing,
		onUseCurrentView,
		onResetView,
		onUnlink,
		onChangeView,
		onEditableChange,
		editable = false
	} = actions
	const hasOther = !!(onOpenSource || onCopyLink || onChangeView || onUnlink || onEditableChange)
	const hasMenu = hasOther || !!onRemove

	return (
		<div
			className={mergeClasses('cl-embed-chrome', selected && 'pinned')}
			// Clicks on the bar must not count as "double-click to interact"
			onDoubleClick={(evt) => evt.stopPropagation()}
		>
			<span className="cl-embed-chrome-chip">
				{appId && <AppIcon app={appId} size="sm" />}
				<span className="cl-embed-chrome-title">{title}</span>
				{owner && <span className="cl-embed-chrome-owner">{owner}</span>}
			</span>
			{readOnlyReason && (
				<Tooltip
					content={
						readOnlyReason === 'host-unknown'
							? t(
									"The server of this document did not answer, so it can't be edited yet."
								)
							: t(
									"This document's server uses another app version. Choose how to open it in Settings > App versions."
								)
					}
				>
					{/* Focusable, so the explanation is reachable by keyboard */}
					<Tag size="sm" color="warning" tabIndex={0}>
						{t('Read-only')}
					</Tag>
				</Tooltip>
			)}
			{readOnlyReason === 'host-unknown' && onRetry && (
				<Button size="sm" variant="ghost" icon={<IcRetry />} onClick={onRetry}>
					{t('Retry')}
				</Button>
			)}
			{drifted && (
				<>
					{onResetView && (
						<Button
							size="sm"
							variant="ghost"
							icon={<IcResetView />}
							onClick={onResetView}
						>
							{t('Reset view')}
						</Button>
					)}
					{onUseCurrentView && currentNav && (
						<Button
							size="sm"
							variant="ghost"
							icon={<IcUseCurrentView />}
							onClick={() => onUseCurrentView(currentNav)}
						>
							{t('Use current view')}
						</Button>
					)}
				</>
			)}
			<span className="cl-embed-chrome-spacer" />
			{active
				? onDone && (
						<Button size="sm" icon={<IcConfirm />} onClick={onDone}>
							{t('Done')}
						</Button>
					)
				: onInteract && (
						<Button
							size="sm"
							variant="ghost"
							icon={<IcInteract />}
							onClick={onInteract}
						>
							{t('Interact')}
						</Button>
					)}
			{onSizing && settings && settings.sizing !== 'box' && (
				<span className="cl-embed-chrome-align">
					{ALIGNS.map(([align, label, Icon]) => (
						<Button
							key={align}
							size="sm"
							variant="ghost"
							icon={<Icon />}
							aria-label={t(label)}
							pressed={(settings.align ?? 'left') === align}
							onClick={() => onSizing({ ...settings, align })}
						/>
					))}
				</span>
			)}
			{onSizing && settings && kind && (
				<Popover
					trigger={
						<Button
							size="sm"
							variant="ghost"
							icon={<IcEmbedSize />}
							aria-label={t('Embed size')}
						/>
					}
					placement="bottom-end"
				>
					<EmbedSizingControls kind={kind} settings={settings} onChange={onSizing} />
				</Popover>
			)}
			{hasMenu && (
				<Menu
					placement="bottom-end"
					trigger={
						<Button
							size="sm"
							variant="ghost"
							icon={<IcMore />}
							aria-label={t('Embed options')}
						/>
					}
				>
					{onOpenSource && (
						<MenuItem
							icon={<IcOpenExternal />}
							label={t('Open source')}
							onClick={onOpenSource}
						/>
					)}
					{onCopyLink && (
						<MenuItem
							icon={<IcCopyLink />}
							label={t('Copy embed link')}
							onClick={onCopyLink}
						/>
					)}
					{onChangeView && (
						<MenuItem
							icon={<IcChangeView />}
							label={t('Change view')}
							onClick={onChangeView}
						/>
					)}
					{onUnlink && (
						<MenuItem icon={<IcUnlink />} label={t('Unlink')} onClick={onUnlink} />
					)}
					{onEditableChange && (
						<MenuItem
							icon={<IcEdit />}
							label={t('Allow editing')}
							checked={editable}
							disabled={pending}
							onClick={() => {
								if (pending) return
								setPending(true)
								Promise.resolve(onEditableChange(!editable)).finally(() =>
									setPending(false)
								)
							}}
						/>
					)}
					{onRemove && (
						<>
							{hasOther && <MenuDivider />}
							<MenuItem
								icon={<IcRemove />}
								label={t('Remove')}
								color="error"
								onClick={onRemove}
							/>
						</>
					)}
				</Menu>
			)}
			{children}
		</div>
	)
}

// vim: ts=4
