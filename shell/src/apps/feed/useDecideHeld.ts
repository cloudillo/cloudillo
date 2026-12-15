// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient } from '@cloudillo/core'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { useNotificationOps } from '../../notifications/state.js'

/**
 * Accept/reject a held post via `api`, then refresh that node's inbox row + counts. Throws on
 * failure (or without a client). `idTag` is the moderated node; undefined = home (the bell
 * store). `onDecided` runs after a successful decision, to patch the caller's list.
 */
export function useDecideHeld(
	api: ApiClient | null,
	idTag?: string,
	onDecided?: (id: string, accept: boolean) => void
) {
	const target = React.useMemo(() => (idTag && api ? { idTag, api } : undefined), [idTag, api])
	// Not the store's accept/reject: they swallow the error, the card toasts it
	const { t } = useTranslation()
	const { refreshAction } = useNotificationOps(target)
	const onDecidedRef = React.useRef(onDecided)
	onDecidedRef.current = onDecided
	return React.useCallback(
		async function decideHeld(id: string, accept: boolean) {
			if (!api) throw new Error(t('Not connected'))
			let decided: 'active' | 'rejected' | undefined
			try {
				if (accept) await api.actions.accept(id)
				else await api.actions.reject(id)
				decided = accept ? 'active' : 'rejected'
			} finally {
				refreshAction(id, decided)
			}
			// Outside the try: a throwing caller patch can't make the decision look failed
			onDecidedRef.current?.(id, accept)
		},
		[api, refreshAction, t]
	)
}

// vim: ts=4
