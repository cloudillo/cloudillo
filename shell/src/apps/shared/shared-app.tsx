// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { effectiveContentType, type FileView } from '@cloudillo/core'
import { LoadingSpinner } from '@cloudillo/react'
import * as React from 'react'

import { resolveAppId } from '../../app-name.js'
import { blobViewerAppId, isFlaggedUntrusted } from '../../app-trust.js'
import type { AppConfigState } from '../../utils.js'
import { MicrofrontendContainer } from '../index.js'
import { MediaViewer } from '../viewer/MediaViewer.js'
import { useInstalledToken } from './useInstalledToken.js'

/**
 * Options for opening a shared document in its microfrontend app.
 */
export interface RenderSharedAppOpts {
	token: string
	idTag: string
	access: 'read' | 'comment' | 'write'
	/** The token is known to be read-scoped (required for an untrusted app to receive it) */
	tokenReadOnly?: boolean
	refId?: string
	appConfig: AppConfigState | undefined
	guestName?: string
	params?: string
}

/**
 * Open a CRDT/RTDB document in its microfrontend app using a scoped guest token.
 *
 * Returns the container element, or `null` when no app is registered for the
 * file's content type (caller should render an "unsupported" fallback).
 * Shared by the top-level shared view and the folder browser so both open
 * documents identically.
 */
export function renderSharedApp(file: FileView, opts: RenderSharedAppOpts): React.ReactNode | null {
	const { token, idTag, access, tokenReadOnly, refId, appConfig, guestName, params } = opts
	const fileType = file.fileType || 'BLOB'
	// A BLOB opens only in a flagged-untrusted viewer app (see `blobViewerAppId`); a CRDT/RTDB
	// document never does (the viewer would get a share token of unknown scope for it)
	const crdtId = appConfig && resolveAppId(file.contentType, appConfig.mime)
	const appId =
		fileType === 'CRDT' || fileType === 'RTDB'
			? crdtId && !isFlaggedUntrusted(crdtId)
				? crdtId
				: undefined
			: blobViewerAppId(effectiveContentType(file.contentType, file.fileName), appConfig)
	if (!appId) return null
	const app = appConfig?.apps.find((a) => a.id === appId)
	if (!app) return null

	const resId = `${idTag}:${file.contentId}`
	return (
		<MicrofrontendContainer
			className="w-100 h-100"
			app={app.id}
			resId={resId}
			appUrl={app.url}
			access={access}
			token={token}
			tokenReadOnly={tokenReadOnly}
			refId={refId}
			guestName={guestName}
			params={params}
		/>
	)
}

interface BlobViewerProps {
	file: FileView
	token: string
	idTag: string
	/** Back action — returns to the previous view (folder listing or history). */
	onBack?: () => void
}

/**
 * BlobViewer displays BLOB files (images, videos, PDFs) using the same
 * full-viewport MediaViewer as the Files app, with a scoped guest token so
 * logged-out guests can fetch the content.
 */
export function BlobViewer({ file, token, idTag, onBack }: BlobViewerProps) {
	// Install the scoped token into the SW so it attaches it as an Authorization
	// header on MediaViewer's header-less media GETs — keeping it out of URLs.
	// Normally the token is fed to the SW only and MediaViewer renders token-less
	// URLs; gate the viewer until the SW holds the token to avoid the first-paint
	// race. If the install fails (useUrlToken), pass the token to MediaViewer so
	// it embeds it in the media URLs instead of 401-ing.
	const { ready: tokenReady, useUrlToken } = useInstalledToken(token)
	if (!tokenReady) {
		return <LoadingSpinner fill size="lg" className="auto-bg" />
	}

	return (
		<MediaViewer
			file={file}
			idTag={idTag}
			token={useUrlToken ? token : undefined}
			onBack={
				onBack ??
				(() => {
					if (window.history.length > 1) window.history.back()
				})
			}
		/>
	)
}

// vim: ts=4
