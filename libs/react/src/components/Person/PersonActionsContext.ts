// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getAppBus, type ProfileKeys } from '@cloudillo/core'
import * as React from 'react'

import type { ProfileNode } from '../../profile-cache.js'

/** What a primary action needs to know about the profile; `ProfileKeys` and `PublicProfile` fit. */
export interface RelationshipTargetLike {
	idTag: string
	name?: string
	type?: string
	settings?: ProfileKeys['settings']
}

/**
 * What a person card can do, and which node it reads profiles from. An action button
 * renders only when its handler is set.
 */
export interface PersonActions {
	/** Node + token profiles are fetched from; unset falls back to the app bus's node. */
	node?: ProfileNode
	openProfile?(idTag: string): void
	message?(idTag: string): void
	more?(idTag: string, anchor: HTMLElement): void
	/** Whether `idTag` is me (or the context I act as); unset compares with the node's tag. */
	isSelf?(idTag: string): boolean
	/**
	 * The card's primary button (Join, Follow, …), shell only. `profile` is `undefined` while
	 * the full profile loads; `close` closes the card (call it before navigating away). When
	 * set, the card drops its own "Message" button.
	 */
	primaryAction?(
		idTag: string,
		profile: RelationshipTargetLike | undefined,
		close: () => void
	): React.ReactNode
}

/** Inside an app iframe once the bus has initialised (it knows who we are). */
function appBusReady(): boolean {
	if (typeof window === 'undefined' || window.parent === window) return false
	const bus = getAppBus()
	// An embedded document may not navigate the shell, so it gets no action buttons
	return !bus.embedded && !!(bus.idTag || bus.ownerTag)
}

/**
 * The default for apps, which have no provider: the actions go to the shell over the bus.
 * Getters, because the bus initialises after this module loads; outside an initialised
 * app (the shell without its provider, tests) they read as unset, so no buttons show.
 */
const appActions: PersonActions = {
	get openProfile() {
		return appBusReady()
			? (idTag: string) => getAppBus().openPerson(idTag, 'profile')
			: undefined
	},
	get message() {
		return appBusReady()
			? (idTag: string) => getAppBus().openPerson(idTag, 'messages')
			: undefined
	}
}

/** The shell provides navigation and `more`; apps get the bus-backed default. */
export const PersonActionsContext = React.createContext<PersonActions>(appActions)

// vim: ts=4
