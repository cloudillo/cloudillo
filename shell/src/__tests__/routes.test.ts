// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	appPath,
	CTX_MATCH,
	CTX_SECTION_MATCH,
	communityCreatePath,
	contextPath,
	ctxBase,
	encodeSegment,
	feedPath,
	filesPath,
	HOME_BASE,
	idpPath,
	isBootstrapPath,
	isContextSegment,
	loginPath,
	matchAppRoute,
	messagesPath,
	profilePath,
	rebase,
	roomsPath,
	safeNextPath,
	scopePath,
	sectionMatch,
	settingsPath,
	siteAdminPath,
	switchPath,
	viewPath
} from '../routes.js'

const HOME = 'home.tld'
const COMM = ctxBase('comm.tld', HOME)

// The grammar is `/<context>/<section>[/tail]`, the context being `~` at home and
// `@<idTag>` for a community.
describe('builders', () => {
	it('builds app routes', () => {
		expect(appPath(HOME_BASE, 'quillo')).toBe('/~/app/quillo')
		expect(appPath(HOME_BASE, 'quillo', 'bob.org:abc')).toBe('/~/app/quillo/bob.org:abc')
		expect(appPath(COMM, 'quillo', 'bob.org:abc')).toBe('/@comm.tld/app/quillo/bob.org:abc')
	})

	it('builds the built-in app routes', () => {
		expect(feedPath(HOME_BASE)).toBe('/~/app/feed')
		expect(feedPath(COMM, 'act123')).toBe('/@comm.tld/app/feed/act123')
		expect(filesPath(HOME_BASE)).toBe('/~/app/files')
		expect(messagesPath(HOME_BASE)).toBe('/~/app/messages')
		expect(messagesPath(COMM, 'conv1')).toBe('/@comm.tld/app/messages/conv1')
		expect(viewPath(HOME_BASE, 'bob.org:abc')).toBe('/~/app/view/bob.org:abc')
	})

	it('builds profile routes, with and without a sub-page', () => {
		expect(profilePath(HOME_BASE)).toBe('/~/profile')
		expect(profilePath(HOME_BASE, 'bob.org')).toBe('/~/profile/bob.org')
		expect(profilePath(HOME_BASE, 'bob.org', 'about')).toBe('/~/profile/bob.org/about')
		expect(profilePath(COMM, 'bob.org', ['connections'])).toBe(
			'/@comm.tld/profile/bob.org/connections'
		)
	})

	it('builds the section routes', () => {
		expect(settingsPath(HOME_BASE)).toBe('/~/settings')
		expect(settingsPath(COMM, 'security')).toBe('/@comm.tld/settings/security')
		expect(idpPath(HOME_BASE)).toBe('/~/idp')
		expect(idpPath(HOME_BASE, 'settings')).toBe('/~/idp/settings')
		expect(communityCreatePath(HOME_BASE)).toBe('/~/communities/create')
		expect(communityCreatePath(HOME_BASE, ['idp', 'select'])).toBe(
			'/~/communities/create/idp/select'
		)
	})

	// `overview` is the room home's default tab, so it never gets a segment.
	it('builds the rooms routes', () => {
		expect(roomsPath(HOME_BASE)).toBe('/~/rooms')
		expect(roomsPath(COMM, 'x')).toBe('/@comm.tld/rooms/x')
		expect(roomsPath(COMM, 'x', 'overview')).toBe('/@comm.tld/rooms/x')
		expect(roomsPath(COMM, 'x', 'members')).toBe('/@comm.tld/rooms/x/members')
		expect(roomsPath(COMM, 'x', 'settings')).toBe('/@comm.tld/rooms/x/settings')
		expect(roomsPath(COMM, 'a b')).toBe('/@comm.tld/rooms/a%20b')
	})

	// site-admin administers the node, not a community, so it is pinned to `~`
	// whatever context is active — it takes no base at all.
	it('pins site-admin to home', () => {
		expect(siteAdminPath()).toBe('/~/site-admin')
		expect(siteAdminPath('tenants')).toBe('/~/site-admin/tenants')
	})

	it('appends query parameters and drops null ones', () => {
		expect(filesPath(HOME_BASE, { path: '/docs' })).toBe('/~/app/files?path=%2Fdocs')
		expect(appPath(HOME_BASE, 'quillo', undefined, { a: 1, b: true, c: null })).toBe(
			'/~/app/quillo?a=1&b=true'
		)
		expect(contextPath(HOME_BASE, 'search', '', {})).toBe('/~/search')
	})

	// `a/b`, `/a/b` and ['a','b'] must all normalise the same way, and empty
	// segments must not leave a double slash behind.
	it('normalises tails', () => {
		expect(settingsPath(HOME_BASE, 'a/b')).toBe('/~/settings/a/b')
		expect(settingsPath(HOME_BASE, '/a/b')).toBe('/~/settings/a/b')
		expect(settingsPath(HOME_BASE, ['a', 'b'])).toBe('/~/settings/a/b')
		expect(settingsPath(HOME_BASE, '')).toBe('/~/settings')
		expect(settingsPath(HOME_BASE, ['a', '', 'b'])).toBe('/~/settings/a/b')
	})
})

