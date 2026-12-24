// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	applyFilterUpdates,
	buildFileFilterParams,
	countActiveFilters,
	type FilesFilters,
	type FilesQueryContext,
	legacySearch,
	parseFilesFilters,
	resolveScope,
	scopeParam
} from '../apps/files/hooks/useFilesFilters.js'

const DAY = 86400
const NOW = 1_700_006_400 // a UTC midnight

const parse = (search: string) => parseFilesFilters(new URLSearchParams(search))
const browse = (ctx: Partial<FilesQueryContext> = {}): FilesQueryContext => ({
	viewMode: 'browse',
	parentId: null,
	channel: '',
	now: NOW,
	...ctx
})
const build = (search: string, ctx?: Partial<FilesQueryContext>) =>
	buildFileFilterParams(parse(search), browse(ctx))

describe('applyFilterUpdates', () => {
	const apply = (search: string, updates: Parameters<typeof applyFilterUpdates>[1]) =>
		applyFilterUpdates(new URLSearchParams(search), updates)

	it('drops scope=folder when the finder ends', () => {
		expect(apply('q=x&scope=folder', { q: null }).has('scope')).toBe(false)
	})
	it('keeps scope=folder while a finder is active', () => {
		expect(apply('q=x', { scope: 'folder' }).get('scope')).toBe('folder')
	})
	it('drops scope=folder with no finder (it is the default)', () => {
		expect(apply('', { scope: 'folder' }).has('scope')).toBe(false)
	})
	it('keeps a sticky scope=room', () => {
		const room = apply('', { scope: 'room' })
		expect(room.get('scope')).toBe('room')
		expect(applyFilterUpdates(room, { q: 'x' }).get('scope')).toBe('room')
	})
	it('leaves non-filter params alone', () => {
		expect(apply('parentId=f1&q=x&scope=folder', { q: null }).toString()).toBe('parentId=f1')
	})
})

describe('parseFilesFilters', () => {
	it('parses every param', () => {
		expect(
			parse(
				'scope=all&q=x&starred=1&recent=1&tags=a,b&type=doc&access=people,link&owner=me&modified=7d&perm=edit'
			)
		).toEqual<FilesFilters>({
			scope: 'all',
			q: 'x',
			starred: true,
			recent: true,
			tags: ['a', 'b'],
			type: 'doc',
			access: ['people', 'link'],
			owner: 'me',
			modified: '7d',
			perm: 'edit'
		})
	})

	it('drops invalid enum values', () => {
		const f = parse('scope=bogus&type=video&access=people,bogus&owner=you&modified=1d&perm=x')
		expect(f.scope).toBeUndefined()
		expect(f.type).toBeUndefined()
		expect(f.access).toEqual(['people'])
		expect(f.owner).toBeUndefined()
		expect(f.modified).toBeUndefined()
		expect(f.perm).toBeUndefined()
		expect(parse('starred=true').starred).toBe(false)
	})
})

describe('scopeParam', () => {
	it('clears the param when picking the derived default', () => {
		expect(scopeParam(parse(''), 'folder')).toBeNull()
		expect(scopeParam(parse('q=x'), 'room')).toBeNull()
	})

	it('keeps a non-default pick', () => {
		expect(scopeParam(parse(''), 'room')).toBe('room')
		expect(scopeParam(parse(''), 'all')).toBe('all')
		expect(scopeParam(parse('q=x'), 'all')).toBe('all')
	})
})

describe('resolveScope', () => {
	it('lets an explicit scope win', () => {
		expect(resolveScope(parse('scope=folder&q=x'))).toBe('folder')
		expect(resolveScope(parse('scope=all'))).toBe('all')
	})

	it('derives room while a finder is active, else folder', () => {
		expect(resolveScope(parse('q=x'))).toBe('room')
		expect(resolveScope(parse('starred=1'))).toBe('room')
		expect(resolveScope(parse('recent=1'))).toBe('room')
		expect(resolveScope(parse('tags=a'))).toBe('room')
		expect(resolveScope(parse('q=%20'))).toBe('folder')
		expect(resolveScope(parse('type=doc&owner=me'))).toBe('folder')
	})
})

describe('countActiveFilters', () => {
	it('counts each param once and ignores scope', () => {
		expect(countActiveFilters(parse(''))).toBe(0)
		expect(countActiveFilters(parse('scope=all'))).toBe(0)
		expect(countActiveFilters(parse('tags=a,b,c&access=people,link'))).toBe(2)
		expect(
			countActiveFilters(
				parse(
					'q=x&starred=1&recent=1&tags=a&type=doc&access=link&owner=me&modified=7d&perm=read'
				)
			)
		).toBe(9)
	})
})

