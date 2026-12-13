// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

import { useContextAwareApi, useCurrentContextIdTag } from '../../../context/index.js'
import { EditTags } from '../../../tags.js'

interface TagsCellProps {
	entryId: string
	tags: string[] | undefined
	setTags?: (tags: string[] | undefined) => void
	editable?: boolean
	onTagClick?: (tag: string) => void
}

export const TagsCell = React.memo(function TagsCell({
	entryId,
	tags,
	setTags,
	editable,
	onTagClick
}: TagsCellProps) {
	const { api } = useContextAwareApi()
	const recentKey = useCurrentContextIdTag()

	async function listTags(prefix: string) {
		return api?.tags.list({ prefix })
	}

	async function addTag(tag: string) {
		if (!api) return
		const res = await api.files.addTag(entryId, tag)
		if (res.tags) setTags?.(res.tags)
	}

	async function removeTag(tag: string) {
		if (!api) return
		const res = await api.files.removeTag(entryId, tag)
		if (res.tags) setTags?.(res.tags)
	}

	return (
		<EditTags
			tags={tags}
			listTags={listTags}
			recentKey={recentKey}
			addTag={editable ? addTag : undefined}
			removeTag={editable ? removeTag : undefined}
			onTagClick={onTagClick}
		/>
	)
})

// vim: ts=4
