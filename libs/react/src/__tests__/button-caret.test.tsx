// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { render, screen } from '@testing-library/react'
import * as React from 'react'

import { Button } from '../components/Button/index.js'

describe('Button caret', () => {
	it('renders a caret svg after the label', () => {
		render(<Button caret>Menu</Button>)
		const nodes = Array.from(screen.getByRole('button').childNodes)
		const textAt = nodes.findIndex((n) => n.textContent === 'Menu')
		const svgAt = nodes.findIndex((n) => n.nodeName.toLowerCase() === 'svg')
		expect(textAt).toBeGreaterThanOrEqual(0)
		expect(svgAt).toBeGreaterThan(textAt)
	})

	it('renders no caret with caret={false}', () => {
		render(<Button caret={false}>Menu</Button>)
		expect(screen.getByRole('button').querySelector('svg')).toBeNull()
	})
})
