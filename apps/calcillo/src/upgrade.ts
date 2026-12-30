// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Upgrade of an old-layout document: the conversion, and what its outcome tells the shell
// ("Upgrade all") or the user (the "Upgrade" button).

import { errorMessage, type getAppBus } from '@cloudillo/core'
import { ConvertError, type ConvertOptions, convertDocument } from '@cloudillo/crdt'
import type { UseDialogReturn } from '@cloudillo/react'

import { isLegacy } from './crdt/open'
import { checkConversion } from './io/legacy-check'
import { convertLegacy } from './io/legacy-v1'
import { CALCILLO_SCHEMA } from './schema'

/** Upgrade an old-layout document by swap; the server keeps the original */
export const upgradeDocument = (
	opts: Pick<ConvertOptions, 'provider' | 'force'>,
	locale: string
) => {
	let warnings: string[] = []
	return convertDocument({
		...opts,
		convert: (src, target) => {
			// It may have changed since the page looked; converting new-layout sheets would drop them
			if (!isLegacy(src, src.getMap('m'))) throw new Error('Not in the old format')
			const result = convertLegacy(src, target, locale)
			warnings = result.warnings
			return result
		},
		// Runs right after `convert`; any finding stops the upgrade
		check: (src, target) => checkConversion(src, target, warnings)
	})
}

/**
 * Tell the shell how the upgrade `run` of a headless migration ended. The shell prints the warnings
 * as they come, so `t` translates them here
 */
export const answerUpgrade = (
	run: Promise<{ warnings: string[] }>,
	provider: Pick<ConvertOptions['provider'], 'on' | 'off'>,
	bus: Pick<ReturnType<typeof getAppBus>, 'answerMigrate'>,
	t: (key: string) => string
): Promise<void> =>
	run.then(
		({ warnings }) =>
			bus.answerMigrate({
				ok: true,
				schema: CALCILLO_SCHEMA,
				warnings: warnings.map((w) => t(w))
			}),
		(err) => {
			console.error('[Upgrade] failed:', err)
			if (err instanceof ConvertError && err.reason === 'in-use') {
				bus.answerMigrate({ ok: false, inUse: true })
				return
			}
			const details = err instanceof ConvertError ? (err.details ?? []) : []
			const answer = () =>
				bus.answerMigrate({
					ok: false,
					error: [errorMessage(err), ...details].join('\n')
				})
			if (!(err instanceof ConvertError && err.reason === 'unknown')) return answer()
			// It may have been converted: then the reconnect gets a 4410, whose teardown
			// answers `replaced` and the shell retries in a fresh frame. If it was not, the
			// provider syncs again and this answers. The shell's migrate timeout backstops both.
			const onSync = (isSynced: boolean) => {
				if (!isSynced) return
				provider.off('sync', onSync)
				answer()
			}
			provider.on('sync', onSync)
		}
	)

/** Run `upgrade` and show the user how it failed; "in use" offers a second, forced run */
export async function runUpgrade(
	upgrade: (force: boolean) => Promise<unknown>,
	dialog: Pick<UseDialogReturn, 'confirm' | 'tell'>,
	t: (key: string) => string,
	force = false
): Promise<void> {
	let reason: ConvertError['reason']
	try {
		// The shell reopens the document
		await upgrade(force)
		return
	} catch (err) {
		console.error('[Upgrade] failed:', err, err instanceof ConvertError && err.details)
		reason = err instanceof ConvertError ? err.reason : 'failed'
	}
	if (reason === 'in-use') {
		const go = await dialog.confirm(
			t('Spreadsheet is in use'),
			t(
				'Other people have this spreadsheet open. If you continue, they are disconnected, and their changes that have not synced yet will be lost.'
			),
			{ confirmLabel: t('Upgrade anyway'), color: 'warning' }
		)
		if (go) await runUpgrade(upgrade, dialog, t, true)
	} else if (reason === 'busy') {
		await dialog.tell(
			t('Upgrade already running'),
			t('This spreadsheet is being upgraded right now. Try again later.')
		)
	} else if (reason === 'unknown') {
		await dialog.tell(
			t('Upgrade not confirmed'),
			t(
				'The result of the upgrade could not be confirmed. The spreadsheet is being reloaded.'
			)
		)
	} else if (reason === 'denied') {
		await dialog.tell(
			t('You cannot upgrade this spreadsheet'),
			t(
				'You may have lost access to it, or only its owner or a community leader may upgrade it. It is unchanged.'
			)
		)
	} else {
		await dialog.tell(
			t('Upgrade failed'),
			t('The spreadsheet could not be upgraded. It is unchanged.')
		)
	}
}

// vim: ts=4