describe('encodeSegment', () => {
	// The `<owner>:<fileId>` colon is load-bearing — ExternalApp and FileViewerApp
	// split the resId on it — so it stays literal while everything else escapes.
	it('keeps the colon literal and escapes the rest', () => {
		expect(encodeSegment('bob.org:abc')).toBe('bob.org:abc')
		expect(encodeSegment('a/b')).toBe('a%2Fb')
		expect(encodeSegment('a b')).toBe('a%20b')
		expect(encodeSegment('a?b#c')).toBe('a%3Fb%23c')
	})

	it('escapes both resId halves without losing the separator', () => {
		expect(appPath(HOME_BASE, 'quillo', 'bob.org:a/b')).toBe('/~/app/quillo/bob.org:a%2Fb')
	})

	it('escapes an idTag in the context prefix', () => {
		expect(ctxBase('a b.tld', HOME)).toBe('/@a%20b.tld')
	})
})

describe('ctxBase', () => {
	it('collapses the home tenant to ~', () => {
		expect(ctxBase(HOME, HOME)).toBe(HOME_BASE)
		expect(ctxBase('~', HOME)).toBe(HOME_BASE)
		expect(ctxBase(undefined, HOME)).toBe(HOME_BASE)
	})

	it('spells out a community', () => {
		expect(ctxBase('comm.tld', HOME)).toBe('/@comm.tld')
	})

	// Before `/.well-known/cloudillo/id-tag` lands there is nothing to compare
	// against, so a real idTag is spelled out in full — which routes identically.
	it('spells out an idTag when the home idTag is not known yet', () => {
		expect(ctxBase('comm.tld', undefined)).toBe('/@comm.tld')
		expect(ctxBase(undefined, undefined)).toBe(HOME_BASE)
	})
})

describe('isContextSegment', () => {
	// The sigil is what makes a reserved-word list unnecessary: no context-free
	// route is `~` or starts with `@`, so a static file can never be mistaken for
	// a context and fire setActiveContext().
	it('accepts ~ and @-sigilled idTags', () => {
		expect(isContextSegment('~')).toBe(true)
		expect(isContextSegment('@comm.tld')).toBe(true)
	})

	it('rejects context-free first segments', () => {
		expect(isContextSegment('login')).toBe(false)
		expect(isContextSegment('favicon.ico')).toBe(false)
		expect(isContextSegment('sw-0.8.6.js')).toBe(false)
		expect(isContextSegment('s')).toBe(false)
		expect(isContextSegment('')).toBe(false)
		expect(isContextSegment(undefined)).toBe(false)
	})
})

