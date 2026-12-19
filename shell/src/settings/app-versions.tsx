// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * App versions settings page: which app version opens the documents of a community whose server
 * runs another one, and which apps run trusted in that server's version. Lists every community,
 * so one can be set before its first prompt, and every other host known to run another version.
 */

import {
	Checkbox,
	Disclosure,
	EmptyState,
	List,
	ListItem,
	Panel,
	Segmented,
	SegmentedItem,
	Text,
	useApi,
	useToast,
	VBox
} from '@cloudillo/react'
import { useAtomValue } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { bundledManifests } from '../bundled-manifests.js'
import { communitiesAtom } from '../context/index.js'
import {
	hostAppTrustAtom,
	type SchemaChoice,
	saveHostAppTrust,
	saveSchemaChoice,
	schemaChoicesAtom
} from '../doc-schema/choice.js'
import { rememberedHostSchemas, rememberedHosts } from '../doc-schema/host-schemas-store.js'
import { hasDocSchema, hostSchemaDiff } from '../doc-schema/index.js'

/** The apps a server's own version can be opened of */
const APPS = bundledManifests.filter((m) => hasDocSchema(m.id))
const NO_CHOICES: Record<string, SchemaChoice> = {}

/** Remembered hosts with another version of some app: notices send the user here for them */
function differingHosts(): string[] {
	return rememberedHosts().filter((host) => {
		const schemas = rememberedHostSchemas(host)
		return APPS.some((app) => hostSchemaDiff(app.id, schemas) !== undefined)
	})
}

export function AppVersionSettings(): React.ReactElement {
	const { t } = useTranslation()
	const { api } = useApi()
	const { error: toastError } = useToast()
	const communities = useAtomValue(communitiesAtom)
	const choices = useAtomValue(schemaChoicesAtom) ?? NO_CHOICES
	const trusted = useAtomValue(hostAppTrustAtom)
	// Hosts that are not a community of the user, kept listed after going back to "Ask"
	const [others, setOthers] = React.useState<string[]>(differingHosts)

	React.useEffect(() => {
		// `<host>:<app>`, and neither half contains a colon
		const trustHosts = Object.keys(trusted).map((key) => key.split(':')[0])
		setOthers((prev) => [...new Set([...prev, ...Object.keys(choices), ...trustHosts])])
	}, [choices, trusted])

	const rows: { idTag: string; name?: string }[] = [
		...communities,
		...others
			.filter((idTag) => idTag !== api?.idTag && !communities.some((c) => c.idTag === idTag))
			.map((idTag) => ({ idTag }))
	]

	async function save(saving: Promise<void>) {
		try {
			await saving
		} catch (err) {
			console.error('Failed to save app version choice:', err)
			toastError(t('Failed to save setting. Please try again.'))
		}
	}

	if (rows.length === 0) {
		return (
			<EmptyState
				className="auto-bg"
				size="sm"
				title={t('No communities yet')}
				description={t(
					'Once you join a community, you can choose here which app version opens its documents.'
				)}
			/>
		)
	}

	return (
		<Panel title={t('App versions')}>
			<Text as="p">
				{t(
					"Used only when a community's app version differs from yours. A trusted app gets the same rights as your own apps when it runs in that server's version. Some apps can only run when trusted."
				)}
			</Text>
			<List variant="divided">
				{rows.map(({ idTag, name }) => {
					const current = choices[idTag] ?? 'ask'
					return (
						<ListItem
							key={idTag}
							title={name || idTag}
							subtitle={`@${idTag}`}
							trailing={
								<Segmented
									size="sm"
									aria-label={t('App version for {{host}}', {
										host: name || idTag
									})}
									value={current}
									onChange={(value) => {
										if (value === current || !api) return
										const choice =
											value === 'ask' ? undefined : (value as SchemaChoice)
										void save(saveSchemaChoice(api, idTag, choice))
									}}
								>
									<SegmentedItem value="ask">{t('Ask')}</SegmentedItem>
									<SegmentedItem value="host">{t('Their version')}</SegmentedItem>
									<SegmentedItem value="read">{t('Read-only')}</SegmentedItem>
								</Segmented>
							}
						>
							<Disclosure summary={t('Trusted apps')}>
								<VBox
									gap={1}
									role="group"
									aria-label={t('Trusted apps from {{host}}', {
										host: name || idTag
									})}
								>
									{APPS.map((app) => (
										<Checkbox
											key={app.id}
											label={app.name}
											checked={!!trusted[`${idTag}:${app.id}`]}
											onChange={(e) => {
												if (!api) return
												void save(
													saveHostAppTrust(
														api,
														idTag,
														app.id,
														e.target.checked
													)
												)
											}}
										/>
									))}
								</VBox>
							</Disclosure>
						</ListItem>
					)
				})}
			</List>
		</Panel>
	)
}

// vim: ts=4
