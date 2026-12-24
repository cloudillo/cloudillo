// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getAppBus, resetAppBus } from '../../message-bus/app-bus'

type Internals = {
	isEmbed: boolean
	state: { mode?: string }
	sendToShell: (m: { type: string; payload: unknown }) => void
}

describe('a headless migration', () => {
	let sent: { type: string; payload: unknown }[]
	const migrations = () => sent.filter((m) => m.type === 'embed:migrate.res')

	function bus(mode?: string) {
		resetAppBus()
		const b = getAppBus()
		const internals = b as unknown as Internals
		internals.isEmbed = true
		internals.state.mode = mode
		internals.sendToShell = (m) => void sent.push(m)
		return b
	}
	beforeEach(() => {
		sent = []
	})
	afterEach(() => resetAppBus())

	it('fails as soon as the app reports an error, and answers only once', () => {
		const b = bus('migrate')
		b.notifyError(4403, 'denied')
		b.answerMigrate({ ok: true, schema: 1 })
		expect(migrations()).toMatchObject([{ payload: { ok: false, error: '4403 denied' } }])
	})

	it('cuts a long error to what the message validator allows', () => {
		bus('migrate').answerMigrate({ ok: false, error: 'x'.repeat(2000) })
		expect(migrations()).toMatchObject([{ payload: { ok: false, error: 'x'.repeat(1024) } }])
	})

	it('says that the document was replaced', () => {
		bus('migrate').notifyError(4410, 'replaced')
		expect(migrations()).toMatchObject([{ payload: { ok: false, replaced: true } }])
	})

	it('cuts the warnings to what the message validator allows', () => {
		const warnings = Array.from({ length: 30 }, () => 'x'.repeat(500))
		bus('migrate').answerMigrate({ ok: true, schema: 1, warnings })
		expect(migrations()).toMatchObject([
			{ payload: { ok: true, warnings: Array(20).fill('x'.repeat(200)) } }
		])
	})

	it('is not answered by an error in another mode', () => {
		bus().notifyError(4403, 'denied')
		expect(sent.map((m) => m.type)).toEqual(['app:error.notify'])
	})

	it.each([
		['render', true],
		['migrate', true],
		['view', false],
		['pick-view', false]
	])('mode %s is headless: %s', (mode, headless) => {
		expect(bus(mode).headless).toBe(headless)
	})
})

// vim: ts=4
