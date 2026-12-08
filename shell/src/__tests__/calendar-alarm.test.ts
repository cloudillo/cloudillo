// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { EventInput } from '@cloudillo/core'

import { alarmTriggerToMinutes, loadReminder, reminderAlarms } from '../apps/calendar/utils.js'

describe('alarmTriggerToMinutes', () => {
	it.each([
		['-PT15M', 15],
		['-PT1H', 60],
		['-P1D', 1440],
		['-P1W', 10080],
		['PT0S', 0],
		['-PT0M', 0],
		['PT5M', null],
		['20260601T080000Z', null],
		[undefined, null]
	])('%s → %s', (trigger, expected) => {
		expect(alarmTriggerToMinutes(trigger)).toBe(expected)
	})
})

const alarm = (trigger: string): EventInput['alarms'] => [{ action: 'DISPLAY', trigger }]

describe('loadReminder', () => {
	it('reads minutes, keeps the unrepresentable, empty for none', () => {
		expect(loadReminder(alarm('-PT15M'))).toBe(15)
		expect(loadReminder(alarm('PT5M'))).toBe('keep')
		expect(loadReminder(undefined)).toBe('')
		expect(loadReminder([])).toBe('')
	})
})

describe('reminderAlarms', () => {
	const existing = alarm('PT5M')

	it('keeps the existing alarms verbatim when unchanged', () => {
		expect(reminderAlarms('keep', 'keep', existing, 'S')).toBe(existing)
	})
	it('clears them when None is chosen', () => {
		expect(reminderAlarms('', 'keep', existing, 'S')).toBeUndefined()
	})
	it('builds one DISPLAY alarm for minutes', () => {
		expect(reminderAlarms(0, 'keep', existing, 'S')).toEqual([
			{ action: 'DISPLAY', trigger: 'PT0S', description: 'S' }
		])
		expect(reminderAlarms(15, '', undefined, 'S')).toEqual([
			{ action: 'DISPLAY', trigger: '-PT15M', description: 'S' }
		])
	})
	it('create mode: none stays none', () => {
		expect(reminderAlarms('', undefined, undefined, 'S')).toBeUndefined()
	})
})
