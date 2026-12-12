// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { List, ListItem, Panel, Text } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { draftScopes, type KeyDraft } from './model.js'

/**
 * Plain-language list of what a key draft grants. Pure: driven only by its props.
 * `actsAs`: whose identity a community key uses (absent for a personal key).
 */
export function GrantSummary({ draft, actsAs }: { draft: KeyDraft; actsAs?: string }) {
	const { t } = useTranslation()

	const lines: React.ReactNode[] = []
	if (draft.full) {
		lines.push(t('Full access to your account — like being logged in'))
	} else {
		for (const { target, level } of draft.targets) {
			const write = level === 'W'
			if (target.kind === 'file') {
				lines.push(
					write
						? t('Can read and change {{name}}', { name: target.name })
						: t('Can read {{name}}', { name: target.name })
				)
			} else if (target.kind === 'drive') {
				const name =
					target.label ||
					(target.drive === '*'
						? t('all your drives')
						: target.drive === '__root__'
							? t('your main drive')
							: target.drive)
				lines.push(
					write
						? t('Can read and change files in {{name}}', { name })
						: t('Can read files in {{name}}', { name })
				)
			}
		}

		if (draft.postChannels.length) {
			lines.push(
				t('Can post messages in {{rooms}}', {
					rooms: draft.postChannels.map((r) => `~${r}`).join(', ')
				})
			)
		}

		// Mirror what is actually sent (implied reads added, apkg dropped beside targets)
		const scopes = new Set(draftScopes(draft))
		if (scopes.has('carddav:write')) lines.push(t('Can read and change contacts (CardDAV)'))
		else if (scopes.has('carddav:read')) lines.push(t('Can read contacts (CardDAV)'))
		if (scopes.has('caldav:write')) lines.push(t('Can read and change calendars (CalDAV)'))
		else if (scopes.has('caldav:read')) lines.push(t('Can read calendars (CalDAV)'))
		if (scopes.has('notifications:read')) lines.push(t('Can read your notifications'))
		if (scopes.has('notifications:push')) lines.push(t('Can receive push notifications'))
		if (scopes.has('apkg:publish')) lines.push(t('Can publish app packages'))
		for (const r of draft.raw) lines.push(t('Other permission: {{scope}}', { scope: r }))
	}

	const empty = !lines.length
	return (
		<Panel title={t('This key')}>
			{actsAs && <Text as="p">{actsAs}</Text>}
			{empty ? (
				<Text as="p" emphasis="muted">
					{t('Grants nothing yet')}
				</Text>
			) : (
				<List marker="bullet">
					{lines.map((line, i) => (
						<ListItem key={i}>{line}</ListItem>
					))}
				</List>
			)}
			<Text as="p">
				{draft.expiry.kind === 'date'
					? t('Expires {{date}}', { date: draft.expiry.date })
					: t('Never expires')}
			</Text>
		</Panel>
	)
}

// vim: ts=4
