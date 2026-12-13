// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { Combobox, HBox, IcAdd, Tag, Text, useToast } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

interface TagItem {
	tag: string
	privileged?: boolean
	new?: boolean
}

const RECENT_MAX = 10

/** Recently used tags for `key`, newest first */
function readRecent(key: string): string[] {
	try {
		const v = JSON.parse(window.localStorage.getItem(`cl.tags.recent.${key}`) ?? '[]')
		return Array.isArray(v) ? v.filter((t) => typeof t === 'string') : []
	} catch {
		return []
	}
}

function pushRecent(key: string, tag: string) {
	const list = [tag, ...readRecent(key).filter((t) => t !== tag)].slice(0, RECENT_MAX)
	try {
		window.localStorage.setItem(`cl.tags.recent.${key}`, JSON.stringify(list))
	} catch {
		// ignore
	}
}

interface EditTagsProps {
	tags?: string[]
	/** Scope of the recently-used list offered on an empty query (e.g. the context idTag);
	 *  absent: no recents */
	recentKey?: string
	listTags: (q: string) => Promise<TagItem[] | undefined>
	/** Absent: read-only chips */
	addTag?: (tag: string) => Promise<void>
	removeTag?: (tag: string) => Promise<void>
	/** A chip's label was clicked (e.g. filter by that tag) */
	onTagClick?: (tag: string) => void
}

/** Always-live chip input: chips (label → `onTagClick`, × → remove) followed by an inline
 *  combobox that stays open and clears after each pick, so tags go in one after another. */
export function EditTags({
	tags,
	recentKey,
	listTags,
	addTag,
	removeTag,
	onTagClick
}: EditTagsProps) {
	const { t } = useTranslation()
	const toast = useToast()
	const list = tags ?? []
	// The input clears (and refetches) before `addTag` lands in `tags`
	const lastPick = React.useRef<string | undefined>(undefined)
	React.useEffect(() => {
		if (lastPick.current && tags?.includes(lastPick.current)) lastPick.current = undefined
	}, [tags])

	async function getData(q: string): Promise<TagItem[] | undefined> {
		if (!q) {
			if (!recentKey) return []
			return readRecent(recentKey)
				.filter((tag) => tag !== lastPick.current && !list.includes(tag))
				.map((tag) => ({ tag }))
		}
		const found = await listTags(q)
		// Unknown text first, as a "new" item
		return found && (found.some((i) => i.tag === q) ? found : [{ tag: q, new: true }, ...found])
	}

	if (!addTag && list.length === 0) {
		return (
			<Text size="sm" emphasis="muted">
				{t('No tags')}
			</Text>
		)
	}

	return (
		<HBox wrap gap={1} align="center">
			{list.map((tag) => {
				const onClick = onTagClick && (() => onTagClick(tag))
				return removeTag ? (
					<Tag
						key={tag}
						onClick={onClick}
						onRemove={() => {
							removeTag(tag).catch(() => toast.error(t('Failed to remove tag')))
						}}
						removeLabel={t('Remove tag {{tag}}', { tag })}
					>
						#{tag}
					</Tag>
				) : (
					<Tag key={tag} onClick={onClick}>
						#{tag}
					</Tag>
				)
			})}
			{addTag && (
				<Combobox
					className="files-tag-input"
					inputClassName="files-tag-input-field"
					multiple
					fetchOnOpen
					autoFocus={false}
					placeholder={t('Add tag…')}
					aria-label={t('Add tag')}
					getData={getData}
					itemToId={(i) => i.tag}
					itemToString={(i) => i?.tag || ''}
					renderItem={(i) => (
						<Tag size="sm" color={i.privileged ? 'warning' : undefined}>
							{i.tag}
						</Tag>
					)}
					leading={(i) => (i.new ? <IcAdd /> : undefined)}
					onSelect={(i) => {
						lastPick.current = i.tag
						addTag(i.tag)
							.then(() => {
								if (recentKey) pushRecent(recentKey, i.tag)
							})
							.catch(() => {
								lastPick.current = undefined
								toast.error(t('Failed to add tag'))
							})
					}}
				/>
			)}
		</HBox>
	)
}

// vim: ts=4
