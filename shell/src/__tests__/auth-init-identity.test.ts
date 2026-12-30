// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Which identity an `auth:init.res` hands an app, and whether it is flagged as
 * a real one.
 *
 * `authenticated` is what `buildPresenceUser` (libs/core/src/presence.ts) gates
 * publishing an idTag on: the shell hands a share-link guest the DOCUMENT
 * OWNER's tag, so an unflagged idTag would put the owner's name and face on
 * every visitor. The relayed-embed branch used to omit the key entirely, which
 * de-identified even the signed-in owner of an embedded document — and embeds
 * are initialised only there, so no later push corrects it.
 */

import { jest } from '@jest/globals'

import { initAuthHandlers } from '../message-bus/handlers/auth.js'

interface PendingRegistration {
	access?: 'read' | 'write'
	idTag?: string
	token?: string
	displayName?: string
	resId?: string
	relayed?: boolean
	embed?: boolean
	mode?: 'migrate'
	migrateForce?: boolean
}

interface EmbedToken {
	token?: string
	access?: 'read' | 'write'
	remint?: () => Promise<{ token: string; access: 'read' | 'write' }>
}

interface Response {
	type: string
	ok: boolean
	data?: Record<string, unknown>
	error?: string
}

interface BusOpts {
	pending?: Map<string, PendingRegistration>
	/** `null` for a visitor with no session. */
	authState?: { idTag?: string; tnId?: number; roles?: string[] } | null
	/** What `getApp()` reports — an initialised connection is what routes an
	 *  `_embed:` resId down the relayed-embed branch. */
	connection?: Record<string, unknown>
	/** The embed keys each host window holds open (`storeEmbedToken`). */
	embeds?: Map<Window, Map<string, EmbedToken>>
}

/** The source window `init()` sends from unless told otherwise. */
const HOST = {} as Window

function createBus({ pending = new Map(), authState, connection, embeds = new Map() }: BusOpts) {
	const responses: Response[] = []
	const getAccessTokenCalls: string[] = []
	const registered: Record<string, unknown>[] = []

	let handler: ((msg: unknown, source: unknown) => Promise<void>) | undefined

	const bus = {
		on(type: string, fn: (msg: unknown, source: unknown) => Promise<void>) {
			if (type === 'auth:init.req') handler = fn
		},
		getAppTracker: () => ({
			getApp: () => connection,
			getEmbedToken: (win: Window, key: string) => embeds.get(win)?.get(key),
			getPendingRegistration: (resId: string) => pending.get(resId),
			consumePendingRegistration: (resId: string) => {
				const entry = pending.get(resId)
				pending.delete(resId)
				return entry
			},
			registerApp: (info: Record<string, unknown>) => {
				registered.push(info)
				return { ...info, initialized: false }
			},
			markInitialized: () => {}
		}),
		getAuthState: () => authState ?? undefined,
		getThemeState: () => ({
			// Not `opaque`: that is also the app-side default
			theme: 'glass' as const,
			darkMode: false,
			neutral: 'lch(35 8 250)'
		}),
		getLanguage: () => 'en',
		getAccessToken: async (resId: string) => {
			getAccessTokenCalls.push(resId)
			return { token: 'minted-token', tokenLifetime: 300 }
		},
		sendResponse: (
			_win: unknown,
			type: string,
			_id: unknown,
			ok: boolean,
			data?: Record<string, unknown>,
			error?: string
		) => {
			responses.push({ type, ok, data, error })
		}
	}

	// biome-ignore lint/suspicious/noExplicitAny: the stub is a deliberate subset
	initAuthHandlers(bus as any)

	return {
		responses,
		getAccessTokenCalls,
		registered,
		removeEmbedToken(win: Window, key: string) {
			if (embeds.get(win)?.delete(key)) pending.delete(key)
		},
		async init(resId: string, appName = 'quillo', source: Window = HOST) {
			await handler?.({ id: 1, payload: { appName, resId } }, source)
		}
	}
}

const SIGNED_IN = { idTag: '@user.example.com', tnId: 1, roles: [] }

beforeEach(() => {
	Object.defineProperty(globalThis, 'navigator', {
		value: { onLine: true },
		writable: true,
		configurable: true
	})
	jest.spyOn(console, 'warn').mockImplementation(() => {})
	jest.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
	jest.restoreAllMocks()
})

