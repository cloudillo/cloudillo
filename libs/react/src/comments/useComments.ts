// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getMetaDbId, type SyncSource } from '@cloudillo/core'
import { increment, RtdbClient } from '@cloudillo/rtdb'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { Comment, CommentThread, StoredComment, StoredThread } from './types.js'
import { commentFromStored, threadFromStored } from './types.js'

const ID_CHARS = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'

function shortId(length = 10): string {
	const arr = crypto.getRandomValues(new Uint8Array(length))
	return Array.from(arr, (b) => ID_CHARS[b % 62]).join('')
}

export interface UseCommentsOptions {
	fileId: string
	serverUrl: string
	getToken: () => string | undefined
	/**
	 * Renew the token after the server rejects it (RTDB close code 4401).
	 * Without it an expired token permanently kills the comments socket.
	 */
	refreshToken?: () => Promise<string | undefined>
	idTag?: string
	displayName?: string
	access: 'read' | 'comment' | 'write'
}

/** Allow-list: a level this bundle does not know never grants commenting. */
function canComment(access: string): boolean {
	return access === 'comment' || access === 'write'
}

export interface UseCommentsReturn {
	connected: boolean
	/** Whether the comments are saved. Absent until the client has connected. */
	sync: SyncSource | undefined
	subscribeThreads: (scope: string, callback: (threads: CommentThread[]) => void) => () => void
	subscribeComments: (threadId: string, callback: (comments: Comment[]) => void) => () => void
	createThread: (
		scope: string,
		anchor: string,
		text: string
	) => Promise<{ threadId: string; commentId: string }>
	addComment: (threadId: string, text: string) => Promise<string>
	editComment: (commentId: string, text: string) => Promise<void>
	deleteComment: (commentId: string, threadId: string) => Promise<void>
	setThreadStatus: (threadId: string, status: 'open' | 'resolved') => Promise<void>
}

