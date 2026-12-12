// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type CreateApiKeyResult, getInstanceUrl } from '@cloudillo/core'
import { ActionBar, Alert, Button, CodeBlock, HBox, Panel, Text, VBox } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { useCurrentContextIdTag } from '../../context/index.js'
import { IcApiKey } from '../../icons.js'
import { DavSetupRow } from './DavSetupRow.js'

/** Show-once step after a key is created: the plaintext plus copy-ready setup snippets */
export function KeySecret({ result, onDone }: { result: CreateApiKeyResult; onDone: () => void }) {
	const { t } = useTranslation()
	// The tenant the key reaches: the community in a community context
	const idTag = useCurrentContextIdTag()

	const scopes = result.scopes?.split(',').filter(Boolean) ?? []
	const hasCardDav = scopes.some((s) => s.startsWith('carddav:'))
	const hasCalDav = scopes.some((s) => s.startsWith('caldav:'))

	return (
		<Panel
			title={
				<HBox gap={1} align="center">
					<IcApiKey />
					{t('Access key created')}
				</HBox>
			}
		>
			<VBox gap={3}>
				<Alert color="warning" title={t('Save this key now!')}>
					{t('This key will only be shown once. Store it securely.')}
				</Alert>

				<VBox gap={1}>
					<Text emphasis="strong">{t('API Key')}</Text>
					<CodeBlock copyable>{result.plaintextKey}</CodeBlock>
				</VBox>

				{idTag &&
					(hasCardDav || hasCalDav ? (
						<VBox gap={2}>
							<Text emphasis="strong">{t('Connect a DAV client')}</Text>
							{hasCardDav && (
								<DavSetupRow
									label={t('CardDAV (contacts)')}
									idTag={idTag}
									plaintextKey={result.plaintextKey}
									hint={t(
										'Apple Contacts → Internet Accounts → Other / Thunderbird → Address Book → New CardDAV / DAVx⁵ → Add account.'
									)}
								/>
							)}
							{hasCalDav && (
								<DavSetupRow
									label={t('CalDAV (calendars)')}
									idTag={idTag}
									plaintextKey={result.plaintextKey}
									hint={t(
										'Apple Calendar → Add Account → Other / Thunderbird → New Calendar → On the Network / DAVx⁵ → Add account.'
									)}
								/>
							)}
						</VBox>
					) : (
						<VBox gap={1}>
							<Text emphasis="strong">{t('Example request')}</Text>
							<CodeBlock copyable>
								{`curl -H "Authorization: Bearer $CLOUDILLO_KEY" ${getInstanceUrl(idTag)}/api/…`}
							</CodeBlock>
						</VBox>
					))}

				<ActionBar>
					<Button color="primary" onClick={onDone}>
						{t('Done')}
					</Button>
				</ActionBar>
			</VBox>
		</Panel>
	)
}

// vim: ts=4
