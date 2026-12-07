// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient } from '@cloudillo/core'
import { jest } from '@jest/globals'

import { incomingPartnershipRequest, partnershipState } from '../communities/partners.js'
import { inviteState } from '../profile/AsCommunityMenu.js'

/** A client answering `profiles.list` per `connection` filter and `actions.list` with `actions`. */
function stubClient(
	profiles: Record<string, unknown[]>,
	actions: unknown[] = []
): { client: ApiClient; actionsList: jest.Mock } {
	const actionsList = jest.fn(async () => actions)
	const client = {
		profiles: {
			list: jest.fn(async (q: { connection?: string }) => profiles[q.connection ?? ''] ?? [])
		},
		actions: { list: actionsList }
	} as unknown as ApiClient
	return { client, actionsList }
}

const conn = (issuer: string) => ({ type: 'CONN', issuer: { idTag: issuer } })
const invt = (audience: string, subType?: string) => ({
	type: 'INVT',
	subType,
	issuer: { idTag: 'club.tld' },
	audience: { idTag: audience }
})

describe('inviteState', () => {
	it('is member when the person is connected', async () => {
		const { client } = stubClient({ connected: [{ idTag: 'bob.tld' }] })
		expect(await inviteState(client, 'club.tld', 'bob.tld')).toBe('member')
	})

	it('is invited for an open INVT', async () => {
		const { client } = stubClient({}, [invt('bob.tld')])
		expect(await inviteState(client, 'club.tld', 'bob.tld')).toBe('invited')
	})

	it('ignores an INVT with a subType', async () => {
		const { client } = stubClient({}, [invt('bob.tld', 'DEL')])
		expect(await inviteState(client, 'club.tld', 'bob.tld')).toBeNull()
	})

	it('is null when nothing matches', async () => {
		const { client } = stubClient({ connected: [{ idTag: 'eve.tld' }] }, [invt('eve.tld')])
		expect(await inviteState(client, 'club.tld', 'bob.tld')).toBeNull()
	})
})

describe('incomingPartnershipRequest', () => {
	it("returns the target's request, queried on the from side", async () => {
		const { client, actionsList } = stubClient({}, [conn('other.tld'), conn('peer.tld')])
		expect(await incomingPartnershipRequest(client, 'club.tld', 'peer.tld')).toEqual(
			conn('peer.tld')
		)
		expect(actionsList).toHaveBeenCalledWith(
			expect.objectContaining({ issuerIdTag: 'peer.tld', audienceIdTag: 'club.tld' })
		)
	})

	it('is undefined when the issuer differs', async () => {
		const { client } = stubClient({}, [conn('other.tld')])
		expect(await incomingPartnershipRequest(client, 'club.tld', 'peer.tld')).toBeUndefined()
	})
})

describe('partnershipState', () => {
	it('is partner when connected', async () => {
		const { client } = stubClient({ connected: [{ idTag: 'peer.tld' }] }, [conn('peer.tld')])
		expect(await partnershipState(client, 'club.tld', 'peer.tld')).toBe('partner')
	})

	it('is incoming for their open request', async () => {
		const { client } = stubClient({ pending: [{ idTag: 'peer.tld' }] }, [conn('peer.tld')])
		expect(await partnershipState(client, 'club.tld', 'peer.tld')).toBe('incoming')
	})

	it('is sent for our pending connection', async () => {
		const { client } = stubClient({ pending: [{ idTag: 'peer.tld' }] })
		expect(await partnershipState(client, 'club.tld', 'peer.tld')).toBe('sent')
	})

	it('is null with no relation', async () => {
		const { client } = stubClient({}, [conn('other.tld')])
		expect(await partnershipState(client, 'club.tld', 'peer.tld')).toBeNull()
	})
})

// vim: ts=4
