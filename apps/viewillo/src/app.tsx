// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	createApiClient,
	effectiveContentType,
	getFileUrl,
	isGenericType,
	MAX_FILE_PREVIEW_BYTES,
	MIME_DOCX,
	MIME_XLSX,
	readCapped
} from '@cloudillo/core'
import { EmptyState, LoadingSpinner, useCloudillo } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import '@symbion/opalui'
import '@symbion/opalui/themes/opaque.css'
import '@symbion/opalui/themes/glass.css'
import '@cloudillo/fonts/fonts.css'
import '@cloudillo/react/components.css'
import './style.css'

import { DocxView } from './render/docx.js'
import { MarkdownView } from './render/markdown.js'
import { XlsxView } from './render/xlsx.js'
import { sniffType } from './sniff.js'

type Loaded =
	| { status: 'loading' }
	| { status: 'error'; message: string }
	| { status: 'tooLarge' }
	| { status: 'ready'; mime: string; data: ArrayBuffer }

/** Picks the renderer for a content type (parameters already stripped). */
function Preview({ mime, data }: { mime: string; data: ArrayBuffer }) {
	const { t } = useTranslation()
	switch (mime) {
		case 'text/markdown':
			return <MarkdownView text={new TextDecoder('utf-8').decode(data)} />
		case MIME_DOCX:
			return <DocxView data={data} />
		case MIME_XLSX:
			return <XlsxView data={data} />
		default:
			return <EmptyState fill title={t('This file type cannot be previewed')} />
	}
}

export function ViewilloApp() {
	const { t } = useTranslation()
	// Untrusted content must never render on the real API origin (a direct visit, or a backend
	// without the `CSP: sandbox` header): only an opaque sandbox gives origin 'null'.
	if (self.origin !== 'null') {
		return <EmptyState fill color="error" title={t('Open this file from Cloudillo')} />
	}
	return <Viewer />
}

function Viewer() {
	const { t } = useTranslation()
	const { token, ownerTag, fileId } = useCloudillo('viewillo')
	const [state, setState] = React.useState<Loaded>({ status: 'loading' })
	// The token rotates; a renewal must not refetch the file, so it is read through a ref.
	const tokenRef = React.useRef(token)
	tokenRef.current = token
	const hasToken = !!token
	// Likewise a language change must not re-download the file.
	const tRef = React.useRef(t)
	tRef.current = t

	React.useEffect(() => {
		if (!hasToken) return
		const url = fileId && getFileUrl(ownerTag, fileId)
		if (!fileId || !url) {
			setState({ status: 'error', message: tRef.current('Invalid file reference') })
			return
		}
		const ctrl = new AbortController()
		setState({ status: 'loading' })
		;(async () => {
			try {
				// The opaque-origin frame is not under the shell's service worker: send auth ourselves.
				const headers = { Authorization: `Bearer ${tokenRef.current}` }
				// Older nodes and cached responses serve non-media blobs as octet-stream, so the
				// stored type comes from the metadata; the response header is the fallback.
				// The client takes no signal: an aborted run just ignores the result.
				const metaP = createApiClient({ idTag: ownerTag, authToken: tokenRef.current })
					.files.getMetadata(fileId)
					.catch(() => undefined)
				const res = await fetch(url, { headers, signal: ctrl.signal })
				if (!res.ok) throw new Error(`HTTP ${res.status}`)
				if (Number(res.headers.get('Content-Length') ?? 0) > MAX_FILE_PREVIEW_BYTES) {
					ctrl.abort()
					setState({ status: 'tooLarge' })
					return
				}
				const { bytes, truncated } = await readCapped(res, MAX_FILE_PREVIEW_BYTES)
				if (truncated) {
					setState({ status: 'tooLarge' })
					return
				}
				const data = bytes.buffer
				const meta = await metaP
				const stored = effectiveContentType(
					(meta?.contentType || res.headers.get('Content-Type') || '')
						.split(';')[0]
						.trim()
						.toLowerCase(),
					meta?.fileName
				)
				// Failed metadata leaves no name to go by: tell the routed types apart by content
				const mime = (isGenericType(stored) && sniffType(bytes)) || stored
				if (ctrl.signal.aborted) return
				setState({ status: 'ready', mime, data })
			} catch (err) {
				if (ctrl.signal.aborted) return
				setState({ status: 'error', message: (err as Error).message })
			}
		})()
		return () => ctrl.abort()
	}, [ownerTag, fileId, hasToken])

	return (
		<div className="viewillo-app c-vbox w-100 h-100">
			{state.status === 'loading' && <LoadingSpinner fill label={t('Loading file…')} />}
			{state.status === 'error' && (
				<EmptyState
					fill
					color="error"
					title={t('Failed to load file')}
					description={state.message}
				/>
			)}
			{state.status === 'tooLarge' && (
				<EmptyState
					fill
					title={t('This file is too large to preview')}
					description={t('Download the file to open it.')}
				/>
			)}
			{state.status === 'ready' && <Preview mime={state.mime} data={state.data} />}
		</div>
	)
}

// vim: ts=4
