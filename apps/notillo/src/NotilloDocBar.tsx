// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { joinSync, type SyncSource } from '@cloudillo/core'
import { AppDocBar, type AppDocBarProps } from '@cloudillo/react'
import type { RtdbClient } from '@cloudillo/rtdb'
import * as React from 'react'

type NotilloDocBarProps = Omit<AppDocBarProps, 'connection' | 'provider' | 'awareness'> & {
	client: RtdbClient | undefined
	/** Required, so that the bar cannot be given the document alone */
	commentsSync: SyncSource | undefined
}

/** The document bar, with one sync state for the document and its comments */
export function NotilloDocBar({ client, commentsSync, ...bar }: NotilloDocBarProps) {
	// The bar must not say that all is saved while a comment is not
	const connection = React.useMemo(
		() => (client && commentsSync ? joinSync(client, commentsSync) : client),
		[client, commentsSync]
	)
	return <AppDocBar connection={connection} {...bar} />
}

// vim: ts=4
