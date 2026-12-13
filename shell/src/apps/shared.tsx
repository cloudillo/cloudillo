// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	createApiClient,
	FetchError,
	type FileView,
	type RefAccessTokenResult
} from '@cloudillo/core'
import { Button, EmptyState, IcFileError, LoadingSpinner, useApi } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useParams } from 'react-router-dom'

import { GuestNameDialog } from '../components/GuestNameDialog.js'
import { exchangeRefToken, type GuestFileType, useGuestDocument } from '../context/index.js'
import { useAppConfig } from '../utils.js'
import { SharedFolderView } from './shared/SharedFolderView.js'
import { BlobViewer, renderSharedApp } from './shared/shared-app.js'

type SharedState =
	| { status: 'loading' }
	| { status: 'error'; code: string; message: string; recoverable: boolean }
	| { status: 'awaiting-name'; tokenResult: RefAccessTokenResult; file: FileView }
	| { status: 'ready'; tokenResult: RefAccessTokenResult; file: FileView }

/**
 * SharedResourceView handles /s/{refId} routes for guest access to shared files.
 *
 * Flow:
 * 1. Extract refId from URL
 * 2. Exchange refId for scoped access token
 * 3. Load file metadata using scoped token
 * 4. Display file based on type:
 *    - BLOB (image, video, PDF): Display inline (viewer)
 *    - FLDR (directory): Browsable folder listing
 *    - CRDT/RTDB: Open in microfrontend app
 */
