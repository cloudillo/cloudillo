// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	Button,
	Card,
	friendlyError,
	HBox,
	IcDelete,
	IcDocument,
	IcEdit,
	IcImage,
	IcMore,
	IconText,
	IcPublish,
	IcVideo,
	Menu,
	MenuItem,
	Spacer,
	Text,
	TimeFormat,
	useApi,
	useDialog,
	useToast,
	VBox
} from '@cloudillo/react'
import type { ActionView } from '@cloudillo/types'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { IcDraft, IcSchedule, IcUnschedule } from '../../icons.js'
import { parseLiveDocContent } from './live-doc.js'

/** A draft's text. An LDOC draft keeps its commentary in `content.text`. */
export function draftText(draft: ActionView): string | undefined {
	if (draft.subType === 'LDOC') {
		const text = parseLiveDocContent(draft.content)?.text
		if (text !== undefined) return text
	}
	return typeof draft.content === 'string' ? draft.content : undefined
}

export interface DraftCardProps {
	draft: ActionView
	onEdit: (draft: ActionView) => void
	onPublished: (draft: ActionView) => void
	onDeleted: (actionId: string) => void
	onUnscheduled: (draft: ActionView) => void
}

export function DraftCard({
	draft,
	onEdit,
	onPublished,
	onDeleted,
	onUnscheduled
}: DraftCardProps) {
	const { t } = useTranslation()
	const { api } = useApi()
	const dialog = useDialog()
	const toast = useToast()
	// Re-entry guard for all three writes; also the Publish button's busy state.
	const [busy, setBusy] = React.useState(false)

	const isScheduled = draft.status === 'scheduled'
	// For scheduled drafts, the backend stores publish_at in created_at
	const publishAt = isScheduled ? new Date(draft.createdAt) : undefined
	const isOverdue = isScheduled && publishAt && publishAt.getTime() < Date.now()
	const text = draftText(draft)
	const contentPreview = text && text.length > 120 ? text.slice(0, 120) + '...' : text
	const attachmentCount = draft.attachments?.length ?? 0

	async function handlePublishNow() {
		if (!api) return

		const message =
			isScheduled && publishAt
				? t('This post is scheduled for {{date}}. Publish immediately instead?', {
						date: publishAt.toLocaleString()
					})
				: t('Publish this post immediately?')

		const confirmed = await dialog.confirm(t('Publish now'), message)
		if (!confirmed) return

		setBusy(true)
		try {
			const res = await api.actions.publish(draft.id)
			onPublished(res)
		} catch (e) {
			console.error('Failed to publish draft', e)
			toast.error(friendlyError(t, e))
		} finally {
			setBusy(false)
		}
	}

	async function handleUnschedule() {
		if (!api || busy) return

		setBusy(true)
		try {
			const res = await api.actions.cancel(draft.id)
			onUnscheduled(res)
		} catch (e) {
			console.error('Failed to unschedule', e)
			toast.error(friendlyError(t, e))
		} finally {
			setBusy(false)
		}
	}

	async function handleDelete() {
		if (!api || busy) return

		const confirmed = await dialog.confirm(
			isScheduled ? t('Delete scheduled post') : t('Delete draft'),
			isScheduled
				? t('Delete this scheduled post? This cannot be undone.')
				: t('Delete this draft? This cannot be undone.'),
			{ color: 'error', confirmLabel: t('Delete') }
		)
		if (!confirmed) return

		setBusy(true)
		try {
			await api.actions.delete(draft.id)
			onDeleted(draft.id)
		} catch (e) {
			console.error('Failed to delete draft', e)
			toast.error(friendlyError(t, e))
		} finally {
			setBusy(false)
		}
	}

	const tone = isOverdue ? 'error' : isScheduled ? 'primary' : 'warning'
	const kindLabel =
		draft.subType === 'LDOC'
			? t('live document')
			: draft.subType === 'VIDEO'
				? t('video')
				: draft.subType === 'DOC'
					? t('document')
					: attachmentCount === 1
						? t('image')
						: t('images')
	const KindIcon =
		draft.subType === 'VIDEO'
			? IcVideo
			: draft.subType === 'LDOC' || draft.subType === 'DOC'
				? IcDocument
				: IcImage

	return (
		<Card color={tone} variant="outline">
			<VBox gap={2}>
				<HBox gap={2} align="center">
					<Text size="sm" weight="bold" color={tone}>
						<IconText icon={isScheduled ? <IcSchedule /> : <IcDraft />}>
							{isScheduled
								? isOverdue
									? t('Schedule overdue')
									: t('SCHEDULED')
								: t('DRAFT')}
						</IconText>
					</Text>
					<Spacer />
					<Text size="sm" emphasis="muted">
						{isScheduled && publishAt ? (
							<TimeFormat time={publishAt.toISOString()} />
						) : (
							<>
								{t('Last edited:')} <TimeFormat time={draft.createdAt} />
							</>
						)}
					</Text>
				</HBox>
				{contentPreview ? (
					<Text as="p">{contentPreview}</Text>
				) : attachmentCount > 0 || draft.subType === 'LDOC' ? (
					<Text as="p" emphasis="muted">
						({t('No text')} - {attachmentCount > 0 ? `${attachmentCount} ` : ''}
						<IconText icon={<KindIcon />}>{kindLabel}</IconText>)
					</Text>
				) : (
					<Text as="p" emphasis="muted">
						({t('Empty draft')})
					</Text>
				)}
				<HBox gap={2}>
					<Button size="sm" onClick={() => onEdit(draft)}>
						<IcEdit />
						{t('Edit')}
					</Button>
					<Button
						size="sm"
						color="primary"
						loading={busy}
						disabled={busy}
						onClick={handlePublishNow}
					>
						<IcPublish />
						{t('Publish now')}
					</Button>
					<Menu
						trigger={
							<Button variant="ghost" size="sm" aria-label={t('More actions')}>
								<IcMore />
							</Button>
						}
					>
						{isScheduled && (
							<MenuItem
								icon={<IcUnschedule />}
								label={t('Unschedule')}
								onClick={handleUnschedule}
							/>
						)}
						<MenuItem
							icon={<IcDelete />}
							label={isScheduled ? t('Delete scheduled post') : t('Delete draft')}
							color="error"
							onClick={handleDelete}
						/>
					</Menu>
				</HBox>
			</VBox>
		</Card>
	)
}

// vim: ts=4
