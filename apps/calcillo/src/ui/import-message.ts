// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { TFunction } from 'i18next'

/** For `dialog.tell` */
export type ImportMessage = [title: string, text: string]

/** What an import left out; undefined when nothing */
export function importWarnings(
	t: TFunction,
	warnings: readonly string[]
): ImportMessage | undefined {
	if (!warnings.length) return undefined
	return [t('Import xlsx…'), warnings.map((w) => t(w)).join('\n')]
}

export function importFailure(t: TFunction, err: unknown): ImportMessage {
	return [t('Import failed'), err instanceof Error ? t(err.message) : t('Import failed')]
}

// vim: ts=4
