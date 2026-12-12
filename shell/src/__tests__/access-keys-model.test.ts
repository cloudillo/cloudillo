// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The access-key draft model: what the editor sends to the backend, where a blank `scopes`
 * means full access and a key holds up to 10 delegated file/drive entries (or one
 * `apkg:publish`).
 */

import type { ApiKeyListItem } from '@cloudillo/core'
import type { TFunction } from 'i18next'

import {
	draftFromKey,
	draftFromTemplate,
	draftToRequest,
	type KeyDraft,
	scopeLabel,
	TEMPLATES
} from '../settings/access-keys/model.js'

const t = ((s: string) => s) as unknown as TFunction
const scopes = (d: KeyDraft) => draftToRequest(d).scopes?.split(',').sort()

describe('draftToRequest', () => {
	it('adds the read implied by a DAV write', () => {
		const d = { ...draftFromTemplate('custom'), caps: ['carddav:write', 'caldav:write'] }
		expect(scopes(d)).toEqual(['caldav:read', 'caldav:write', 'carddav:read', 'carddav:write'])
	})

	it('drops apkg:publish while any target is set', () => {
		const d = draftFromTemplate('apkg', { kind: 'drive', drive: '__root__', label: '' })
		expect(scopes(d)).toEqual(['file:__root__:R'])
		expect(scopes({ ...d, targets: [] })).toEqual(['apkg:publish'])
	})

	it('sends post rooms as messages:post entries and drops apkg:publish beside them', () => {
		const d = { ...draftFromTemplate('apkg'), postChannels: ['general', 'finance'] }
		expect(scopes(d)).toEqual(['messages:post:~finance', 'messages:post:~general'])
		expect(scopes({ ...d, postChannels: [] })).toEqual(['apkg:publish'])
	})

	it('pre-fills a folder root with write access', () => {
		const d = draftFromTemplate('folder', { kind: 'file', fileId: 'f1', name: 'Invoices' })
		expect(scopes({ ...d, caps: ['notifications:read'] })).toEqual([
			'file:f1:W',
			'notifications:read'
		])
	})

	it('joins every target with its own level', () => {
		const d: KeyDraft = {
			...draftFromTemplate('custom'),
			caps: ['apkg:publish'],
			targets: [
				{ target: { kind: 'file', fileId: 'inv', name: 'Invoices' }, level: 'W' },
				{ target: { kind: 'file', fileId: 'price', name: 'Price lists' }, level: 'R' },
				{ target: { kind: 'drive', drive: '~team', label: '' }, level: 'R' }
			]
		}
		expect(scopes(d)).toEqual(['file:inv:W', 'file:price:R', 'file:~team:R'])
	})

	it('sends no scopes for full access', () => {
		const req = draftToRequest({ ...draftFromTemplate('full'), name: ' All ' })
		expect(req.name).toBe('All')
		expect('scopes' in req).toBe(false)
	})

	it('never sends blank scopes for a scoped draft', () => {
		expect(() => draftToRequest(draftFromTemplate('custom'))).toThrow()
		expect(() => draftToRequest(draftFromTemplate('folder'))).toThrow()
	})

	it('has a template for every id', () => {
		expect(TEMPLATES(t).map((x) => x.id)).toEqual(['dav', 'folder', 'apkg', 'custom', 'full'])
	})
})

describe('draftFromKey', () => {
	const item = (s?: string): ApiKeyListItem =>
		({
			id: 1,
			keyPrefix: 'cl_abcde',
			name: 'k',
			scopes: s,
			createdAt: '2026-01-01T00:00:00Z'
		}) as unknown as ApiKeyListItem

	it('round-trips scopes, keeping unknown entries verbatim', () => {
		const s = 'file:~team:W,carddav:read,carddav:write,future:thing'
		const d = draftFromKey(item(s))
		expect(d.full).toBe(false)
		expect(d.targets).toEqual([
			{ target: expect.objectContaining({ kind: 'drive', drive: '~team' }), level: 'W' }
		])
		expect(d.raw).toEqual(['future:thing'])
		expect(d.expiry).toEqual({ kind: 'never' })
		expect(scopes(d)).toEqual(s.split(',').sort())
	})

	it('reads messages:post entries as post rooms, not raw', () => {
		const s = 'messages:post:~general,messages:post:~finance,notifications:read'
		const d = draftFromKey(item(s))
		expect(d.postChannels).toEqual(['general', 'finance'])
		expect(d.raw).toEqual([])
		expect(scopes(d)).toEqual(s.split(',').sort())
	})

	it('reads a file entry as a target', () => {
		const d = draftFromKey(item('file:abc:R'))
		expect(d.targets).toEqual([
			{ target: { kind: 'file', fileId: 'abc', name: 'abc' }, level: 'R' }
		])
	})

	it('reads every delegated entry of a mixed key, in order', () => {
		const s = 'file:__root__:W,file:inv:R,file:*:R,notifications:read'
		const d = draftFromKey(item(s))
		expect(d.targets).toEqual([
			{ target: { kind: 'drive', drive: '__root__', label: '' }, level: 'W' },
			{ target: { kind: 'file', fileId: 'inv', name: 'inv' }, level: 'R' },
			{ target: { kind: 'drive', drive: '*', label: '' }, level: 'R' }
		])
		expect(d.caps).toEqual(['notifications:read'])
		expect(scopes(d)).toEqual(s.split(',').sort())
	})

	it('merges a duplicate file id into one target at the wider level, never raw', () => {
		const d = draftFromKey(item('file:abc:R,file:abc:W,file:xyz:W,file:xyz:R'))
		expect(d.targets.map((x) => x.level)).toEqual(['W', 'W'])
		expect(d.raw).toEqual([])
	})

	it('reads blank scopes as full access', () => {
		const d = draftFromKey(item(undefined))
		expect(d.full).toBe(true)
		expect('scopes' in draftToRequest(d)).toBe(false)
	})
})

describe('scopeLabel', () => {
	const ti = ((s: string, o?: Record<string, string>) =>
		s.replace(/\{\{(\w+)\}\}/g, (_, k: string) => o?.[k] ?? '')) as unknown as TFunction

	it('labels known scopes, the scope shapes draftScopes builds, and passes the rest through', () => {
		expect(scopeLabel(ti, 'notifications:read')).toBe('Notifications (read)')
		expect(scopeLabel(ti, 'file:f1abc:R')).toBe('Files (read)')
		expect(scopeLabel(ti, 'file:__root__:W')).toBe('Files (read & write)')
		expect(scopeLabel(ti, 'messages:post:~general')).toBe('Post to general')
		expect(scopeLabel(ti, 'weird:scope')).toBe('weird:scope')
	})
})

// vim: ts=4