describe('auth:init.res identity — relayed embed', () => {
	function embedBus(authState: BusOpts['authState']) {
		return createBus({
			pending: new Map([
				// What handlers/embed.ts sets: the embed CONTEXT, i.e. the
				// community/owner node, never the viewer's identity.
				['_embed:n1', { idTag: '@team.example.com', token: 'embed-token', access: 'read' }]
			]),
			authState,
			connection: { initialized: true },
			embeds: new Map([[HOST, new Map([['_embed:n1', {}]])]])
		})
	}

	// The iframe reloads with the same src when its DOM node moves (a canvas reorder)
	it('serves a reload of the same embed again', async () => {
		const bus = embedBus(SIGNED_IN)

		await bus.init('_embed:n1')
		await bus.init('_embed:n1')

		expect(bus.responses).toHaveLength(2)
		for (const res of bus.responses) {
			expect(res).toMatchObject({ ok: true, data: { token: 'embed-token' } })
		}
	})

	it('refuses an embed its host closed', async () => {
		const bus = embedBus(SIGNED_IN)

		bus.removeEmbedToken(HOST, '_embed:n1')
		await bus.init('_embed:n1')

		expect(bus.responses[0]).toMatchObject({
			ok: false,
			error: 'No pending registration for embed'
		})
	})

	it('refuses an app-opened embed key from a child initing directly', async () => {
		const pending = new Map([['_embed:n1', { token: 'embed-token', relayed: true }]])
		const bus = createBus({ pending, authState: SIGNED_IN })

		await bus.init('_embed:n1')

		expect(bus.responses[0]).toMatchObject({ ok: false, error: 'App not registered' })
		expect(bus.registered).toHaveLength(0)
		expect(pending.has('_embed:n1')).toBe(true)
	})

	it('re-mints a stale token on reload, for both entries', async () => {
		const now = Math.floor(Date.now() / 1000)
		const claims = btoa(JSON.stringify({ iat: now - 600, exp: now - 1 }))
		const pending = { token: `x.${claims}.y`, access: 'read' as const }
		const entry: EmbedToken = {
			token: pending.token,
			remint: async () => ({ token: 'fresh-token', access: 'read' })
		}
		const bus = createBus({
			pending: new Map([['_embed:n1', pending]]),
			authState: SIGNED_IN,
			connection: { initialized: true },
			embeds: new Map([[HOST, new Map([['_embed:n1', entry]])]])
		})

		await bus.init('_embed:n1')

		expect(bus.responses[0]).toMatchObject({ ok: true, data: { token: 'fresh-token' } })
		expect(pending.token).toBe('fresh-token')
		expect(entry.token).toBe('fresh-token')
	})

	it('does not re-mint a token without exp/iat', async () => {
		const remint = jest.fn(async () => ({ token: 'fresh-token', access: 'read' as const }))
		const bus = createBus({
			pending: new Map([['_embed:n1', { token: 'embed-token', access: 'read' as const }]]),
			authState: SIGNED_IN,
			connection: { initialized: true },
			embeds: new Map([[HOST, new Map([['_embed:n1', { token: 'embed-token', remint }]])]])
		})

		await bus.init('_embed:n1')

		expect(remint).not.toHaveBeenCalled()
		expect(bus.responses[0]).toMatchObject({ ok: true, data: { token: 'embed-token' } })
	})

	it('refuses the key from a window that did not open it', async () => {
		const bus = embedBus(SIGNED_IN)

		await bus.init('_embed:n1', 'quillo', {} as Window)

		expect(bus.responses[0]).toMatchObject({ ok: false })
	})

	it('flags a signed-in viewer and hands them their own idTag', async () => {
		const bus = embedBus(SIGNED_IN)

		await bus.init('_embed:n1')

		expect(bus.responses).toHaveLength(1)
		expect(bus.responses[0]).toMatchObject({ type: 'auth:init.res', ok: true })
		expect(bus.responses[0].data).toMatchObject({
			idTag: '@user.example.com',
			authenticated: true,
			token: 'embed-token'
		})
	})

	it('forwards the theme seed', async () => {
		const bus = embedBus(SIGNED_IN)

		await bus.init('_embed:n1')

		expect(bus.responses[0].data).toMatchObject({
			theme: 'glass',
			darkMode: false,
			neutral: 'lch(35 8 250)'
		})
	})

	it('always sends the key, so an app cannot read a missing flag as false', async () => {
		const bus = embedBus(SIGNED_IN)

		await bus.init('_embed:n1')

		// `toMatchObject` above passes on an absent key holding `undefined`; the
		// regression this locks is exactly an omitted key.
		expect(Object.keys(bus.responses[0].data ?? {})).toContain('authenticated')
	})

	it('leaves a visitor with no session on the context tag, unflagged', async () => {
		const bus = embedBus(null)

		await bus.init('_embed:n1')

		expect(bus.responses[0].data).toMatchObject({
			idTag: '@team.example.com',
			authenticated: false
		})
	})
})

