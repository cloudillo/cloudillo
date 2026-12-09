// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * ShareCreate Component
 *
 * Confirmation dialog for share link creation requested by apps via message bus.
 * Creates a ref via API, builds a short URL, copies to clipboard, and returns result.
 *
 * When `reuse` is enabled, lists existing compatible refs and lets the user
 * pick one to generate a URL with appended params (no new ref created).
 */

import type { Ref } from '@cloudillo/core'
import {
	ActionBar,
	Alert,
	Badge,
	Button,
	Dialog,
	HBox,
	RadioGroup,
	type RadioOption,
	Text,
	useAuth,
	useToast,
	VBox
} from '@cloudillo/react'
import dayjs from 'dayjs'
import React from 'react'
import { useTranslation } from 'react-i18next'

import { useApiContext } from '../../context/index.js'
import {
	type ShareCreateOpenOptions,
	type ShareCreateResultData,
	setShareCreateCallback
} from '../../message-bus/handlers/share.js'
import { useShareOrigin } from '../../utils/appOrigin.js'
import { isRefReusable, shareLinkErrorMessage } from '../../utils/refs.js'
import { createShareUrl, reuseShareUrl } from './share-url.js'

const CREATE_NEW = ':create'

interface PendingRequest {
	options: ShareCreateOpenOptions
	onResult: (result: ShareCreateResultData | null) => void
}

/**
 * Format ref expiration for display (e.g., "expires 2026-04-15")
 */
function formatExpiry(ref: Ref, t: (key: string) => string): string | null {
	if (!ref.expiresAt) return null
	const date = new Date(ref.expiresAt)
	return `${t('expires')} ${date.toLocaleDateString()}`
}