export function SharedResourceView() {
	const { t } = useTranslation()
	const { refId } = useParams<{ refId: string }>()
	const location = useLocation()
	const { api } = useApi()
	const [appConfig] = useAppConfig()
	const [state, setState] = React.useState<SharedState>({ status: 'loading' })
	const [guestName, setGuestName] = React.useState<string | undefined>(undefined)
	const [reloadKey, setReloadKey] = React.useState(0)
	const [guestDocument, setGuestDocument] = useGuestDocument()

	// Track the current guest document without retriggering the load effect.
	// (Adding `guestDocument` to the load deps would loop with updateGuestDocument.)
	const guestDocumentRef = React.useRef(guestDocument)
	React.useEffect(() => {
		guestDocumentRef.current = guestDocument
	}, [guestDocument])

	React.useEffect(
		function loadSharedResource() {
			if (!refId || !api) return

			;(async function () {
				try {
					// Exchange refId for scoped access token (includes resourceId and accessLevel).
					// A return visit (the atom still holds this refId from the first open) refreshes
					// with the stored token, which spends no count while that token is still live.
					// A 401 for that token (dead or revoked) redeems once: the user opened the link,
					// so spending a use is expected, as on the first open.
					const isReturn = guestDocumentRef.current?.refId === refId
					const tokenResult = await exchangeRefToken(api, refId, isReturn).catch(
						(err) => {
							if (isReturn && err instanceof FetchError && err.httpStatus === 401) {
								return exchangeRefToken(api, refId, false)
							}
							throw err
						}
					)

					// Create a temporary API client with the scoped token
					const scopedApi = createApiClient({
						idTag: api.idTag,
						authToken: tokenResult.token
					})

					// Load file metadata using scoped token (a share's resourceId is an entry id)
					const files = await scopedApi.files.list({ contentId: tokenResult.resourceId })
					if (files.length === 0) {
						setState({
							status: 'error',
							code: 'FILE_NOT_FOUND',
							message: t('File not found'),
							recoverable: false
						})
						return
					}

					const file = files[0]
					const fileType = file.fileType || 'BLOB'

					// For CRDT/RTDB files, always show guest name dialog
					if (fileType === 'CRDT' || fileType === 'RTDB') {
						setState({ status: 'awaiting-name', tokenResult, file })
					} else {
						// BLOB / FLDR files don't need guest name
						setState({ status: 'ready', tokenResult, file })
					}
				} catch (err: unknown) {
					console.error('[SharedResourceView] Error:', err)
					const apiErr = err as Record<string, unknown>
					const code = (apiErr?.code as string) || 'UNKNOWN'
					let message = t('Failed to load shared resource')
					// Expired / usage-limited links won't recover on retry — steer
					// the guest to sign in instead. Transient/unknown errors offer
					// a Retry.
					let recoverable = true

					if (code === 'E-CORE-NOTFOUND' || code === 'E-REF-EXPIRED') {
						message = t('This link has expired or does not exist')
						recoverable = false
					} else if (code === 'E-REF-USED' || code === 'E-AUTH-FORBIDDEN') {
						message = t('This link has reached its usage limit')
						recoverable = false
					}

					setState({ status: 'error', code, message, recoverable })
				}
			})()
		},
		[refId, api, t, reloadKey]
	)

	// Set guest document info for menu navigation when CRDT/RTDB file is ready
	// Note: We don't clear on unmount so the menu item persists for navigation back
	React.useEffect(
		function updateGuestDocument() {
			if (state.status !== 'ready' || !api?.idTag) return

			const { tokenResult, file } = state
			const fileType = file.fileType || 'BLOB'
			// A folder has no content id; a FLDR share never opens in an app (appId stays ''),
			// so its entry id only stands in as the menu item's key.
			const contentId = file.contentId ?? file.id
			const resId = `${api.idTag}:${contentId}`

			// Only CRDT/RTDB files open in a microfrontend app, so only they
			// resolve an appId. BLOB/FLDR shares render inside this view and must
			// keep appId='' so the menu item routes to /s/{refId} (layout.tsx).
			const isAppDoc = fileType === 'CRDT' || fileType === 'RTDB'
			const appPath = isAppDoc ? appConfig?.mime[file.contentType] : undefined
			const appId = appPath ? appPath.replace('/app/', '') : ''

			// CRDT/RTDB documents open in microfrontend apps — require a registered app.
			// BLOB/FLDR shares render inside this view, so they need no app mapping.
			if (fileType === 'CRDT' || fileType === 'RTDB') {
				if (!appConfig || !appId) return
			}

			setGuestDocument({
				fileName: file.fileName,
				contentType: file.contentType,
				fileId: contentId,
				appId,
				resId,
				token: tokenResult.token,
				// A level from a newer node gets the least a link can grant.
				accessLevel:
					tokenResult.accessLevel === 'unknown' ? 'read' : tokenResult.accessLevel,
				tokenReadOnly: tokenResult.accessLevel === 'read',
				ownerIdTag: api.idTag,
				guestName,
				refId,
				fileType: fileType as GuestFileType
			})
		},
		[state, appConfig, api?.idTag, setGuestDocument, guestName, refId]
	)

	// Handle guest name confirmation
	const handleGuestNameConfirm = (name: string) => {
		setGuestName(name)
		if (state.status === 'awaiting-name') {
			setState({
				status: 'ready',
				tokenResult: state.tokenResult,
				file: state.file
			})
		}
	}

	if (state.status === 'loading') {
		return <LoadingSpinner fill className="auto-bg" />
	}

	if (state.status === 'error') {
		return (
			<EmptyState
				fill
				className="auto-bg"
				color="error"
				icon={<IcFileError />}
				title={t('Link Error')}
				description={state.message}
				actions={
					<>
						{state.recoverable && (
							<Button color="primary" onClick={() => setReloadKey((k) => k + 1)}>
								{t('Retry')}
							</Button>
						)}
						<Button href="/login" color={state.recoverable ? undefined : 'accent'}>
							{t('Go to Cloudillo')}
						</Button>
					</>
				}
			/>
		)
	}

	// Show dialog when awaiting guest name
	if (state.status === 'awaiting-name') {
		return <GuestNameDialog open={true} onConfirm={handleGuestNameConfirm} />
	}

	const { tokenResult, file } = state
	const access = tokenResult.accessLevel === 'unknown' ? 'read' : tokenResult.accessLevel
	const idTag = api?.idTag || ''

	// Determine display mode based on file type
	const fileType = file.fileType || 'BLOB'
	const contentType = file.contentType

	// CRDT/RTDB files: open in microfrontend app
	if (fileType === 'CRDT' || fileType === 'RTDB') {
		// Merge ref-stored params with URL query params (URL wins)
		const refParams = new URLSearchParams(tokenResult.params || '')
		const urlParams = new URLSearchParams(location.search)
		for (const [key, value] of urlParams) {
			// Folder-browser nav params (SharedFolderView) must not leak into a
			// root doc share's microfrontend params.
			if (key === 'parentId' || key === 'file') continue
			refParams.set(key, value)
		}
		const mergedParams = refParams.toString() || undefined

		const appEl = renderSharedApp(file, {
			token: tokenResult.token,
			idTag,
			access,
			tokenReadOnly: tokenResult.accessLevel === 'read',
			refId,
			appConfig,
			guestName,
			params: mergedParams
		})
		if (appEl) return <>{appEl}</>

		// Fallback: show error if no app found
		return (
			<EmptyState
				fill
				className="auto-bg"
				color="warning"
				icon={<IcFileError />}
				title={t('Unsupported file type')}
				description={contentType}
			/>
		)
	}

	// Directory: browsable folder listing
	if (fileType === 'FLDR') {
		return (
			<SharedFolderView
				rootFile={file}
				token={tokenResult.token}
				idTag={idTag}
				accessLevel={access}
				refId={refId}
				appConfig={appConfig}
				guestName={guestName}
			/>
		)
	}

	// BLOB files: a registered viewer app first, else the inline viewer. Viewer apps are untrusted,
	// so only a token known to be read-scoped reaches them (the raw level: 'unknown' fails closed).
	const blobAppEl =
		tokenResult.accessLevel === 'read' &&
		renderSharedApp(file, {
			token: tokenResult.token,
			idTag,
			access: 'read',
			tokenReadOnly: true,
			refId,
			appConfig,
			guestName
		})
	if (blobAppEl) return <>{blobAppEl}</>
	return <BlobViewer file={file} token={tokenResult.token} idTag={idTag} />
}

// vim: ts=4
