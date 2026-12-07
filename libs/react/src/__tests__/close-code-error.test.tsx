// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { render, screen } from '@testing-library/react'
import * as React from 'react'

import { CloseCodeError } from '../components/CloseCodeError/index.js'

describe('CloseCodeError', () => {
	it('shows the title without Retry when a reload cannot help', () => {
		render(<CloseCodeError code={4413} />)
		expect(screen.getByText('Document too large to sync')).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
	})

	it('offers Retry when a reload can help', () => {
		render(<CloseCodeError code={4404} />)
		expect(screen.getByText('Document not found')).toBeTruthy()
		expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
	})
})

// vim: ts=4
