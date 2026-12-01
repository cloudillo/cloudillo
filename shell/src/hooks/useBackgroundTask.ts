// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { useDialog, useToast } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

export interface BackgroundTaskOpts {
	/** Confirm dialog title, also the title of a mapped-error dialog. */
	title: string
	/** Confirm dialog body. */
	confirm: string
	/** Title of the info toast after the 202. */
	started: string
	/** Default true: promise a finish notification. Pass false in a community context: the WS bus is opened only for the signed-in user (`WsBusRoot` in ws-bus.tsx), so a done message sent to the community tenant never arrives. */
	notify?: boolean
	call: () => Promise<unknown>
	/** Friendly text for a known error; undefined falls back to the raw message under "Error". */
	errorMessage?: (err: unknown) => string | undefined
}

/**
 * Fire-and-forget server task: confirm → busy → call → info toast. The outcome arrives later
 * on the WS bus (see `useTaskDoneToast`), so `busy` covers the request, not the task behind it.
 */
export function useBackgroundTask() {
	const { t } = useTranslation()
	const dialog = useDialog()
	const { toast } = useToast()
	const [busy, setBusy] = React.useState(false)
	const inFlight = React.useRef(false)

	async function run(o: BackgroundTaskOpts) {
		if (inFlight.current) return
		inFlight.current = true
		try {
			if (!(await dialog.confirm(o.title, o.confirm))) return
			setBusy(true)
			await o.call()
			toast({
				variant: 'info',
				title: o.started,
				message:
					o.notify === false
						? t('This runs in the background.')
						: t('This runs in the background. You will be notified when it finishes.')
			})
		} catch (err: unknown) {
			const msg = o.errorMessage?.(err)
			if (msg) await dialog.tell(o.title, msg)
			else await dialog.tell(t('Error'), err instanceof Error ? err.message : String(err))
		} finally {
			inFlight.current = false
			setBusy(false)
		}
	}

	return { busy, run }
}

// vim: ts=4
