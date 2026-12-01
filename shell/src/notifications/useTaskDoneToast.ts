// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type ToastOptions, useToast } from '@cloudillo/react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { useWsBus, type WsBusMsg } from '../ws-bus.js'

// Per message type, module-level not a ref: `useWsBus` replays `lastMsg` to every
// subscriber on mount, so a remount of Layout would re-toast a run that finished before it.
const lastHandled = new Map<string, WsBusMsg>()

/** Toast the outcome of a background task announced on the WS bus as `type`. Call once, in Layout. */
export function useTaskDoneToast<D>(type: string, render: (data: D, t: TFunction) => ToastOptions) {
	const { t } = useTranslation()
	const { toast } = useToast()
	useWsBus({ types: [type] }, (msg) => {
		if (lastHandled.get(type) === msg) return
		lastHandled.set(type, msg)
		toast(render((msg.data ?? {}) as D, t))
	})
}

// vim: ts=4
