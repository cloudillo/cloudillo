// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient, ApiKeyListItem, CreateApiKeyResult } from '@cloudillo/core'
import {
	Badge,
	Button,
	HBox,
	IcAdd,
	IcDelete,
	IcEdit,
	List,
	ListItem,
	LoadError,
	LoadingSpinner,
	Panel,
	Text,
	useDialog
} from '@cloudillo/react'
import { isFileId } from '@cloudillo/types'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'

import { useCtx } from '../../context/index.js'
import { IcApiKey } from '../../icons.js'
import { deleteApiKey as swDeleteApiKey, getApiKey as swGetApiKey } from '../../pwa.js'
import { settingsPath } from '../../routes.js'
import { KeyEditor, useKeysApi } from './KeyEditor.js'
import { KeySecret } from './KeySecret.js'
import {
	COMMUNITY_TEMPLATES,
	draftFromKey,
	draftFromTemplate,
	type KeyDraft,
	scopeLabel,
	TEMPLATES
} from './model.js'
import { TemplatePicker } from './TemplatePicker.js'

/** Settings › Access keys: the user's API keys, or in a community its keys (leaders only). */
export function AccessKeysSettings() {
	const { t } = useTranslation()
	const { api, community } = useKeysApi()
	const dialog = useDialog()
	const navigate = useNavigate()
	const { base } = useCtx()
	const [apiKeys, setApiKeys] = React.useState<ApiKeyListItem[]>([])
	const [apiKeysError, setApiKeysError] = React.useState<unknown>()
	// The "Stay logged in" key this device holds, by its 8-char prefix
	const [currentDeviceKeyPrefix, setCurrentDeviceKeyPrefix] = React.useState<string | undefined>()
	// Only the latest load may land: a home ↔ community switch must not show the old list
	const loadSeq = React.useRef(0)

	React.useEffect(
		function loadKeys() {
			if (!api) return
			setApiKeys([])
			setApiKeysError(undefined)
			setCurrentDeviceKeyPrefix(undefined)
			loadApiKeys() // bumps loadSeq.current synchronously
			if (community) return
			const seq = loadSeq.current
			swGetApiKey().then((storedKey) => {
				if (seq === loadSeq.current) setCurrentDeviceKeyPrefix(storedKey?.substring(0, 8))
			})
		},
		[api, community]
	)

	async function loadApiKeys() {
		if (!api) return
		const seq = ++loadSeq.current
		try {
			const keys = await (community ? api.auth.listMemberApiKeys() : api.auth.listApiKeys())
			if (seq !== loadSeq.current) return
			setApiKeys(keys)
			setApiKeysError(undefined)
		} catch (err) {
			console.error('Failed to load API keys:', err)
			if (seq === loadSeq.current) setApiKeysError(err)
		}
	}

	async function deleteApiKey(keyId: string, keyPrefix: string) {
		if (!api) return

		const isCurrentDevice = currentDeviceKeyPrefix === keyPrefix

		const confirmed = await dialog.confirm(
			t('Delete API key?'),
			isCurrentDevice
				? t(
						'This is the API key for this device. Deleting it will log you out on next visit.'
					)
				: t('This API key will be permanently revoked.'),
			{ color: 'error', confirmLabel: t('Delete') }
		)

		if (!confirmed) return

		try {
			await (community ? api.auth.deleteMemberApiKey(keyId) : api.auth.deleteApiKey(keyId))
			if (isCurrentDevice) {
				await swDeleteApiKey()
				setCurrentDeviceKeyPrefix(undefined)
			}
			await loadApiKeys()
		} catch (err: unknown) {
			if (err instanceof Error) {
				await dialog.tell(t('Error'), err.message || t('Failed to delete API key'))
			}
		}
	}

	return (
		<Panel
			title={t('Access keys')}
			description={
				community
					? t(
							'Access keys let apps and devices reach this community. Community keys survive leadership changes; your own keys stop working when you are no longer a leader.'
						)
					: t(
							'Access keys let apps and devices reach your account without your password. Revoking a key will revoke its access.'
						)
			}
			actions={
				<Button
					color="primary"
					size="sm"
					icon={<IcAdd />}
					onClick={() => navigate(settingsPath(base, 'keys/new'))}
				>
					{t('Create access key')}
				</Button>
			}
		>
			{apiKeysError && apiKeys.length === 0 ? (
				<LoadError
					error={apiKeysError}
					onRetry={loadApiKeys}
					title={t("Couldn't load API keys")}
				/>
			) : apiKeys.length === 0 ? (
				<Text emphasis="muted">{t('No API keys yet.')}</Text>
			) : (
				<List variant="divided">
					{apiKeys.map((key) => {
						const isCurrentDevice = currentDeviceKeyPrefix === key.keyPrefix
						const scopes = key.scopes?.split(',').filter(Boolean)
						return (
							<ListItem
								key={key.id}
								leading={<IcApiKey />}
								title={
									<>
										{key.name || t('Unnamed key')}{' '}
										{community &&
											(key.kind === 'community' ? (
												<Badge size="sm" color="primary" className="ms-1">
													{t('Community')}
												</Badge>
											) : (
												<Badge size="sm" className="ms-1">
													{t('Mine')}
												</Badge>
											))}
										{scopes && scopes.length > 0 ? (
											scopes.map((scope) => (
												<Badge key={scope} size="sm" className="ms-1">
													{scopeLabel(t, scope)}
												</Badge>
											))
										) : (
											<Badge size="sm" color="success" className="ms-1">
												{t('Full access')}
											</Badge>
										)}
									</>
								}
								subtitle={
									<>
										{key.keyPrefix}...
										{community && key.createdBy && (
											<Text className="ms-2">
												{t('Created by {{name}}', { name: key.createdBy })}
											</Text>
										)}
										{isCurrentDevice && (
											<Text color="primary" className="ms-2">
												({t('this device')})
											</Text>
										)}
										{key.expiresAt &&
											(Date.parse(key.expiresAt) < Date.now() ? (
												<Text color="error" className="ms-2">
													{t('Expired {{date}}', {
														date: new Date(
															key.expiresAt
														).toLocaleDateString()
													})}
												</Text>
											) : (
												<Text className="ms-2">
													{t('Expires {{date}}', {
														date: new Date(
															key.expiresAt
														).toLocaleDateString()
													})}
												</Text>
											))}
									</>
								}
								trailing={
									<HBox gap={2}>
										<Button
											variant="ghost"
											size="sm"
											icon={<IcEdit />}
											aria-label={t('Edit API key')}
											onClick={() =>
												navigate(settingsPath(base, ['keys', key.id]))
											}
										/>
										<Button
											variant="ghost"
											size="sm"
											className="danger-hover"
											icon={<IcDelete />}
											aria-label={t('Delete API key')}
											onClick={() => deleteApiKey(key.id, key.keyPrefix)}
										/>
									</HBox>
								}
							/>
						)
					})}
				</List>
			)}
		</Panel>
	)
}

