// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ActionView } from '@cloudillo/types'

import {
	accessToQuery,
	applyBufferedPush,
	applyDecision,
	applyStarOverlay,
	canDecidePost,
	feedTypeQuery,
	filterByAccess,
	isFeedStatus,
	isGoneStatus,
	isUnpublishedStatus,
	liveStatusUpdate,
	passesLiveFilters,
	sourceToQuery
} from '../apps/feed/feed-query.js'

function action(over: Partial<ActionView> = {}): ActionView {
	return {
		actionId: 'a1',
		id: 'a1',
		type: 'POST',
		issuer: { idTag: 'alice.test' },
		createdAt: '2026-01-01T00:00:00Z',
		...over
	} as unknown as ActionView
}

describe('feedTypeQuery', () => {
	it('maps each type', () => {
		expect(feedTypeQuery('posts')).toEqual({ types: ['POST'], subType: ['none'] })
		expect(feedTypeQuery('images')).toEqual({ subType: ['IMG'] })
		expect(feedTypeQuery('videos')).toEqual({ subType: ['VIDEO'] })
		expect(feedTypeQuery('docs')).toEqual({ subType: ['DOC', 'LDOC'] })
		expect(feedTypeQuery('reposts')).toEqual({ types: ['REPOST'] })
		expect(feedTypeQuery(undefined)).toEqual({})
	})
})

describe('accessToQuery', () => {
	it('passes the source through without an access filter', () => {
		const src = { audienceType: 'community' as const, visibility: ['public', 'connected'] }
		expect(accessToQuery(src, undefined, undefined)).toEqual(src)
	})
	it('is empty when access is outside the source visibility', () => {
		expect(accessToQuery({ visibility: ['public'] }, 'connected', undefined)).toBeNull()
	})
	it('is empty for direct against a community audience', () => {
		expect(accessToQuery({ audienceType: 'community' }, 'direct', undefined)).toBeNull()
		expect(accessToQuery({}, 'direct', 'comm.test')).toBeNull()
	})
	it('narrows direct on a personal feed to the personal audience', () => {
		expect(accessToQuery({}, 'direct', undefined)).toEqual({ audienceType: 'personal' })
	})
	it('checks access against an array visibility', () => {
		const src = { visibility: ['public', 'followers'] }
		expect(accessToQuery(src, 'followers', undefined)).toEqual({
			audienceType: undefined,
			visibility: ['followers']
		})
		expect(accessToQuery(src, 'connected', undefined)).toBeNull()
		expect(accessToQuery(src, 'direct', undefined)).toBeNull()
	})
	it('narrows public on all to the public visibility', () => {
		expect(accessToQuery({}, 'public', undefined)).toEqual({
			audienceType: undefined,
			visibility: ['public']
		})
	})
})

describe('applyStarOverlay', () => {
	const subj = action({ id: 's1' })
	const boost = action({ id: 'b1', type: 'REPOST', subjectAction: subj } as Partial<ActionView>)

	it('overlays the item', () => {
		expect(applyStarOverlay(boost, { b1: true }).userData?.starred).toBe(true)
	})
	it('overlays only the subject', () => {
		const out = applyStarOverlay(boost, { s1: true })
		expect(out.subjectAction?.userData?.starred).toBe(true)
		expect(out.userData).toBeUndefined()
	})
	it('returns the same object with no entry', () => {
		expect(applyStarOverlay(boost, { other: true })).toBe(boost)
	})
})

describe('passesLiveFilters', () => {
	it('drops a hidden community', () => {
		const a = action({
			audience: { idTag: 'comm.test', type: 'community' }
		} as Partial<ActionView>)
		expect(passesLiveFilters(a, { hiddenAudiences: new Set(['comm.test']) })).toBe(false)
		expect(passesLiveFilters(a, { hiddenAudiences: new Set(['other.test']) })).toBe(true)
	})
	it('drops a channel mismatch', () => {
		expect(passesLiveFilters(action(), { channel: '@alice.test~room' })).toBe(false)
	})
	it('drops everything in a starred view', () => {
		expect(passesLiveFilters(action(), { starred: true })).toBe(false)
	})
	it('filters by type', () => {
		expect(passesLiveFilters(action(), { types: ['REPOST'] })).toBe(false)
		expect(passesLiveFilters(action(), { types: ['POST'] })).toBe(true)
	})
	it('matches subType none only without a subType', () => {
		expect(passesLiveFilters(action(), { subType: ['none'] })).toBe(true)
		expect(passesLiveFilters(action({ subType: 'IMG' }), { subType: ['none'] })).toBe(false)
	})
})

describe('filterByAccess', () => {
	const posts = [
		action({ id: 'd', visibility: 'direct' }),
		action({ id: 'p', visibility: 'public' })
	]
	it('keeps only direct rows for Access=Direct', () => {
		expect(filterByAccess(posts, 'direct').map((p) => p.id)).toEqual(['d'])
	})
	it('passes everything through otherwise', () => {
		expect(filterByAccess(posts)).toBe(posts)
		expect(filterByAccess(posts, 'public')).toBe(posts)
	})
})

