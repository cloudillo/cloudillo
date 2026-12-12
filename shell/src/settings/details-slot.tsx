// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

/** The settings layout's details column: the node to portal into, and a use count that mounts it */
export const SettingsDetailsContext = React.createContext<
	{ target: HTMLElement | null; register: () => () => void } | undefined
>(undefined)

/**
 * Node to portal side content into while the settings details column docks; null otherwise
 * (render inline). Registering mounts the column, in a layout effect to beat the first paint.
 */
export function useSettingsDetails(): HTMLElement | null {
	const ctx = React.useContext(SettingsDetailsContext)
	const register = ctx?.register
	React.useLayoutEffect(() => register?.(), [register])
	return ctx?.target ?? null
}

// vim: ts=4
