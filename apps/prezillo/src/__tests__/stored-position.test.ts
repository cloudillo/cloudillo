// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { toStoredPosition } from '../utils/stored-position'

it('subtracts the offsets there are', () => {
	const at = { x: 100, y: 50 }
	const prototypeTemplateOffset = { x: 10, y: 20 }
	const pageOffset = { x: 1, y: 2 }
	expect(toStoredPosition(at, {})).toEqual(at)
	expect(toStoredPosition(at, { pageOffset })).toEqual({ x: 99, y: 48 })
	expect(toStoredPosition(at, { prototypeTemplateOffset, pageOffset })).toEqual({ x: 89, y: 28 })
})

// vim: ts=4
