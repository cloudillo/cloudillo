// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Documents the server has not read yet are no outdated ones in the site admin's table. */

import { splitUnread } from '../site-admin/doc-schemas.js'

const row = { contentType: 'cloudillo/quillo', docSchema: 0, count: 5, currentDocSchema: 1 }

it('keeps a row without unread documents', () => {
	expect(splitUnread(row)).toEqual([row])
})

it('splits off the unread documents', () => {
	const mixed = { ...row, unreadCount: 2 }
	expect(splitUnread(mixed)).toEqual([
		{ ...mixed, count: 3 },
		{ ...mixed, count: 2, unread: true }
	])
})

it('leaves no read part when every document is unread', () => {
	const all = { ...row, unreadCount: 5 }
	expect(splitUnread(all)).toEqual([{ ...all, unread: true }])
})

// vim: ts=4