describe('isBootstrapPath', () => {
	it('accepts each bootstrap root and anything under it', () => {
		expect(isBootstrapPath('/login')).toBe(true)
		expect(isBootstrapPath('/register/tok123')).toBe(true)
		expect(isBootstrapPath('/reset-password/ref1')).toBe(true)
		expect(isBootstrapPath('/idp/activate/ref1')).toBe(true)
		expect(isBootstrapPath('/onboarding/welcome/ref1')).toBe(true)
	})

	// `/s/<refId>` is deliberately not a bootstrap root: a share link is ordinary
	// guest browsing, and the owner strip belongs there.
	it('rejects everything else', () => {
		expect(isBootstrapPath('/')).toBe(false)
		expect(isBootstrapPath('/logins')).toBe(false)
		expect(isBootstrapPath('/~/settings')).toBe(false)
		expect(isBootstrapPath('/s/abc')).toBe(false)
		expect(isBootstrapPath('/idp')).toBe(false)
	})
})

// The read-back half of `appPath`: same grammar, opposite direction.
describe('matchAppRoute', () => {
	it('reads an app route in either context', () => {
		expect(matchAppRoute('/~/app/quillo')).toEqual({ appId: 'quillo', resId: undefined })
		expect(matchAppRoute('/~/app/quillo/bob.org:abc')).toEqual({
			appId: 'quillo',
			resId: 'bob.org:abc'
		})
		expect(matchAppRoute('/@comm.tld/app/quillo/bob.org:abc')).toEqual({
			appId: 'quillo',
			resId: 'bob.org:abc'
		})
	})

	it('decodes the segments it built', () => {
		expect(matchAppRoute(appPath(HOME_BASE, 'quillo', 'bob.org:a/b'))).toEqual({
			appId: 'quillo',
			resId: 'bob.org:a/b'
		})
	})

	it('rejects anything that is not an app route', () => {
		expect(matchAppRoute('/~/settings')).toBeUndefined()
		expect(matchAppRoute('/login')).toBeUndefined()
		expect(matchAppRoute('/s/abc')).toBeUndefined()
		expect(matchAppRoute('/~/app')).toBeUndefined()
		expect(matchAppRoute('/~/app/quillo/bob.org:abc/extra')).toBeUndefined()
	})
})

describe('rebase', () => {
	it('swaps the context and carries the tail', () => {
		expect(rebase('/@a.tld/settings/security', HOME_BASE)).toBe('/~/settings/security')
		expect(rebase('/~/settings/security', COMM)).toBe('/@comm.tld/settings/security')
	})

	// Byte-for-byte, which is why this takes location.pathname and not useMatch's
	// splat param — that one is decoded and cannot be used to rebuild a path.
	it('carries a percent-encoded tail unchanged', () => {
		expect(rebase('/@a.tld/app/quillo/bob.org:a%2Fb', HOME_BASE)).toBe(
			'/~/app/quillo/bob.org:a%2Fb'
		)
	})

	it('yields the bare base when there is no second slash', () => {
		expect(rebase('/~', COMM)).toBe('/@comm.tld')
		expect(rebase('/login', HOME_BASE)).toBe('/~')
	})

	it('keeps the query string, which is part of the tail', () => {
		expect(rebase('/~/app/files?path=%2Fdocs', COMM)).toBe('/@comm.tld/app/files?path=%2Fdocs')
	})
})

