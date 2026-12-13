// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	AvatarGroup,
	Button,
	HBox,
	ListItem,
	ProfilePopover,
	ProfilePicture,
	Text,
	TimeFormat
} from '@cloudillo/react'
import type { ActionView, Notification } from '@cloudillo/types'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { getKind, type KindOps } from './kinds.js'

export interface NotificationItemProps {
	n: Notification
	/** The referenced action (decision kinds), from the store's `actionStates`; null: fetch failed. */
	action?: ActionView | null
	ops: KindOps
	markRead: (n: Notification) => unknown
	/** Row click for kinds without an `href` (e.g. the popover opens the page). */
	fallbackHref?: string
	/** `full` (the page) shows the whole body; `compact` (default, the popover) truncates it. */
	variant?: 'compact' | 'full'
}

/** One notification row, rendered through the kind registry. */
export function NotificationItem({
	n,
	action,
	ops,
	markRead,
	fallbackHref,
	variant = 'compact'
}: NotificationItemProps) {
	const { t } = useTranslation()
	const [busy, setBusy] = React.useState(false)
	const kind = getKind(n.kind)
	const Icon = kind.icon
	const { title, body } = kind.render(n, t, action ?? undefined)
	const revoked = n.data.revoked === true
	// Archived rows (the page's Archived tab) have nothing left to decide or dismiss
	const buttons = revoked || n.archivedAt ? [] : (kind.actions?.(n, action, ops) ?? [])
	const href = kind.href?.(n, { base: ops.base }) ?? fallbackHref

	const actors = Array.isArray(n.data.actors)
		? n.data.actors.filter((a): a is string => typeof a === 'string')
		: n.actor
			? [n.actor]
			: []
	const count = typeof n.data.count === 'number' ? n.data.count : actors.length
	const name = actors[0]

	async function run(fn: () => unknown) {
		setBusy(true)
		try {
			await fn()
		} catch (err) {
			console.error('[notifications] action failed', err)
		} finally {
			setBusy(false)
		}
	}

	return (
		<ListItem
			className={
				action?.status === 'confirmation' ? 'c-notification-item-actionable' : undefined
			}
			onClick={
				href
					? () => {
							if (!n.readAt) markRead(n)
							ops.navigate(href)
						}
					: undefined
			}
			leading={
				actors.length > 1 ? (
					<AvatarGroup max={3} size="sm">
						{actors.map((idTag) => (
							<ProfilePicture
								key={idTag}
								profile={{ idTag }}
								srcTag={idTag}
								size="sm"
							/>
						))}
					</AvatarGroup>
				) : name ? (
					// ProfilePicture forwards no ref, so the HBox is the trigger
					<ProfilePopover idTag={name}>
						<HBox>
							<ProfilePicture profile={{ idTag: name }} srcTag={name} size="sm" />
						</HBox>
					</ProfilePopover>
				) : (
					<Icon />
				)
			}
			title={
				<Text size="sm" weight={n.readAt ? undefined : 'semibold'}>
					{name && (
						<>
							<Text weight="semibold">
								{count > 1
									? t('{{name}} and {{count}} others', {
											name,
											count: count - 1
										})
									: name}
							</Text>{' '}
						</>
					)}
					<Text emphasis={n.readAt ? 'muted' : undefined}>{title}</Text>
				</Text>
			}
			subtitle={
				revoked ? (
					<Text emphasis="muted">{t('Withdrawn')}</Text>
				) : (
					body && <Text truncate={variant === 'compact'}>{body}</Text>
				)
			}
			meta={<TimeFormat time={n.updatedAt} />}
			actions={
				!!buttons.length && (
					<HBox gap={1}>
						{buttons.map((b) => (
							<Button
								key={b.label}
								size="sm"
								variant={b.primary ? undefined : 'ghost'}
								color={b.primary ? 'primary' : b.danger ? 'error' : undefined}
								disabled={busy}
								onClick={(e: React.MouseEvent) => {
									e.stopPropagation()
									run(b.run)
								}}
							>
								{b.label}
							</Button>
						))}
					</HBox>
				)
			}
		/>
	)
}

// vim: ts=4
