// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	Badge,
	BadgeAnchor,
	Button,
	FAB,
	IcAdd,
	Menu,
	MenuDivider,
	MenuHeader,
	MenuItem,
	TimeFormat,
	useApi
} from '@cloudillo/react'
import type { ActionView } from '@cloudillo/types'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { IcDraft, IcSchedule } from '../../icons.js'
import { draftText } from './DraftCard.js'

const DRAFT_MENU_LIMIT = 5
const DRAFT_STATUSES = ['draft', 'scheduled']

export interface NewPostButtonProps {
	/** Render as the mobile FAB instead of a small DocBar button */
	fab?: boolean
	disabled?: boolean
	/** Changing it refetches the drafts */
	refreshKey: string
	onNew: () => void
	onEditDraft: (draft: ActionView) => void
	onShowAll: () => void
}

/** "New post": composes directly, or — with drafts pending — opens a menu listing them. */
export function NewPostButton({
	fab,
	disabled,
	refreshKey,
	onNew,
	onEditDraft,
	onShowAll
}: NewPostButtonProps) {
	const { t } = useTranslation()
	const { api } = useApi()
	const [count, setCount] = React.useState(0)
	const [drafts, setDrafts] = React.useState<ActionView[]>([])
	const [openTick, setOpenTick] = React.useState(0)

	React.useEffect(() => {
		if (!api) return
		let cancelled = false
		const query = { type: 'POST', status: DRAFT_STATUSES }
		Promise.all([
			api.actions.count(query),
			api.actions.list({ ...query, limit: DRAFT_MENU_LIMIT })
		]).then(
			([c, list]) => {
				if (cancelled) return
				setCount(c)
				setDrafts(list)
			},
			(e) => {
				console.error('Failed to load drafts', e)
				if (!cancelled) setCount(0)
			}
		)
		return () => {
			cancelled = true
		}
	}, [api, refreshKey, openTick])

	const badge =
		count > 0 ? (
			<Badge size="xs" aria-label={t('{{count}} drafts', { count })}>
				{count}
			</Badge>
		) : undefined
	const onClick = count > 0 ? undefined : onNew

	const trigger = fab ? (
		<FAB
			icon={
				<BadgeAnchor badge={badge}>
					<IcAdd />
				</BadgeAnchor>
			}
			aria-label={t('New post')}
			data-tour="feed-compose"
			onClick={onClick}
		/>
	) : (
		<Button
			color="primary"
			size="sm"
			icon={<IcAdd />}
			data-tour="feed-compose"
			disabled={disabled}
			onClick={onClick}
		>
			{t('New post')}
			{badge}
		</Button>
	)

	if (count === 0) return trigger

	return (
		<Menu
			trigger={trigger}
			placement="bottom-end"
			onOpenChange={(open) => {
				if (open) setOpenTick((n) => n + 1)
			}}
		>
			<MenuItem icon={<IcAdd />} label={t('New post')} onClick={onNew} />
			<MenuDivider />
			<MenuHeader>{t('Drafts')}</MenuHeader>
			{drafts.map((d) => {
				const scheduled = d.status === 'scheduled'
				const text = draftText(d)
				return (
					<MenuItem
						key={d.id}
						icon={scheduled ? <IcSchedule /> : <IcDraft />}
						label={
							text
								? text.length > 40
									? text.slice(0, 40) + '…'
									: text
								: t('(no text)')
						}
						description={scheduled ? <TimeFormat time={d.createdAt} /> : undefined}
						onClick={() => onEditDraft(d)}
					/>
				)
			})}
			<MenuDivider />
			<MenuItem
				label={t('All drafts')}
				trailing={<Badge size="xs">{count}</Badge>}
				onClick={onShowAll}
			/>
		</Menu>
	)
}

// vim: ts=4