describe('legacySearch', () => {
	it('maps view=starred|recent to the finder', () => {
		expect(legacySearch(new URLSearchParams('view=starred&parentId=f1'))).toBe(
			'starred=1&parentId=f1'
		)
		expect(legacySearch(new URLSearchParams('view=recent'))).toBe('recent=1')
	})

	it('leaves current links alone', () => {
		expect(legacySearch(new URLSearchParams('view=trash'))).toBeNull()
		expect(legacySearch(new URLSearchParams('parentId=f1'))).toBeNull()
	})
})

describe('buildFileFilterParams', () => {
	it('folder scope: the current folder, the room channel at the root only', () => {
		expect(build('', { channel: '@a~x' })).toEqual({ parentId: '__root__', channel: '@a~x' })
		expect(build('', { channel: '@a~x', parentId: 'f1' })).toEqual({ parentId: 'f1' })
		expect(build('', { channel: undefined })).toEqual({ parentId: '__root__' })
	})

	it('room scope: the whole room, recursive', () => {
		expect(build('q=x', { channel: '@a~x', parentId: 'f1' })).toEqual({
			parentId: '__root__',
			channel: '@a~x',
			recursive: true,
			include: ['parent'],
			q: 'x'
		})
	})

	it('room scope while remote: the share root subtree', () => {
		expect(build('scope=room', { channel: undefined, shareRoot: 's1' })).toEqual({
			parentId: 's1',
			recursive: true,
			include: ['parent']
		})
	})

	it('all scope: recursive with no parent or channel', () => {
		expect(build('scope=all', { channel: '@a~x', parentId: 'f1' })).toEqual({
			recursive: true,
			include: ['parent']
		})
	})

	it('trash and managed map only q', () => {
		expect(build('q=x&starred=1&type=doc', { viewMode: 'trash' })).toEqual({
			parentId: '__trash__',
			include: ['parent'],
			q: 'x'
		})
		expect(build('starred=1', { viewMode: 'managed' })).toEqual({
			parentId: '__managed__',
			include: ['parent']
		})
	})

	it('shared maps only q', () => {
		expect(build('q=x&scope=all&type=doc', { viewMode: 'shared' })).toEqual({
			parentId: '__shared__',
			include: ['parent'],
			q: 'x'
		})
	})

	it('type keeps subfolders in folder scope only', () => {
		expect(build('type=doc').type).toBe('CRDT,RTDB,FLDR')
		expect(build('type=file').type).toBe('BLOB,FLDR')
		expect(build('type=folder').type).toBe('FLDR')
		expect(build('type=doc&scope=room').type).toBe('CRDT,RTDB')
	})

	it('image filters by content type, not type', () => {
		const params = build('type=image')
		expect(params.contentType).toBe('image/*')
		expect(params.type).toBeUndefined()
	})

	it('recent sets openedAfter and the recent sort', () => {
		expect(build('recent=1')).toMatchObject({
			openedAfter: new Date((NOW - 30 * DAY) * 1000).toISOString(),
			sort: 'recent',
			sortDir: 'desc'
		})
	})

	it('modified, starred, tags and access', () => {
		expect(build('modified=7d&starred=1&tags=a,b&access=link')).toMatchObject({
			modifiedAfter: new Date((NOW - 7 * DAY) * 1000).toISOString(),
			starred: true,
			tags: ['a', 'b'],
			access: ['link']
		})
	})

	it('owner me/others compares against ownerIdTag', () => {
		expect(build('owner=me', { ownerIdTag: 'me.org' }).ownerIdTag).toBe('me.org')
		expect(build('owner=others', { ownerIdTag: 'me.org' }).notOwnerIdTag).toBe('me.org')
		const noOwner = build('owner=me')
		expect(noOwner.ownerIdTag).toBeUndefined()
		expect(noOwner.notOwnerIdTag).toBeUndefined()
	})

	it('outdated lists the whole node, whatever the place', () => {
		const all = { include: ['parent'], outdated: true }
		expect(build('', { outdated: true, parentId: 'f1' })).toEqual(all)
		expect(build('q=x', { outdated: true, channel: 'room1' })).toEqual({ ...all, q: 'x' })
		expect(build('', { outdated: true, viewMode: 'trash' }).outdated).toBeUndefined()
	})

	it('kept lists the whole node, whatever the place', () => {
		const all = { include: ['parent'], kept: true }
		expect(build('', { kept: true, parentId: 'f1' })).toEqual(all)
		expect(build('q=x', { kept: true, channel: 'room1' })).toEqual({ ...all, q: 'x' })
		expect(build('', { kept: true, viewMode: 'trash' }).kept).toBeUndefined()
	})

	it('perm is never sent to the server', () => {
		expect(build('perm=edit')).toEqual({ parentId: '__root__', channel: '' })
	})
})

// vim: ts=4
