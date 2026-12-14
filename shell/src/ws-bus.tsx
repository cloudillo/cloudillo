// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { delay, getMessageBusUrl } from '@cloudillo/core'
import { useAuth } from '@cloudillo/react'
import { atom, useAtom, useSetAtom } from 'jotai'
import React from 'react'

import { handleFileIdGenerated } from './services/file-id-resolver.js'

let ws: WebSocket | undefined
const connSendBuf: string[] = []

/** A `/ws/bus` frame: `{id, type, data}`; `type` is camelCase (`action`, `fileIdGenerated`, …). */
export interface WsBusMsg {
	id?: string
	type: string
	data?: unknown
}

export interface WsBusState {
	connected: boolean
}

const wsBusAtom = atom<WsBusState>({ connected: false })

export function useWsBusState() {
	return useAtom(wsBusAtom)
}

/** Bumped on every successful reconnect of `/ws/bus` (not the first connect), to refetch state. */
export const wsReconnectAtom = atom(0)

// Listeners run synchronously from the socket handler: React state would merge same-render frames
// No replay on purpose: subscribers registered in the first commit precede any frame; late mounts
// must load state, not replay a stale frame.
const listeners = new Set<(msg: WsBusMsg) => void>()

interface UseWsBusOpts {
	types?: string[]
}
export function useWsBus(opts: UseWsBusOpts, cb: (msg: WsBusMsg) => void) {
	const latest = React.useRef({ opts, cb })
	React.useEffect(() => {
		latest.current = { opts, cb }
	})

	React.useEffect(function wsBusListen() {
		function listener(msg: WsBusMsg) {
			const { opts, cb } = latest.current
			if (opts.types && !opts.types.includes(msg.type)) return
			cb(msg)
		}
		listeners.add(listener)
		return () => {
			listeners.delete(listener)
		}
	}, [])
}

export function send(msg: unknown): void {
	const sm = JSON.stringify(msg)
	if (ws?.readyState === WebSocket.OPEN) {
		ws.send(sm)
	} else {
		connSendBuf.push(sm)
	}
}

export function WsBusRoot({ children }: { children: React.ReactNode }) {
	const [auth] = useAuth()
	const [_wsBus, setWsBus] = useWsBusState()
	const wsRef = React.useRef<WebSocket | undefined>(undefined)
	const [reconnectNonce, setReconnectNonce] = React.useState(0)
	const attemptRef = React.useRef(0)
	const bumpReconnect = useSetAtom(wsReconnectAtom)
	// idTag the socket last opened for: a later open for the same idTag is a reconnect
	const openedForRef = React.useRef<string | undefined>(undefined)

	// The init effect deliberately ignores token rotations (see its dep array), with
	// one exception: a socket the server closed as unauthenticated, which the backoff
	// loop does not retry. `rejectedTokenRef` holds the refused token;
	// `latestTokenRef` is the newest the page holds, for the race where the close
	// arrives after the rotation.
	const rejectedTokenRef = React.useRef<string | undefined>(undefined)
	const latestTokenRef = React.useRef<string | undefined>(auth?.token)

	React.useEffect(() => {
		latestTokenRef.current = auth?.token
	})

	React.useEffect(
		function retryAfterTokenRotation() {
			const rejected = rejectedTokenRef.current
			if (!rejected || !auth?.token || auth.token === rejected) return
			rejectedTokenRef.current = undefined
			setReconnectNonce((n) => n + 1)
		},
		[auth?.token]
	)

	React.useEffect(
		function init() {
			if (!auth?.idTag || !auth.token) {
				// Close existing connection if auth becomes invalid
				if (wsRef.current) {
					wsRef.current.close()
					wsRef.current = undefined
					ws = undefined
				}
				setWsBus((prev) => ({ ...prev, connected: false }))
				return
			}
			const connectedToken = auth.token
			const idTag = auth.idTag

			// Close existing connection before creating a new one
			if (wsRef.current) {
				wsRef.current.close()
				wsRef.current = undefined
				ws = undefined
			}

			const newWs = new WebSocket(getMessageBusUrl(auth.idTag, auth.token))
			wsRef.current = newWs
			ws = newWs

			newWs.onopen = function open() {
				attemptRef.current = 0
				rejectedTokenRef.current = undefined
				for (const sm of connSendBuf) {
					newWs.send(sm)
				}
				connSendBuf.length = 0
				setWsBus((prev) => ({ ...prev, connected: true }))
				if (openedForRef.current === idTag) bumpReconnect((n) => n + 1)
				openedForRef.current = idTag
			}

			newWs.onclose = async function close(event) {
				console.warn('[WsBus] disconnected', event.code, event.reason)
				// Only reconnect if this is still the current WebSocket
				if (wsRef.current !== newWs) return

				// Don't reconnect on auth errors (1008 Policy Violation or 4xxx custom codes)
				// WebSocket close codes: 1008 = Policy Violation (auth failure)
				// 4000-4999 = Application-specific codes (often used for auth errors)
				if (event.code === 1008 || (event.code >= 4000 && event.code < 5000)) {
					console.warn('[WsBus] closed due to auth error')
					setWsBus((prev) => ({ ...prev, connected: false }))
					wsRef.current = undefined
					ws = undefined
					if (latestTokenRef.current && latestTokenRef.current !== connectedToken) {
						// A newer token landed while this close was in flight —
						// retry now.
						setReconnectNonce((n) => n + 1)
					} else {
						// Wait for a rotation; retrying the refused token would
						// just fail again.
						rejectedTokenRef.current = connectedToken
					}
					return
				}
				setWsBus((prev) => ({ ...prev, connected: false }))
				const backoff = Math.min(30_000, 1_000 * 2 ** attemptRef.current)
				attemptRef.current += 1
				await delay(backoff)
				// Re-check if still current before reconnecting
				if (wsRef.current === newWs) {
					wsRef.current = undefined
					ws = undefined
					setReconnectNonce((n) => n + 1)
				}
			}

			newWs.onmessage = function incoming(msg) {
				const j = JSON.parse(msg.data)
				switch (j.type) {
					case 'debug':
						console.log('[WsBus] debug', j)
						break
					case 'fileIdGenerated':
						if (j.data?.tempId && j.data?.contentId) {
							handleFileIdGenerated(j.data.tempId, j.data.contentId)
						}
						break
				}
				for (const listener of listeners) {
					try {
						listener(j)
					} catch (err) {
						console.error('[WsBus] listener failed', j.type, err)
					}
				}
			}

			// Cleanup: close WebSocket when effect re-runs or component unmounts
			return () => {
				if (wsRef.current === newWs) {
					newWs.close()
					wsRef.current = undefined
					ws = undefined
				}
			}
		},
		// Deliberately NOT `[auth, ...]`: the backend authenticates this socket
		// once, at connect time, so a token rotation is no reason to tear it
		// down — and doing so drops whatever is sitting in `connSendBuf`.
		[auth?.idTag, reconnectNonce]
	)

	return <>{children}</>
}

// vim: ts=4
