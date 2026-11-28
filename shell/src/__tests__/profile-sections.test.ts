// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { buildSavePatch, parseSections } from '../profile/about/types.js'

function visOf(vis?: string): string {
	const extra: Record<string, string> = { sections: 'custom-A1' }
	if (vis !== undefined) extra['custom-A1.vis'] = vis
	return parseSections(extra).sections[0].visibility
}

describe('parseSections section visibility', () => {
	it('maps the legacy one-letter value to its word', () => {
		expect(visOf('F')).toBe('followers')
		expect(visOf('C')).toBe('connected')
		expect(visOf('P')).toBe('public')
	})

	it('passes a role name through', () => {
		expect(visOf('supporter')).toBe('supporter')
	})

	it('defaults an absent value to public', () => {
		expect(visOf()).toBe('public')
	})
})

describe('buildSavePatch section visibility', () => {
	function visPatch(visibility: string) {
		return buildSavePatch(
			['custom-A1'],
			[{ id: 'custom-A1', type: 'custom', content: '', visibility }],
			[]
		)['custom-A1.vis']
	}

	it('stores public as null', () => {
		expect(visPatch('public')).toBeNull()
	})

	it('stores the word, not the legacy letter', () => {
		expect(visPatch('followers')).toBe('followers')
	})

	it('passes a role name through', () => {
		expect(visPatch('supporter')).toBe('supporter')
	})

	it('clears the visibility of a deleted section', () => {
		expect(buildSavePatch([], [], ['custom-B2'])['custom-B2.vis']).toBeNull()
	})
})