/** A file entry's display name, falling back to its id (metadata only, no content download) */
function resolveFileName(api: ApiClient, id: string): Promise<string> {
	return api.files.getMetadata(id).then(
		(m) => m.fileName,
		() => id
	)
}

/** `keys/new[?template=<id>&root=<fileId>]` — template step, editor, then the show-once secret */
export function KeyNew() {
	const { t } = useTranslation()
	const { api, community } = useKeysApi()
	const navigate = useNavigate()
	const { base } = useCtx()
	const [params, setParams] = useSearchParams()
	const [rootName, setRootName] = React.useState<string>()
	const [result, setResult] = React.useState<CreateApiKeyResult>()
	const templateParam = params.get('template')
	const template = TEMPLATES(t).find(
		(tpl) => tpl.id === templateParam && (!community || COMMUNITY_TEMPLATES.includes(tpl.id))
	)?.id
	// Untrusted URL input: anything but a plain file id (e.g. one with commas) is ignored
	const rootParam = params.get('root') ?? undefined
	const root = isFileId(rootParam) ? rootParam : undefined

	React.useEffect(
		function loadRootName() {
			if (!api || !root) return
			let cancelled = false
			resolveFileName(api, root).then((name) => {
				if (!cancelled) setRootName(name)
			})
			return () => {
				cancelled = true
			}
		},
		[api, root]
	)

	const toList = () => navigate(settingsPath(base, 'keys'))

	if (result) return <KeySecret result={result} onDone={toList} />
	if (!template) {
		return (
			<Panel title={t('Create access key')}>
				<TemplatePicker
					only={community ? COMMUNITY_TEMPLATES : undefined}
					onPick={(id) =>
						setParams((p) => {
							const next = new URLSearchParams(p)
							next.set('template', id)
							return next
						})
					}
				/>
			</Panel>
		)
	}
	if (root && rootName === undefined) return <LoadingSpinner />
	return (
		<KeyEditor
			key={template}
			initial={draftFromTemplate(
				template,
				root ? { kind: 'file', fileId: root, name: rootName ?? root } : undefined,
				community ? 'member' : undefined
			)}
			onCreated={setResult}
			onDone={toList}
		/>
	)
}

/** `keys/:keyId` — the editor for an existing key */
export function KeyEdit() {
	const { t } = useTranslation()
	const { api, community } = useKeysApi()
	const navigate = useNavigate()
	const { base } = useCtx()
	const { keyId } = useParams()
	// undefined = loading, null = no such key
	const [loaded, setLoaded] = React.useState<{ item: ApiKeyListItem; draft: KeyDraft } | null>()
	const [error, setError] = React.useState<unknown>()
	const [attempt, setAttempt] = React.useState(0)
	// A rolled secret, shown once
	const [rolled, setRolled] = React.useState<CreateApiKeyResult>()

	React.useEffect(
		function loadKey() {
			if (!api || !keyId) return
			let cancelled = false
			setError(undefined)
			setLoaded(undefined)
			;(async () => {
				try {
					const keys = await (community
						? api.auth.listMemberApiKeys()
						: api.auth.listApiKeys())
					const item = keys.find((k) => k.id === keyId)
					const draft = item && draftFromKey(item, !!community)
					if (draft) {
						await Promise.all(
							draft.targets.map(async ({ target }) => {
								if (target.kind === 'file') {
									target.name = await resolveFileName(api, target.fileId)
								}
							})
						)
					}
					if (!cancelled) setLoaded(item && draft ? { item, draft } : null)
				} catch (err) {
					if (!cancelled) setError(err)
				}
			})()
			return () => {
				cancelled = true
			}
		},
		[api, community, keyId, attempt]
	)

	const toList = () => navigate(settingsPath(base, 'keys'))

	if (rolled) return <KeySecret result={rolled} onDone={toList} />
	if (error) {
		return (
			<LoadError
				error={error}
				onRetry={() => setAttempt((n) => n + 1)}
				title={t("Couldn't load API keys")}
			/>
		)
	}
	if (loaded === undefined) return <LoadingSpinner />
	if (loaded === null) {
		return (
			<Panel title={t('Edit access key')}>
				<Text emphasis="muted">{t('This access key no longer exists.')}</Text>
			</Panel>
		)
	}
	return (
		<KeyEditor
			key={loaded.item.id}
			initial={loaded.draft}
			existing={loaded.item}
			onCreated={setRolled}
			onDone={toList}
		/>
	)
}

// vim: ts=4
