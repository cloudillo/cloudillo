// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	Badge,
	BadgeAnchor,
	Button,
	HBox,
	Heading,
	List,
	Popover,
	Text,
	VBox
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { useCtx } from '../context/index.js'
import { IcNotifications } from '../icons.js'
import { contextPath } from '../routes.js'
import { AppHeaderItem } from '../ui/AppHeader.js'
import type { KindOps } from './kinds.js'
import { NotificationItem } from './NotificationItem.js'
import { useNotifications } from './state.js'
import { useKindOps } from './useKindOps.js'

const MAX_POPOVER_ITEMS = 6

export function NotificationPopover() {
	const { t } = useTranslation()
	const urlContext = useCtx().base
	const [open, setOpen] = React.useState(false)
	const { notifications, counts, actionStates, markRead, markSeen } = useNotifications()
	const kindOps = useKindOps()
	// Any navigation from a row or button closes the popover first
	const ops = React.useMemo<KindOps>(
		() => ({
			...kindOps,
			navigate: (path) => {
				setOpen(false)
				kindOps.navigate(path)
			}
		}),
		[kindOps]
	)

	const onOpenChange = React.useCallback(
		(next: boolean) => {
			setOpen(next)
			if (next && counts.unseen) markSeen()
		},
		[counts.unseen, markSeen]
	)

	const items = notifications.slice(0, MAX_POPOVER_ITEMS)
	const badgeCount = counts.unseen
	const allPath = contextPath(urlContext, 'notifications')

	return (
		<AppHeaderItem tour="notifications">
			<Popover
				width="md"
				placement="bottom-end"
				open={open}
				onOpenChange={onOpenChange}
				trigger={
					<Button
						variant="ghost"
						aria-label={
							badgeCount
								? t('Notifications ({{count}} new)', { count: badgeCount })
								: t('Notifications')
						}
						icon={
							<BadgeAnchor
								badge={!!badgeCount && <Badge color="primary">{badgeCount}</Badge>}
							>
								<IcNotifications />
							</BadgeAnchor>
						}
					/>
				}
			>
				<VBox>
					{/* Same inline inset as the list rows and the empty state below. */}
					<HBox justify="between" align="center" className="px-3 py-2">
						<Heading level={4}>{t('Notifications')}</Heading>
						<Button variant="link" href={allPath} onClick={() => setOpen(false)}>
							{t('See all')}
						</Button>
					</HBox>
					{!items.length ? (
						<VBox align="center" gap={1} padding={3} className="text-center">
							<Text emphasis="muted">{t('No new notifications')}</Text>
							<Text size="sm" emphasis="muted">
								{t('Follow people or join communities to see activity here.')}
							</Text>
						</VBox>
					) : (
						<List scroll>
							{items.map((n) => (
								<NotificationItem
									key={n.id}
									n={n}
									action={n.ref ? actionStates.get(n.ref) : undefined}
									ops={ops}
									markRead={markRead}
									fallbackHref={allPath}
								/>
							))}
						</List>
					)}
				</VBox>
			</Popover>
		</AppHeaderItem>
	)
}

// vim: ts=4
