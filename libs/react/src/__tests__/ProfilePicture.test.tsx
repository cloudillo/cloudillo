// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `ProfilePicture` shape rule (community = squircle, else circle) and its hat badge. */

import { jest } from '@jest/globals'
import { render } from '@testing-library/react'
import { getDefaultStore } from 'jotai'
import * as React from 'react'

/** Stand in for `@cloudillo/core`, built from its submodules (see `community-badge.test.tsx`). */
jest.unstable_mockModule('@cloudillo/core', async () => {
	const urls = await import('../../../core/lib/urls.js')
	const utils = await import('../../../core/lib/utils.js')
	const apiRegistry = await import('../../../core/lib/api-registry.js')
	const fileUtils = await import('../../../core/lib/file-utils.js')
	const presence = await import('../../../core/lib/presence.js')
	return {
		...urls,
		...utils,
		...apiRegistry,
		...fileUtils,
		...presence,
		docBaseName: () => undefined,
		getAppBus: () => ({ idTag: 'node.example', ownerTag: undefined, accessToken: undefined }),
		createApiClient: () => ({ profiles: { getBatch: async () => [] } })
	}
})

const { ProfilePicture } = await import('../components/Profile/ProfilePicture.js')
const { authAtom } = await import('../hooks.js')

function picture(el: React.ReactElement) {
	const { container } = render(el)
	const avatar = container.querySelector('.c-avatar.picture')
	if (!avatar) throw new Error('no .c-avatar.picture')
	return avatar.classList
}

describe('ProfilePicture shape', () => {
	it('draws a community as a squircle', () => {
		expect(
			picture(
				<ProfilePicture profile={{ idTag: 'c.example', type: 'community' }} />
			).contains('squircle')
		).toBe(true)
	})

	it.each([['person'], ['unknown'], [undefined]])('draws type %p as a circle', (type) => {
		expect(
			picture(<ProfilePicture profile={{ idTag: 'p.example', type }} />).contains('squircle')
		).toBe(false)
	})

	it('lets an explicit shape win', () => {
		const classes = picture(
			<ProfilePicture profile={{ idTag: 'c.example', type: 'community' }} shape="rounded" />
		)
		expect(classes.contains('rounded')).toBe(true)
		expect(classes.contains('squircle')).toBe(false)
	})
})

describe('ProfilePicture hat badge', () => {
	const hat = { idTag: 'h.example', profilePic: 'pic1' }
	afterEach(() => {
		getDefaultStore().set(authAtom, undefined)
	})
	const badgeSrc = (el: React.ReactElement) =>
		render(el).container.querySelector('.c-hat-badge img')?.getAttribute('src')

	it('draws the badge at the default size', () => {
		const { container } = render(<ProfilePicture profile={{ idTag: 'p.example' }} hat={hat} />)
		expect(container.querySelector('.c-profile-card')?.classList.contains('has-hat')).toBe(true)
		expect(container.querySelector('.c-hat-badge')).not.toBeNull()
	})

	it.each([
		['size="xs"', { size: 'xs' as const }],
		['tiny', { tiny: true }]
	])('omits the badge at %s', (_label, props) => {
		const { container } = render(
			<ProfilePicture profile={{ idTag: 'p.example' }} hat={hat} {...props} />
		)
		expect(container.querySelector('.c-hat-badge')).toBeNull()
		expect(container.querySelector('.has-hat')).toBeNull()
	})

	it('fetches the badge from the same node as the avatar (signed-in user)', () => {
		getDefaultStore().set(authAtom, { idTag: 'me.example' } as never)
		expect(badgeSrc(<ProfilePicture profile={{ idTag: 'p.example' }} hat={hat} />)).toContain(
			'me.example'
		)
	})

	it('fetches the badge from srcTag when given', () => {
		getDefaultStore().set(authAtom, { idTag: 'me.example' } as never)
		expect(
			badgeSrc(
				<ProfilePicture profile={{ idTag: 'p.example' }} hat={hat} srcTag="s.example" />
			)
		).toContain('s.example')
	})

	it('lets hat.srcTag override the node', () => {
		getDefaultStore().set(authAtom, { idTag: 'me.example' } as never)
		expect(
			badgeSrc(
				<ProfilePicture
					profile={{ idTag: 'p.example' }}
					hat={{ ...hat, srcTag: 'h.example' }}
					srcTag="s.example"
				/>
			)
		).toContain('h.example')
	})
})

// vim: ts=4
