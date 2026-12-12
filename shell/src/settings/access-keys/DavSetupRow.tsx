// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getInstanceUrl } from '@cloudillo/core'
import { Badge, CodeBlock, HBox, Panel, Text, VBox } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

// One row in the DAV setup helper (CardDAV or CalDAV).
export interface DavSetupRowProps {
	label: string
	idTag: string
	plaintextKey: string
	hint: string
	comingSoon?: boolean
}

export function DavSetupRow({ label, idTag, plaintextKey, hint, comingSoon }: DavSetupRowProps) {
	const { t } = useTranslation()
	const serverUrl = `${getInstanceUrl(idTag)}/dav/principal/`

	return (
		<Panel padding={3}>
			<VBox gap={2}>
				<HBox align="center">
					<Text emphasis="strong" className="flex-fill">
						{label}
					</Text>
					{comingSoon && (
						<Badge size="sm" title={t('Server support not yet available')}>
							{t('Coming soon')}
						</Badge>
					)}
				</HBox>
				<VBox gap={1}>
					<Text size="sm">{t('Server URL')}</Text>
					<CodeBlock copyable>{serverUrl}</CodeBlock>
				</VBox>
				<VBox gap={1}>
					<Text size="sm">{t('Username')}</Text>
					<CodeBlock copyable>cloudillo</CodeBlock>
					<Text size="sm" emphasis="muted">
						{t('Any value works — the server ignores the username.')}
					</Text>
				</VBox>
				<VBox gap={1}>
					<Text size="sm">{t('Password')}</Text>
					<CodeBlock copyable>{plaintextKey}</CodeBlock>
				</VBox>
				<Text size="sm" emphasis="muted">
					{hint}
				</Text>
			</VBox>
		</Panel>
	)
}

// vim: ts=4
