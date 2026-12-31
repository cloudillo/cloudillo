// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Renders a sandboxed iframe for an embedded document and manages the embed relay.
 */

import {
	appSandbox,
	type EmbedRelayHandle,
	type EmbedUnsavedNotify,
	type EmbedViewLayoutPayload,
	type EmbedViewReportPayload,
	getAppBus,
	setupEmbedRelay
} from '@cloudillo/core'
import * as React from 'react'

export interface DocumentEmbedIframeProps {
	src: string
	/** From the shell's `embed:open.res` (`useDocumentEmbed().trusted`); picks `appSandbox()` */
	trusted?: boolean
	className?: string
	active?: boolean
	/** Lets the embed present fullscreen from its own click */
	allowFullscreen?: boolean
	/** The iframe document loaded; the app inside may still be booting */
	onLoad?: () => void
	/** The embedded app asked to leave interact mode (`embed:view.exit`, i.e. Esc) */
	onExit?: () => void
	/** The embedded app reported a loading stage (`app:ready.notify`). */
	onAppReady?: (stage?: string) => void
	/** The embedded app reported a fatal error (`app:error.notify`), e.g. 4403 = access denied. */
	onAppError?: (code: number, message?: string) => void
	/** The embedded app reported its view (`embed:view.report`). */
	onViewReport?: (report: EmbedViewReportPayload) => void
}

export interface DocumentEmbedIframeRef {
	/** Send the host layout to the embedded app (`embed:view.layout`) */
	sendLayout: (layout: EmbedViewLayoutPayload) => void
	/** Ask the embedded app to show a view (`embed:view.set`) */
	sendViewSet: (nav?: string) => void
	/** Move keyboard focus into the embedded app */
	focus: () => void
}

export const DocumentEmbedIframe = React.memo(
	React.forwardRef<DocumentEmbedIframeRef, DocumentEmbedIframeProps>(function DocumentEmbedIframe(
		{
			src,
			trusted,
			className,
			active,
			allowFullscreen = false,
			onLoad,
			onExit,
			onAppReady,
			onAppError,
			onViewReport
		},
		ref
	) {
		const iframeRef = React.useRef<HTMLIFrameElement | null>(null)
		const relayRef = React.useRef<EmbedRelayHandle | null>(null)
		const cleanupRef = React.useRef<(() => void) | null>(null)
		// Kept in refs: `setIframeRef` is a `useCallback([])`.
		const onAppReadyRef = React.useRef(onAppReady)
		onAppReadyRef.current = onAppReady
		const onAppErrorRef = React.useRef(onAppError)
		onAppErrorRef.current = onAppError
		const onViewReportRef = React.useRef(onViewReport)
		onViewReportRef.current = onViewReport
		const onExitRef = React.useRef(onExit)
		onExitRef.current = onExit
		// Was active since `src` was loaded: before that it cannot hold edits of the user
		const usedRef = React.useRef(false)
		// The embed reports only changes, so a report from before the activation counts after it
		const unsavedRef = React.useRef(false)

		React.useImperativeHandle(
			ref,
			() => ({
				sendLayout: (layout: EmbedViewLayoutPayload) => {
					relayRef.current?.sendToChild('embed:view.layout', layout)
				},
				sendViewSet: (nav?: string) => {
					relayRef.current?.sendToChild('embed:view.set', { nav })
				},
				focus: () => iframeRef.current?.focus()
			}),
			[]
		)

		// Set up embed relay when iframe mounts
		const setIframeRef = React.useCallback((el: HTMLIFrameElement | null) => {
			// Clean up previous relay
			if (cleanupRef.current) {
				cleanupRef.current()
				cleanupRef.current = null
				relayRef.current = null
			}

			iframeRef.current = el

			if (el) {
				const relay = setupEmbedRelay(el, {
					onChildNotification: (type, payload) => {
						if (type === 'app:ready.notify') {
							onAppReadyRef.current?.(
								(payload as { stage?: string } | undefined)?.stage
							)
							return
						}
						if (type === 'app:error.notify') {
							const p = payload as { code?: unknown; message?: unknown } | undefined
							if (typeof p?.code === 'number') {
								onAppErrorRef.current?.(
									p.code,
									typeof p.message === 'string' ? p.message : undefined
								)
							}
							return
						}
						if (type === 'embed:view.exit') {
							onExitRef.current?.()
							return
						}
						if (type === 'embed:unsaved.notify') {
							const { unsaved } = payload as EmbedUnsavedNotify['payload']
							unsavedRef.current = unsaved
							if (!unsaved || usedRef.current) {
								getAppBus().setUnsaved(iframeRef, unsaved)
							}
							return
						}
						if (type === 'embed:view.report' && payload) {
							onViewReportRef.current?.(payload as EmbedViewReportPayload)
						}
					}
				})
				relayRef.current = relay
				cleanupRef.current = () => {
					relay.cleanup()
					unsavedRef.current = false
					getAppBus().setUnsaved(iframeRef, false)
				}
			}
		}, [])

		// Clean up on unmount
		React.useEffect(() => {
			return () => {
				if (cleanupRef.current) {
					cleanupRef.current()
					cleanupRef.current = null
					relayRef.current = null
				}
			}
		}, [])

		// Another `src` unloads the document that reported
		React.useEffect(
			() => () => {
				usedRef.current = false
				unsavedRef.current = false
				getAppBus().setUnsaved(iframeRef, false)
			},
			[src]
		)
		// On `src` too: the cleanup above runs first
		React.useEffect(() => {
			if (!active) return
			usedRef.current = true
			getAppBus().setUnsaved(iframeRef, unsavedRef.current)
		}, [active, src])

		return (
			<iframe
				ref={setIframeRef}
				src={src}
				className={className}
				sandbox={appSandbox(!!trusted)}
				allow={allowFullscreen ? 'fullscreen' : undefined}
				allowFullScreen={allowFullscreen}
				loading="lazy"
				// Inactive: the embed's container is its single tab stop
				tabIndex={active ? undefined : -1}
				style={{ pointerEvents: active ? 'auto' : 'none' }}
				onLoad={() => {
					// A reload of the frame dropped the edits too
					unsavedRef.current = false
					getAppBus().setUnsaved(iframeRef, false)
					onLoad?.()
				}}
			/>
		)
	})
)

// vim: ts=4
