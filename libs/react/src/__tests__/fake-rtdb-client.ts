// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Stands in for `RtdbClient`: the test decides when its connect succeeds or fails. */
export class FakeClient {
	disconnected = false
	open: () => void = () => {}
	fail: (err: Error) => void = () => {}

	constructor(readonly options: { dbId: string }) {
		clients.push(this)
	}
	connect() {
		return new Promise<void>((resolve, reject) => {
			this.open = resolve
			this.fail = reject
		})
	}
	async createIndex() {}
	/** Leaves a running connect alone, unlike the real one: it may have succeeded just before */
	async disconnect() {
		this.disconnected = true
	}
	onConnectionChange() {
		return () => {}
	}
	collection() {
		const query = { where: () => query, orderBy: () => query, onSnapshot: () => () => {} }
		return query
	}
}

/** Every client made since the test emptied this (`clients.length = 0`) */
export const clients: FakeClient[] = []

// vim: ts=4
