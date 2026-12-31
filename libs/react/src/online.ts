// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Not in `hooks.tsx`, which imports the router: `docbar.tsx` must stay free of it

import * as React from 'react'

function subscribeOnline(cb: () => void) {
	window.addEventListener('online', cb)
	window.addEventListener('offline', cb)
	return () => {
		window.removeEventListener('online', cb)
		window.removeEventListener('offline', cb)
	}
}

const isOnline = () => navigator.onLine

/** Whether the browser says it is online */
export function useOnline(): boolean {
	return React.useSyncExternalStore(subscribeOnline, isOnline)
}

// vim: ts=4
