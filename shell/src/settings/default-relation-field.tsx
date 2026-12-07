// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { Field, NativeSelect } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

/** "Default relation" select; hidden unless both Connect/Join and Follow are allowed. */
export function DefaultRelationField({
	settings,
	onChange,
	connectLabel,
	hint
}: {
	settings: Record<string, unknown>
	onChange: React.ChangeEventHandler<HTMLSelectElement>
	connectLabel: string
	hint: string
}) {
	const { t } = useTranslation()
	if (
		settings['profile.connection_mode'] === 'I' ||
		settings['profile.allow_followers'] === false
	)
		return null

	return (
		<Field orientation="horizontal" label={t('Default relation')} hint={hint}>
			<NativeSelect
				name="profile.default_relation"
				value={settings['profile.default_relation'] === 'follow' ? 'follow' : 'connect'}
				onChange={onChange}
			>
				<option value="connect">{connectLabel}</option>
				<option value="follow">{t('Follow')}</option>
			</NativeSelect>
		</Field>
	)
}

// vim: ts=4
