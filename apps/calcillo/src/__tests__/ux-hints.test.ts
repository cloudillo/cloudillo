// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Formula autocomplete scanning, the status-bar aggregate and the strike shortcut

import * as Y from 'yjs'

import { ensureWorkbook, readSheetOrder } from '../crdt/doc'
import { addSheet } from '../crdt/mutations'
import { keyAction } from '../grid/keyboard'
import hu from '../i18n/hu/translation.json' with { type: 'json' }
import type { SheetId } from '../model/ids'
import { createSheetSession } from '../session/session'
import { callAt, nameToken, rangeStats, STATS_CELL_CAP, signatureParts, suggest } from '../ui/hints'
import { DOC_MENU, type DocMenuCtx, GRID_MENUS, type MenuItemDef, TAB_MENU } from '../ui/menus'

describe('nameToken', () => {
	const at = (s: string) => nameToken(s.replace('|', ''), s.indexOf('|'))
	it('finds the identifier the caret ends at an operand position', () => {
		expect(at('=SU|')).toEqual({ start: 1, prefix: 'SU' })
		expect(at('=A1+su|')).toEqual({ start: 4, prefix: 'su' })
		expect(at('=SUM(1, AV|')).toEqual({ start: 8, prefix: 'AV' })
	})
	it('finds a function name after `:`, but not the column of a whole-column range', () => {
		expect(at('=A1:IND|')).toEqual({ start: 4, prefix: 'IND' })
		expect(at('=SUM(A1:IND|')).toEqual({ start: 8, prefix: 'IND' })
		expect(at('=A:A|')).toBeNull()
		expect(at('=SUM(Sheet2!$A:B|')).toBeNull()
	})
	it('ignores non-formulas, strings, mid-word carets and non-operand positions', () => {
		expect(at('SU|')).toBeNull()
		expect(at('="SU|')).toBeNull()
		expect(at('=S|UM')).toBeNull()
		expect(at('=SUM|(')).toBeNull()
		expect(at('=1|')).toBeNull()
		expect(at('=A1 B|')).toBeNull()
	})
})

describe('suggest', () => {
	it('filters by prefix, case-insensitive, capped', () => {
		expect(suggest('su')).toContain('SUM')
		expect(suggest('su').every((n) => n.startsWith('SU'))).toBe(true)
		expect(suggest('S').length).toBeLessThanOrEqual(8)
		expect(suggest('ZZZNOPE')).toEqual([])
	})
	it('offers nothing for a complete unique name', () => {
		expect(suggest('VLOOKUP')).toEqual([])
	})
})

describe('callAt', () => {
	const at = (s: string) => callAt(s.replace('|', ''), s.indexOf('|'))
	it('finds the innermost open call and the argument index', () => {
		expect(at('=SUM(|')).toEqual({ name: 'SUM', arg: 0 })
		expect(at('=IF(A1>0, |')).toEqual({ name: 'IF', arg: 1 })
		expect(at('=IF(SUM(1,2), |')).toEqual({ name: 'IF', arg: 1 })
		expect(at('=IF(1, SUM(2, |')).toEqual({ name: 'SUM', arg: 1 })
		expect(at('=IF(",", |')).toEqual({ name: 'IF', arg: 1 })
	})
	it('is null outside a call or for unknown functions', () => {
		expect(at('=SUM(1)|')).toBeNull()
		expect(at('=NOPE(|')).toBeNull()
		expect(at('=A1|')).toBeNull()
	})
})

it('signatureParts follows the arity', () => {
	expect(signatureParts('IF', 'value')).toEqual(['value1', '[value2]', '[value3]'])
	expect(signatureParts('SUM', 'value').at(-1)).toBe('…')
})

describe('rangeStats', () => {
	const yDoc = new Y.Doc()
	ensureWorkbook(yDoc, 'en')
	const sheet = readSheetOrder(yDoc)[0] as SheetId
	const session = createSheetSession(yDoc, {
		locale: 'en',
		schedule: (fn) => {
			fn()
			return () => {}
		}
	})
	session.commitInput(sheet, 0, 0, '1')
	session.commitInput(sheet, 1, 0, '2.5')
	session.commitInput(sheet, 2, 0, 'text')
	session.commitInput(sheet, 3, 0, '=A1+A2')

	it('sums and counts numbers only, formulas by value', () => {
		expect(rangeStats(session, sheet, { r0: 0, c0: 0, r1: 3, c1: 0 })).toEqual({
			sum: 7,
			count: 3
		})
	})
	it('accepts a reversed range and clamps the virtual tail', () => {
		expect(rangeStats(session, sheet, { r0: 1e9, c0: 0, r1: 0, c1: 0 })?.count).toBe(3)
	})
	it('gives up past the cap', () => {
		const big = { length: STATS_CELL_CAP + 1, idAt: () => 'x' }
		const fake = {
			axis: () => ({ rows: big, cols: big }),
			value: () => 1
		} as unknown as Parameters<typeof rangeStats>[0]
		const r1 = STATS_CELL_CAP
		expect(rangeStats(fake, sheet, { r0: 0, c0: 0, r1, c1: 0 })).toBeNull()
		expect(rangeStats(fake, sheet, { r0: 1, c0: 0, r1, c1: 0 })?.count).toBe(STATS_CELL_CAP)
	})
})

it('Ctrl+Shift+X toggles strikethrough', () => {
	const k = { key: 'X', shiftKey: true, ctrlKey: true, metaKey: false, altKey: false }
	expect(keyAction(k)).toEqual({ type: 'format', style: 'strike' })
	expect(keyAction({ ...k, shiftKey: false, key: 'x' })).toBeNull()
})

function docMenuCtx(online: boolean, empty: boolean): DocMenuCtx {
	const yDoc = new Y.Doc()
	ensureWorkbook(yDoc, 'en')
	if (!empty) addSheet(yDoc, 'Second')
	const session = createSheetSession(yDoc, { locale: 'en', schedule: () => () => {} })
	return { session, online, importXlsx: () => {} }
}

it('xlsx import needs the server and an empty document', () => {
	const item = DOC_MENU.find((d) => d.id === 'import-xlsx')
	const reason = (ctx: DocMenuCtx) => {
		const r = item?.disabledReason
		return item?.disabled?.(ctx) ? (typeof r === 'function' ? r(ctx) : r) : null
	}
	expect(reason(docMenuCtx(true, true))).toBeNull()
	expect(reason(docMenuCtx(false, true))).toBe('Connect to the server to import')
	expect(reason(docMenuCtx(true, false))).toBe('Only an empty spreadsheet can import')
})

it('every menu label has a Hungarian translation', () => {
	/** `ctxs`: what a computed reason is asked with */
	const labels = <C>(defs: readonly MenuItemDef<C>[], ctxs: C[] = []): string[] =>
		defs.flatMap((d) => {
			const reason = d.disabledReason
			return [
				d.label,
				...(typeof reason === 'function' ? ctxs.map(reason) : reason ? [reason] : []),
				...labels(d.children ?? [], ctxs)
			]
		})
	const all = [
		...Object.values(GRID_MENUS).flatMap((defs) => labels(defs)),
		...labels(TAB_MENU),
		...labels(DOC_MENU, [docMenuCtx(false, true), docMenuCtx(true, false)])
	]
	expect(all).toContain('Red')
	expect(all).toContain('Connect to the server to import')
	expect(all.filter((l) => !(hu as Record<string, string>)[l])).toEqual([])
})

// vim: ts=4