/**
 * A shell-hosted embed — a feed card or a site island — is not nested inside another
 * app, so it registers here rather than down the relayed branch above. Its pending
 * entry is keyed by the `_embed:<nonce>` handshake key but carries the real document
 * in `resId`, and that attested value is what the connection must record: the token
 * has to mint against the document, while `connection.embed` is the only thing left
 * that tells the editor-only handlers (doc:info, doc:rename, share, feed:post) that
 * this is an inline preview.
 */
describe('auth:init.res — the embed flag', () => {
	it('takes the attested pending resId over the app’s own claim, and flags it', async () => {
		const bus = createBus({
			pending: new Map([
				[
					'_embed:n1',
					{
						resId: '@team.example.com:f1~abc',
						idTag: '@team.example.com',
						token: 'embed-token',
						embed: true,
						access: 'read' as const
					}
				]
			]),
			authState: SIGNED_IN
		})

		await bus.init('_embed:n1')

		expect(bus.responses[0]).toMatchObject({ type: 'auth:init.res', ok: true })
		expect(bus.registered[0]).toMatchObject({
			resId: '@team.example.com:f1~abc',
			embed: true,
			access: 'read'
		})
	})

	it('leaves a normal container mount unflagged', async () => {
		const bus = createBus({
			pending: new Map([['@user.example.com:file-a', { access: 'write' as const }]]),
			authState: SIGNED_IN
		})

		await bus.init('@user.example.com:file-a')

		expect(bus.registered[0]).toMatchObject({
			resId: '@user.example.com:file-a',
			embed: false
		})
		// This branch builds its reply apart from the relayed one
		expect(bus.responses[0].data).toMatchObject({ theme: 'glass' })
	})
})

describe('auth:init.res identity — normal mount', () => {
	it('flags a signed-in user', async () => {
		const bus = createBus({
			pending: new Map([['@user.example.com:file-a', { access: 'write' }]]),
			authState: SIGNED_IN
		})

		await bus.init('@user.example.com:file-a')

		expect(bus.responses[0].data).toMatchObject({ authenticated: true })
	})

	/**
	 * `shell/src/apps/index.tsx` records the connection's idTag as
	 * `currentAuth?.idTag || currentContextIdTag` while auth is still resolving,
	 * so it can hold the OWNER's tag. An `auth:init.req` landing after auth
	 * resolves but before `initApp` corrects the connection must not hand that
	 * stale tag over flagged as a real identity, or a guest impersonates the owner.
	 */
	it('prefers the signed-in identity over a stale connection tag', async () => {
		const bus = createBus({
			pending: new Map([['@owner.example.com:file-a', { access: 'write' }]]),
			authState: SIGNED_IN,
			connection: { idTag: '@owner.example.com', access: 'write' }
		})

		await bus.init('@owner.example.com:file-a')

		expect(bus.responses[0].data).toMatchObject({
			idTag: '@user.example.com',
			authenticated: true
		})
	})

	it('does not flag a share-link guest carrying the owner tag', async () => {
		const bus = createBus({
			pending: new Map([
				['@owner.example.com:file-a', { access: 'read', token: 'share-token' }]
			]),
			authState: null
		})

		await bus.init('@owner.example.com:file-a')

		expect(bus.responses[0].data).toMatchObject({
			// Derived from the resId — the owner's tag, not an identity.
			idTag: '@owner.example.com',
			authenticated: false
		})
	})

	/**
	 * A shell-mounted embed (`shell/src/shell-embed.ts`) has no connection yet and
	 * no pre-provided token: it keys its pending entry by an `_embed:<nonce>`
	 * handshake key and carries the document in `resId`. Minting against the key
	 * would ask for a proxy token for an owner tag of `_embed` — a 400.
	 */
	it('mints against the pending resId, not the _embed handshake key', async () => {
		const bus = createBus({
			pending: new Map([
				[
					'_embed:shell-1',
					{
						resId: 'home.w9.hu:BcY5',
						idTag: 'home.w9.hu',
						embed: true,
						access: 'read' as const
					}
				]
			]),
			authState: SIGNED_IN
		})

		await bus.init('_embed:shell-1')

		expect(bus.getAccessTokenCalls).toEqual(['home.w9.hu:BcY5'])
		expect(bus.responses[0].data).toMatchObject({ token: 'minted-token' })
	})

	it('forwards migrateForce of a shell-mounted embed', async () => {
		const bus = createBus({
			pending: new Map<string, PendingRegistration>([
				[
					'_embed:shell-1',
					{ resId: 'home.w9.hu:BcY5', embed: true, mode: 'migrate', migrateForce: true }
				]
			]),
			authState: SIGNED_IN
		})

		await bus.init('_embed:shell-1')

		expect(bus.responses[0].data).toMatchObject({ mode: 'migrate', migrateForce: true })
	})
})

// vim: ts=4