export function ShareCreate() {
	const { t } = useTranslation()
	const { getClientFor } = useApiContext()
	const [auth] = useAuth()
	const toast = useToast()
	const [pending, setPending] = React.useState<PendingRequest | null>(null)
	const ownerIdTag = pending?.options.ownerIdTag
	// Client targeting the document owner's tenant (where the ref must live).
	const api = React.useMemo(
		// Explicit: the user opened this dialog to create a share on that tenant.
		() => (ownerIdTag ? getClientFor(ownerIdTag, { auth: 'required', explicit: true }) : null),
		[ownerIdTag, getClientFor]
	)
	// `api` is built FROM ownerIdTag right above, so the client and the cache key name one tenant
	const shareOrigin = useShareOrigin(api, ownerIdTag, auth?.idTag)
	const [creating, setCreating] = React.useState(false)
	const [compatibleRefs, setCompatibleRefs] = React.useState<Ref[]>([])
	const [loadingRefs, setLoadingRefs] = React.useState(false)
	const [mode, setMode] = React.useState<'reuse' | 'create'>('create')
	const [selectedRefId, setSelectedRefId] = React.useState<string | undefined>()

	// Register callback for message bus handler
	React.useEffect(() => {
		setShareCreateCallback((options, onResult) => {
			setPending({ options, onResult })
			setCompatibleRefs([])
			setLoadingRefs(false)
			setMode('create')
			setSelectedRefId(undefined)
		})

		return () => {
			setShareCreateCallback(null)
		}
	}, [])

	// Fetch existing refs when reuse is requested
	React.useEffect(() => {
		if (!pending?.options.reuse || !api) return

		let cancelled = false
		setLoadingRefs(true)

		;(async () => {
			try {
				const refs = await api.refs.list({
					type: 'share.file',
					resourceId: pending.options.resourceId
				})
				if (cancelled) return

				// `isRefReusable` also drops refs without a `code` (withheld from share readers): the id
				// is a hash, so reusing one would hand the app a dead URL as a success. All redacted →
				// empty list, the dialog stays in 'create' mode and the following 403 says why.
				const compatible = (Array.isArray(refs) ? refs : []).filter(isRefReusable)
				setCompatibleRefs(compatible)

				if (compatible.length > 0) {
					setSelectedRefId(compatible[0].id)
					setMode('reuse')
				}
			} catch (err) {
				console.error('[ShareCreate] Failed to list refs:', err)
			} finally {
				if (!cancelled) setLoadingRefs(false)
			}
		})()

		return () => {
			cancelled = true
		}
	}, [pending, api])

	const handleCancel = React.useCallback(() => {
		pending?.onResult(null)
		setPending(null)
	}, [pending])

	const handleConfirm = React.useCallback(async () => {
		if (!pending || !api) return

		if (mode === 'reuse' && selectedRefId) {
			// Reuse existing ref — construct URL with appended params
			const url = reuseShareUrl(
				compatibleRefs,
				selectedRefId,
				shareOrigin.href,
				pending.options.params
			)
			// Never fall through to minting a new link the user did not ask for.
			if (!url) {
				toast.error(t('This share link can no longer be reused'))
				pending.onResult(null)
				setPending(null)
				return
			}

			try {
				await navigator.clipboard.writeText(url)
				toast.success(t('Link copied to clipboard'))
			} catch {
				toast.info(t('Share link created'))
			}

			pending.onResult({ refId: selectedRefId, url })
			setPending(null)
			return
		}

		// Create new ref
		setCreating(true)
		try {
			const { refId, url } = await createShareUrl(
				api,
				{
					type: 'share.file',
					resourceId: pending.options.resourceId,
					accessLevel: pending.options.accessLevel || 'read',
					description: pending.options.description,
					expiresAt:
						pending.options.expiresAt != null
							? dayjs(pending.options.expiresAt).endOf('day').toISOString()
							: undefined,
					count: pending.options.count ?? null,
					params: pending.options.params
				},
				shareOrigin.href
			)

			try {
				await navigator.clipboard.writeText(url)
				toast.success(t('Link copied to clipboard'))
			} catch {
				toast.info(t('Share link created'))
			}

			pending.onResult({ refId, url })
		} catch (err) {
			console.error('[ShareCreate] Failed to create share link:', err)
			toast.error(shareLinkErrorMessage(err, t))
			pending.onResult(null)
		} finally {
			setCreating(false)
			setPending(null)
		}
	}, [pending, api, mode, selectedRefId, compatibleRefs, shareOrigin, t, toast])

	if (!pending) return null

	const accessLabel = (level?: string) =>
		level === 'write' ? t('Can edit') : level === 'comment' ? t('Can comment') : t('View only')
	const accessBadge = (level?: string) => (
		<Badge color={level === 'write' ? 'accent' : 'secondary'}>{accessLabel(level)}</Badge>
	)
	const showReuse = pending.options.reuse && compatibleRefs.length > 0

	// One radio value per choice: CREATE_NEW, or the refId to reuse
	const choice = mode === 'reuse' && selectedRefId ? selectedRefId : CREATE_NEW
	const choiceOptions: RadioOption[] = [
		{
			value: CREATE_NEW,
			label: (
				<HBox align="center" gap={2}>
					<Text className="flex-fill">{t('Create new link')}</Text>
					{accessBadge(pending.options.accessLevel)}
				</HBox>
			)
		},
		...compatibleRefs.map((ref) => ({
			value: ref.id,
			label: (
				<HBox align="center" gap={2}>
					<Text className="flex-fill">{ref.description || t('Shared link')}</Text>
					{accessBadge(ref.accessLevel)}
				</HBox>
			),
			description: [t('Use existing link'), formatExpiry(ref, t)].filter(Boolean).join(' · ')
		}))
	]

	return (
		<Dialog
			open
			title={t('Create share link')}
			onClose={handleCancel}
			footer={
				<ActionBar>
					<Button onClick={handleCancel}>{t('Cancel')}</Button>
					{/* Both paths hand out a URL, and /s/:code resolves the ref against the ORIGIN's
					    tenant - built on our own host, a foreign owner's link 404s for whoever receives
					    it. So the confirm waits for the owner's real app domain, and stays disabled for
					    good if it never arrives. */}
					<Button
						color="primary"
						onClick={handleConfirm}
						loading={creating}
						disabled={loadingRefs || !shareOrigin.trusted}
					>
						{mode === 'reuse' ? t('Copy page link') : t('Create & copy link')}
					</Button>
				</ActionBar>
			}
		>
			<VBox gap={3}>
				<Text as="p">{pending.options.description || t('Share this document')}</Text>

				{showReuse ? (
					<RadioGroup
						aria-label={t('Share link')}
						options={choiceOptions}
						value={choice}
						onChange={(value) => {
							if (value === CREATE_NEW) {
								setMode('create')
							} else {
								setMode('reuse')
								setSelectedRefId(value)
							}
						}}
					/>
				) : (
					<Text as="p" emphasis="muted">
						{t('Access')}: {accessLabel(pending.options.accessLevel)}
					</Text>
				)}

				{shareOrigin.status === 'failed' && (
					<Alert color="error" compact>
						{t('Could not determine the share address for this document.')}
					</Alert>
				)}
			</VBox>
		</Dialog>
	)
}

// vim: ts=4
