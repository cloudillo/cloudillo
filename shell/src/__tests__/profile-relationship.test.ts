// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getEffectiveTabs } from '../profile/about/types.js'
import { describeRelationship, relationOptions } from '../profile/relationship.js'

describe('relationOptions', () => {
	it('allows both forms with no settings', () => {
		expect(relationOptions(undefined)).toEqual({
			connectAllowed: true,
			followAllowed: true,
			defaultRelation: 'connect',
			inviteOnly: false
		})
	})

	it('invite-only disallows connect and falls back to follow', () => {
		expect(relationOptions({ connectionMode: 'I', defaultRelation: 'connect' })).toMatchObject({
			inviteOnly: true,
			connectAllowed: false,
			defaultRelation: 'follow'
		})
	})

	it('no followers falls back to connect', () => {
		expect(
			relationOptions({ allowFollowers: false, defaultRelation: 'follow' }).defaultRelation
		).toBe('connect')
	})

	it('honours defaultRelation when both forms are allowed', () => {
		expect(relationOptions({ defaultRelation: 'follow' }).defaultRelation).toBe('follow')
	})

	it('reads an unknown defaultRelation as connect', () => {
		expect(relationOptions({ defaultRelation: 'unknown' }).defaultRelation).toBe('connect')
	})
})

describe('describeRelationship', () => {
	it('reports blocked and pending', () => {
		const all = { connected: true, following: true, follower: true } as const
		expect(describeRelationship({ ...all, status: 'blocked' }).blocked).toBe(true)
		expect(describeRelationship(all).blocked).toBe(false)
		expect(describeRelationship({ connected: 'pending' }).pending).toBe(true)
		expect(describeRelationship(all).pending).toBe(false)
	})

	it('reports muted', () => {
		expect(describeRelationship({ status: 'muted' }).muted).toBe(true)
		expect(describeRelationship({}).muted).toBe(false)
	})
})

describe('getEffectiveTabs', () => {
	const ids = (tabs: { id: string }[]) => tabs.map((tab) => tab.id)

	it('gives the defaults, partners only for a community', () => {
		expect(ids(getEffectiveTabs())).toEqual([
			'feed',
			'about',
			'connections',
			'gallery',
			'files'
		])
		expect(ids(getEffectiveTabs(undefined, true))).toContain('partners')
	})

	it('keeps saved order and hidden flags, appends tabs added since the save', () => {
		const tabs = getEffectiveTabs(
			{
				tabs: [
					{ id: 'about', visible: true, order: 0 },
					{ id: 'feed', visible: true, order: 1 },
					{ id: 'connections', visible: false, order: 2 }
				]
			},
			true
		)
		expect(ids(tabs)).toEqual(['about', 'feed', 'connections', 'gallery', 'files', 'partners'])
		expect(tabs[2].visible).toBe(false)
		expect(tabs.map((tab) => tab.order)).toEqual([0, 1, 2, 3, 4, 5])
	})

	it('renumbers sparse saved orders densely', () => {
		const tabs = getEffectiveTabs({
			tabs: [
				{ id: 'about', visible: true, order: 0 },
				{ id: 'feed', visible: true, order: 5 }
			]
		})
		expect(tabs.slice(0, 3).map((tab) => tab.order)).toEqual([0, 1, 2])
	})

	it('drops a saved partners tab for a person', () => {
		const tabs = getEffectiveTabs({ tabs: [{ id: 'partners', visible: true, order: 0 }] })
		expect(ids(tabs)).not.toContain('partners')
	})
})

// vim: ts=4
