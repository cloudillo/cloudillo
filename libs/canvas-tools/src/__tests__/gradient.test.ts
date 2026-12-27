// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { Gradient } from '../types/gradient'
import { gradientToCSS } from '../utils/gradient'

const linear = (color: string, angle: unknown = 90) =>
	gradientToCSS({
		type: 'linear',
		angle,
		stops: [
			{ color, position: 0 },
			{ color: '#000000', position: 1 }
		]
	} as Gradient)

describe('gradientToCSS', () => {
	it.each(['#fff', '#11223344', 'red', 'rgb(1, 2, 3)', 'rgba(1 2 3 / 50%)', 'hsl(10, 5%, 5%)'])(
		'keeps the colour %s',
		(color) => {
			expect(linear(color)).toBe(`linear-gradient(90deg, ${color} 0%, #000000 100%)`)
		}
	)

	it.each(['url(//evil.example/x)', 'red, url(x)', 'rgb(url(x))', 'var(--x)', '#fff)'])(
		'replaces %s',
		(color) => {
			expect(linear(color)).toBe('linear-gradient(90deg, transparent 0%, #000000 100%)')
			expect(gradientToCSS({ type: 'solid', color })).toBe('transparent')
		}
	)

	it('uses the default for an angle that is not a number', () => {
		expect(linear('red', '0deg, url(x)')).toMatch(/^linear-gradient\(180deg, red /)
	})
})

// vim: ts=4
