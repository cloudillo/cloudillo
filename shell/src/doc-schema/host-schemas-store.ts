// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The document schemas each host last reported, remembered on this device. Nodes only upgrade, so
 * a remembered version is a lower bound. React-free.
 */

import { type DocSchemas, tDocSchemas } from '@cloudillo/core'
import * as T from '@symbion/runtype'

/** Reveals which hosts the user visits: deleted with the session (`forgetHostSchemas`) */
export const HOST_SCHEMAS_PREFIX = 'cloudillo:hostSchemas:'

export function rememberHostSchemas(host: string, schemas: DocSchemas) {
	try {
		localStorage.setItem(HOST_SCHEMAS_PREFIX + host, JSON.stringify(schemas))
	} catch {
		// No storage: the next visit waits for the host
	}
}

export function rememberedHostSchemas(host: string): DocSchemas | undefined {
	try {
		const raw = localStorage.getItem(HOST_SCHEMAS_PREFIX + host)
		if (!raw) return undefined
		const decoded = T.decode(tDocSchemas, JSON.parse(raw), { unknownFields: 'drop' })
		return T.isOk(decoded) ? decoded.ok : undefined
	} catch {
		return undefined
	}
}

/** Every host whose schemas are remembered */
export function rememberedHosts(): string[] {
	try {
		return Object.keys(localStorage)
			.filter((key) => key.startsWith(HOST_SCHEMAS_PREFIX))
			.map((key) => key.slice(HOST_SCHEMAS_PREFIX.length))
	} catch {
		return []
	}
}

/** Deletes what is remembered of every host. Never throws. */
export function forgetHostSchemas() {
	try {
		for (const host of rememberedHosts()) localStorage.removeItem(HOST_SCHEMAS_PREFIX + host)
	} catch {
		// No storage: nothing is remembered
	}
}

// vim: ts=4