describe('passesLiveFilters: access, visibility, issuer', () => {
	const pub = action({ visibility: 'public' })
	it('rejects an access mismatch', () => {
		expect(passesLiveFilters(action({ visibility: 'followers' }), { access: 'public' })).toBe(
			false
		)
		expect(passesLiveFilters(pub, { access: 'public' })).toBe(true)
	})
	it('rejects visibility outside the list', () => {
		expect(passesLiveFilters(pub, { visibility: ['followers', 'connected'] })).toBe(false)
		expect(passesLiveFilters(action(), { visibility: ['public'] })).toBe(false)
		expect(passesLiveFilters(pub, { visibility: ['public', 'followers'] })).toBe(true)
	})
	it('rejects an issuer mismatch', () => {
		expect(passesLiveFilters(pub, { issuer: 'bob.test' })).toBe(false)
		expect(passesLiveFilters(pub, { issuer: 'alice.test' })).toBe(true)
	})
})

describe('sourceToQuery', () => {
	it('all: no params', () => {
		expect(sourceToQuery('all', 'me.test', undefined)).toEqual({})
	})
	it('mine: the issuer, or nothing when signed out', () => {
		expect(sourceToQuery('mine', 'me.test', undefined)).toEqual({ issuer: 'me.test' })
		expect(sourceToQuery('mine', undefined, undefined)).toEqual({})
	})
	it('people: personal followers + connected', () => {
		expect(sourceToQuery('people', 'me.test', undefined)).toEqual({
			audienceType: 'personal',
			visibility: ['followers', 'connected']
		})
	})
	it('communities: narrowed to one community', () => {
		expect(sourceToQuery('communities', 'me.test', 'comm.test')).toEqual({
			audienceType: 'community',
			audience: 'comm.test'
		})
	})
	it('following: subscribed', () => {
		expect(sourceToQuery('following', 'me.test', undefined)).toEqual({ subscribed: true })
	})
})

type St = ActionView['status']

describe('isFeedStatus', () => {
	it('lists live and held posts only', () => {
		for (const s of [undefined, 'active', 'confirmation'] as St[])
			expect(isFeedStatus(s)).toBe(true)
		for (const s of ['pending', 'rejected', 'deleted'] as St[])
			expect(isFeedStatus(s)).toBe(false)
	})
})

describe('isGoneStatus', () => {
	it('hides only decided-away rows, so own pending/scheduled posts stay', () => {
		for (const s of ['rejected', 'deleted'] as St[]) expect(isGoneStatus(s)).toBe(true)
		for (const s of [undefined, 'pending', 'scheduled', 'active', 'confirmation'] as St[])
			expect(isGoneStatus(s)).toBe(false)
	})
})

describe('liveStatusUpdate', () => {
	it('updates a held row only', () => {
		expect(liveStatusUpdate('confirmation', 'active')).toBe('active')
		expect(liveStatusUpdate('confirmation', 'rejected')).toBe('rejected')
		expect(liveStatusUpdate('pending', 'active')).toBeUndefined()
		expect(liveStatusUpdate('confirmation', 'confirmation')).toBeUndefined()
		expect(liveStatusUpdate('confirmation', undefined)).toBeUndefined()
		expect(liveStatusUpdate('confirmation', 'pending')).toBeUndefined()
	})
})

describe('applyDecision', () => {
	const list = [
		{ id: 'a', status: 'confirmation' as const },
		{ id: 'b', status: 'active' as const }
	]
	it('accept makes the row active, reject drops it', () => {
		expect(applyDecision(list, 'a', true)).toEqual([
			{ id: 'a', status: 'active' },
			{ id: 'b', status: 'active' }
		])
		expect(applyDecision(list, 'a', false)).toEqual([{ id: 'b', status: 'active' }])
	})
})

describe('isUnpublishedStatus', () => {
	it('covers pending, scheduled and held', () => {
		for (const s of ['pending', 'scheduled', 'confirmation'] as St[])
			expect(isUnpublishedStatus(s)).toBe(true)
		for (const s of [undefined, 'active', 'rejected'] as St[])
			expect(isUnpublishedStatus(s)).toBe(false)
	})
})

describe('canDecidePost', () => {
	it('is a held post by someone else only', () => {
		expect(canDecidePost(action({ status: 'confirmation' }), 'mod.test')).toBe(true)
		expect(canDecidePost(action({ status: 'confirmation' }), 'alice.test')).toBe(false)
		expect(canDecidePost(action({ status: 'active' }), 'mod.test')).toBe(false)
	})

	it('with moderatedIdTag, only posts addressed there (or nowhere)', () => {
		const held = (audience?: string) =>
			action({
				status: 'confirmation',
				audience: audience ? { idTag: audience, name: '', type: 'community' } : undefined
			})
		expect(canDecidePost(held('club.test'), 'mod.test', 'club.test')).toBe(true)
		expect(canDecidePost(held(), 'mod.test', 'club.test')).toBe(true)
		expect(canDecidePost(held('other.test'), 'mod.test', 'club.test')).toBe(false)
	})
})

describe('applyBufferedPush', () => {
	const held = action({ id: 'h1', status: 'confirmation' })
	const other = action({ id: 'o1', status: 'active' })
	const buffer = [held, other]

	it('ignores a push for an unbuffered post', () => {
		expect(applyBufferedPush(buffer, action({ id: 'x' }))).toBeUndefined()
	})
	it('drops a rejected entry', () => {
		expect(applyBufferedPush(buffer, action({ id: 'h1', status: 'rejected' }))).toEqual([other])
	})
	it('updates a held entry in place', () => {
		const next = applyBufferedPush(buffer, action({ id: 'h1', status: 'active' }))
		expect(next?.map((p) => p.status)).toEqual(['active', 'active'])
	})
	it('returns the same array when nothing changes', () => {
		expect(applyBufferedPush(buffer, action({ id: 'h1', status: 'confirmation' }))).toBe(buffer)
	})
})

// vim: ts=4
