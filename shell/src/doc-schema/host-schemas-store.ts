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
/** What a count that found no document to upgrade on a host was made for; deleted likewise */
const NO_OUTDATED_PREFIX = 'cloudillo:noOutdated:'
/** That result expires: the server leaves out documents whose schema it has not indexed yet */
const NO_OUTDATED_TTL_MS = 24 * 60 * 60 * 1000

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

/** `host` has no document that a user with `roles` there can upgrade to `schemas` */
export function rememberNoOutdated(host: string, schemas: DocSchemas, roles: string[]) {
	try {
		localStorage.setItem(
			NO_OUTDATED_PREFIX + host,
			JSON.stringify({ schemas, roles, at: Date.now() })
		)
	} catch {
		// No storage: the next visit counts again
	}
}

/**
 * Whether a recent count found nothing to upgrade on `host`, its schemas are still the same, and
 * the user has gained no role there. `roles` is undefined while they load: they pass until then.
 */
export function hasNoOutdated(
	host: string,
	schemas: DocSchemas,
	roles: string[] | undefined
): boolean {
	try {
		const rec = JSON.parse(localStorage.getItem(NO_OUTDATED_PREFIX + host) ?? 'null')
		// Absent or malformed
		if (!Array.isArray(rec?.roles)) return false
		const age = Date.now() - rec.at
		return (
			age >= 0 &&
			age < NO_OUTDATED_TTL_MS &&
			JSON.stringify(rec.schemas) === JSON.stringify(schemas) &&
			(roles ?? []).every((role) => rec.roles.includes(role))
		)
	} catch {
		return false
	}
}

export function forgetNoOutdated(host: string) {
	try {
		localStorage.removeItem(NO_OUTDATED_PREFIX + host)
	} catch {
		// No storage: nothing is remembered
	}
}

/** Deletes what is remembered of every host. Never throws. */
export function forgetHostSchemas() {
	try {
		for (const key of Object.keys(localStorage)) {
			if (key.startsWith(HOST_SCHEMAS_PREFIX) || key.startsWith(NO_OUTDATED_PREFIX)) {
				localStorage.removeItem(key)
			}
		}
	} catch {
		// No storage: nothing is remembered
	}
}

// vim: ts=4