describe('switchPath', () => {
	const kept = (id: string) => ['feed', 'messages', 'calendar'].includes(id)

	it('drops objects the old context owns', () => {
		expect(switchPath('/~/app/quillo/bob.org:abc', 'comm.tld', HOME, kept)).toBe(
			'/@comm.tld/app/files'
		)
		expect(switchPath('/~/app/view/home.tld:f1', 'comm.tld', HOME, kept)).toBe(
			'/@comm.tld/app/files'
		)
		expect(switchPath('/~/app/feed/a1', 'comm.tld', HOME, kept)).toBe('/@comm.tld/app/feed')
		expect(switchPath('/@comm.tld/app/messages/c9', HOME, HOME, kept)).toBe('/~/app/messages')
		expect(switchPath('/~/rooms/design/settings', 'comm.tld', HOME, kept)).toBe(
			'/@comm.tld/rooms'
		)
	})

	it('keeps section pages', () => {
		expect(switchPath('/~/app/calendar', 'comm.tld', HOME, kept)).toBe(
			'/@comm.tld/app/calendar'
		)
		expect(switchPath('/~/app/calendar', 'comm.tld', HOME, () => false)).toBe(
			'/@comm.tld/app/files'
		)
		expect(switchPath('/~/settings/security', 'comm.tld', HOME, kept)).toBe(
			'/@comm.tld/settings/security'
		)
	})

	it('keeps the viewed profile, the old context own page included', () => {
		expect(switchPath('/~/profile/alice.org/feed', 'comm.tld', HOME, kept)).toBe(
			'/@comm.tld/profile/alice.org/feed'
		)
		expect(switchPath('/@a.tld/profile/a.tld/about', 'comm.tld', HOME, kept)).toBe(
			'/@comm.tld/profile/a.tld/about'
		)
		expect(switchPath('/~/profile/home.tld', 'comm.tld', HOME, kept)).toBe(
			'/@comm.tld/profile/home.tld'
		)
		expect(switchPath('/@comm.tld/profile/comm.tld', HOME, HOME, kept)).toBe(
			'/~/profile/comm.tld'
		)
	})
})

describe('scopePath', () => {
	it('scopes a relative menu template', () => {
		expect(scopePath(HOME_BASE, 'app/files')).toBe('/~/app/files')
		expect(scopePath(COMM, 'communities')).toBe('/@comm.tld/communities')
	})

	// site-admin and the guest-document item carry absolute templates on purpose.
	it('passes an absolute template through untouched', () => {
		expect(scopePath(COMM, '/~/site-admin')).toBe('/~/site-admin')
		expect(scopePath(COMM, '/s/abc123')).toBe('/s/abc123')
	})
})

// The `useMatch` half of the grammar. Five files read the URL apart; pinning the
// patterns next to the builders is what keeps the two halves spelling it the same way.
describe('match patterns', () => {
	it('names the context segment and the tail', () => {
		expect(CTX_MATCH).toBe('/:contextIdTag/*')
		expect(CTX_SECTION_MATCH).toBe('/:contextIdTag/:section/*')
	})

	it('spells a named section as a literal', () => {
		expect(sectionMatch('settings', ':page?')).toBe('/:contextIdTag/settings/:page?')
		expect(sectionMatch('site-admin', ':page?/:id?')).toBe(
			'/:contextIdTag/site-admin/:page?/:id?'
		)
		expect(sectionMatch('app', ':appId/*')).toBe('/:contextIdTag/app/:appId/*')
	})

	it('takes no tail', () => {
		expect(sectionMatch('search')).toBe('/:contextIdTag/search')
	})
})

describe('safeNextPath', () => {
	it.each(['/~/notifications?x=1#h', '/@comm.tld/settings'])('accepts %s', (p) => {
		expect(safeNextPath(p)).toBe(p)
	})

	it.each([
		'//evil.com',
		'/\\evil.com',
		'https://evil.com',
		'evil',
		'',
		null,
		undefined,
		'/login?next=/x',
		'/~/feed\nx'
	])('rejects %p', (p) => {
		expect(safeNextPath(p)).toBeUndefined()
	})
})

describe('loginPath', () => {
	it('carries a safe next, encoded', () => {
		expect(loginPath('/~/app/feed')).toBe('/login?next=%2F~%2Fapp%2Ffeed')
	})

	it.each([undefined, '/', '//evil.com'])('drops %p', (p) => {
		expect(loginPath(p)).toBe('/login')
	})
})

// vim: ts=4