export function useComments(options: UseCommentsOptions): UseCommentsReturn {
	const { fileId, serverUrl, getToken, refreshToken, idTag, displayName, access } = options
	/** The current connection, from the start of its connect; `ready` settles with that */
	const connRef = useRef<{ client: RtdbClient; ready: Promise<RtdbClient> } | null>(null)
	const getTokenRef = useRef(getToken)
	getTokenRef.current = getToken
	const refreshTokenRef = useRef(refreshToken)
	refreshTokenRef.current = refreshToken
	const [sync, setSync] = useState<SyncSource | undefined>()

	// Lazy connection: connect on first use
	const ensureClient = useCallback(async (): Promise<RtdbClient> => {
		if (!fileId) throw new Error('fileId not ready')
		// An empty serverUrl means the caller's identity has not arrived yet (see getDocWsUrl).
		// Connecting anyway builds a client pointed at nothing; the effect below reconnects once
		// the real URL lands, so refusing here costs nothing.
		if (!serverUrl) throw new Error('serverUrl not ready')
		if (connRef.current) return connRef.current.ready

		const client = new RtdbClient({
			dbId: getMetaDbId(fileId),
			auth: {
				getToken: () => getTokenRef.current(),
				// Unconditional: the client is built once, so a conditional spread would miss a
				// refresher supplied on a later render. With none, a 4401 burns
				// MAX_TOKEN_REFRESH_ATTEMPTS on no-op refreshes before the subscriptions fail.
				refreshToken: () => refreshTokenRef.current?.() ?? Promise.resolve(undefined)
			},
			serverUrl,
			options: {
				enableCache: true,
				reconnect: true,
				reconnectDelay: 1000,
				maxReconnectDelay: 30000
			}
		})
		const isCurrent = () => connRef.current?.client === client

		const ready = (async () => {
			try {
				await client.connect()
				await client.createIndex('t', 'sc')
				await client.createIndex('c', 't')
				// The cleanup below came in between
				if (!isCurrent()) throw new Error('Comments closed')
			} catch (err) {
				// Dropped here: it would go on reconnecting
				if (isCurrent()) connRef.current = null
				client.disconnect().catch(console.error)
				throw err
			}

			setSync(client)
			return client
		})()

		connRef.current = { client, ready }
		return ready
	}, [fileId, serverUrl])

	// Cleanup on unmount or connection param change
	useEffect(() => {
		return () => {
			// Also while it is still connecting: that then rejects `ready`
			connRef.current?.client.disconnect().catch(console.error)
			connRef.current = null
			setSync(undefined)
		}
	}, [fileId, serverUrl])

	const subscribeThreads = useCallback(
		(scope: string, callback: (threads: CommentThread[]) => void): (() => void) => {
			let unsubscribe: (() => void) | undefined
			let cancelled = false

			ensureClient()
				.then((client) => {
					if (cancelled) return

					unsubscribe = client
						.collection<StoredThread>('t')
						.where('sc', '==', scope)
						.orderBy('ua', 'desc')
						.onSnapshot((snapshot) => {
							const threads: CommentThread[] = []
							snapshot.forEach((doc) => {
								const data = doc.data()
								if (data) threads.push(threadFromStored(doc.id, data))
							})
							callback(threads)
						})
				})
				.catch((err) => {
					if (!cancelled) console.error(err)
				})

			return () => {
				cancelled = true
				unsubscribe?.()
			}
		},
		[ensureClient]
	)

	const subscribeComments = useCallback(
		(threadId: string, callback: (comments: Comment[]) => void): (() => void) => {
			let unsubscribe: (() => void) | undefined
			let cancelled = false

			ensureClient()
				.then((client) => {
					if (cancelled) return

					unsubscribe = client
						.collection<StoredComment>('c')
						.where('t', '==', threadId)
						.onSnapshot((snapshot) => {
							const comments: Comment[] = []
							snapshot.forEach((doc) => {
								const data = doc.data()
								if (data) comments.push(commentFromStored(doc.id, data))
							})
							comments.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
							callback(comments)
						})
				})
				.catch((err) => {
					if (!cancelled) console.error(err)
				})

			return () => {
				cancelled = true
				unsubscribe?.()
			}
		},
		[ensureClient]
	)

	const createThread = useCallback(
		async (scope: string, anchor: string, text: string) => {
			if (!canComment(access)) throw new Error('Comment access required')

			const client = await ensureClient()
			const now = new Date().toISOString()
			const threadId = shortId()
			const commentId = shortId()

			const batch = client.batch()
			batch.set(client.ref<StoredThread>(`t/${threadId}`), {
				sc: scope,
				an: anchor,
				st: 'O',
				cc: 1,
				tx: text.length > 120 ? text.slice(0, 120) + '...' : text,
				ca: now,
				ua: now,
				cb: idTag || 'anonymous',
				cn: displayName
			})
			batch.set(client.ref<StoredComment>(`c/${commentId}`), {
				t: threadId,
				tx: text,
				ca: now,
				cb: idTag || 'anonymous',
				cn: displayName
			})
			await batch.commit()

			return { threadId, commentId }
		},
		[access, ensureClient, idTag, displayName]
	)

	const addComment = useCallback(
		async (threadId: string, text: string): Promise<string> => {
			if (!canComment(access)) throw new Error('Comment access required')

			const client = await ensureClient()
			const now = new Date().toISOString()
			const commentId = shortId()

			const batch = client.batch()
			batch.set(client.ref<StoredComment>(`c/${commentId}`), {
				t: threadId,
				tx: text,
				ca: now,
				cb: idTag || 'anonymous',
				cn: displayName
			})
			// Update thread's updatedAt and increment comment count
			batch.update(client.ref<StoredThread>(`t/${threadId}`), {
				ua: now,
				cc: increment()
			})
			await batch.commit()

			return commentId
		},
		[access, ensureClient, idTag, displayName]
	)

	const editComment = useCallback(
		async (commentId: string, text: string): Promise<void> => {
			if (!canComment(access)) throw new Error('Comment access required')

			const client = await ensureClient()
			const now = new Date().toISOString()

			await client.ref<Partial<StoredComment>>(`c/${commentId}`).update({
				tx: text,
				ua: now,
				ed: true
			})
		},
		[access, ensureClient]
	)

	const deleteComment = useCallback(
		async (commentId: string, threadId: string): Promise<void> => {
			if (!canComment(access)) throw new Error('Comment access required')

			const client = await ensureClient()
			const now = new Date().toISOString()

			const batch = client.batch()
			batch.update(client.ref<Partial<StoredComment>>(`c/${commentId}`), {
				dl: true,
				tx: '',
				ua: now
			})
			batch.update(client.ref<StoredThread>(`t/${threadId}`), {
				ua: now,
				cc: increment(-1)
			})
			await batch.commit()
		},
		[access, ensureClient]
	)

	const setThreadStatus = useCallback(
		async (threadId: string, status: 'open' | 'resolved'): Promise<void> => {
			if (!canComment(access)) throw new Error('Comment access required')

			const client = await ensureClient()
			const now = new Date().toISOString()

			await client.ref<Partial<StoredThread>>(`t/${threadId}`).update({
				st: status === 'resolved' ? 'R' : 'O',
				ua: now
			})
		},
		[access, ensureClient]
	)

	return {
		connected: sync !== undefined,
		sync,
		subscribeThreads,
		subscribeComments,
		createThread,
		addComment,
		editComment,
		deleteComment,
		setThreadStatus
	}
}

// vim: ts=4
