// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiKeyListItem, ApiKeyRateTier } from '@cloudillo/core'
import type { TFunction } from 'i18next'

export interface ScopeDef {
	value: string
	label: string
	description: string
}

export const getAvailableScopes = (t: TFunction): ScopeDef[] => [
	{
		value: 'apkg:publish',
		label: t('App Package Publish'),
		description: t('Allows publishing app packages to the repository.')
	},
	{
		value: 'carddav:read',
		label: t('CardDAV (read)'),
		description: t('Read contacts via CardDAV (Apple Contacts, Thunderbird, DAVx⁵).')
	},
	{
		value: 'carddav:write',
		label: t('CardDAV (read/write)'),
		description: t('Read and modify contacts via CardDAV. Implies CardDAV (read).')
	},
	{
		value: 'caldav:read',
		label: t('CalDAV (read)'),
		description: t('Read calendars via CalDAV (Apple Calendar, Thunderbird, DAVx⁵).')
	},
	{
		value: 'caldav:write',
		label: t('CalDAV (read/write)'),
		description: t('Read and modify calendars via CalDAV. Implies CalDAV (read).')
	},
	{
		value: 'notifications:read',
		label: t('Notifications (read)'),
		description: t('Read your notifications.')
	},
	{
		value: 'notifications:push',
		label: t('Notifications (push)'),
		description: t('Receive push notifications.')
	}
]

export function scopeLabel(t: TFunction, scope: string): string {
	const known = getAvailableScopes(t).find((s) => s.value === scope)?.label
	if (known) return known
	// The shapes `draftScopes` builds
	if (/^file:.+:R$/.test(scope)) return t('Files (read)')
	if (/^file:.+:W$/.test(scope)) return t('Files (read & write)')
	const room = scope.match(/^messages:post:~(.+)$/)?.[1]
	if (room) return t('Post to {{room}}', { room })
	return scope
}

// Convert an ISO time → "YYYY-MM-DD" in the user's local timezone for <input type="date">.
export function expiresAtToDateInput(expiresAt: string | undefined): string {
	if (!expiresAt) return ''
	const d = new Date(expiresAt)
	const y = d.getFullYear()
	const m = String(d.getMonth() + 1).padStart(2, '0')
	const day = String(d.getDate()).padStart(2, '0')
	return `${y}-${m}-${day}`
}

// "YYYY-MM-DD" → ISO end-of-day in the *local* timezone ("valid through this date where I am");
// the instant may fall on another UTC day, fine as long as the server compares timestamps.
export function dateInputToExpiresAt(value: string): string | null {
	if (!value) return null
	return new Date(`${value}T23:59:59`).toISOString()
}

// Key draft — the editor's value, converted to/from API requests

export type KeyTemplateId = 'dav' | 'folder' | 'apkg' | 'custom' | 'full'
export type DriveId = '__root__' | '*' | `~${string}`

export type KeyTarget =
	| { kind: 'file'; fileId: string; name: string; fileType?: string }
	| { kind: 'drive'; drive: DriveId; label: string }

export interface KeyTargetEntry {
	target: KeyTarget
	level: 'R' | 'W'
}

/** The backend refuses more delegated entries than this */
export const MAX_TARGETS = 10
/** Backend `ScopeSet::MAX_POST_CHANNELS` */
export const MAX_POST_CHANNELS = 10

/** The id a target is sent under (`file:<id>:<level>`) */
export function targetId(target: KeyTarget): string {
	return target.kind === 'file' ? target.fileId : target.drive
}

/** A community key: bound to the minting leader, or owned by the community itself */
export type KeyOwner = 'member' | 'community'

/** Templates offered in a community: no DAV, app publishing or full access there */
export const COMMUNITY_TEMPLATES: readonly KeyTemplateId[] = ['folder', 'custom']

/** Community-owned keys live at most this long, counted from creation */
export const COMMUNITY_MAX_DAYS = 365

export type KeyExpiry = { kind: 'never' } | { kind: 'date'; date: string /* YYYY-MM-DD */ }

export interface KeyDraft {
	name: string
	template: KeyTemplateId
	/** Unscoped key (no `scopes` sent): target and caps are ignored */
	full: boolean
	/** Delegated file/drive entries, at most `MAX_TARGETS`, never duplicated */
	targets: KeyTargetEntry[]
	/** Capabilities, incl. `apkg:publish` (a delegated entry: dropped while `targets` is non-empty) */
	caps: string[]
	/** Rooms the key may post MSG actions in (bare names), at most `MAX_POST_CHANNELS` */
	postChannels: string[]
	expiry: KeyExpiry
	/** Unrecognised scope entries, sent back verbatim so editing never drops them */
	raw: string[]
	/** Community context only (member APIs); absent = a personal key */
	owner?: KeyOwner
	/** The key's own rate bucket; `bulk` for indexers and sync */
	rateTier: ApiKeyRateTier
}

export interface KeyTemplate {
	id: KeyTemplateId
	label: string
	description: string
}

const DAV_CAPS = ['carddav:write', 'carddav:read', 'caldav:write', 'caldav:read']
const KNOWN_CAPS = new Set([
	...DAV_CAPS,
	'notifications:read',
	'notifications:push',
	'apkg:publish'
])
/** A write capability → the read capability it implies */
export const IMPLIED: Record<string, string> = {
	'carddav:write': 'carddav:read',
	'caldav:write': 'caldav:read'
}

/** Fresh object per call, so a draft never shares the prefill's arrays */
const templatePrefill = (id: KeyTemplateId): Partial<KeyDraft> =>
	({
		dav: { caps: [...DAV_CAPS] },
		folder: {},
		apkg: { caps: ['apkg:publish'] },
		custom: {},
		full: { full: true }
	})[id]

export const TEMPLATES = (t: TFunction): KeyTemplate[] =>
	(
		[
			[
				'dav',
				t('Calendar & contacts sync'),
				t('Sync contacts and calendars with CardDAV/CalDAV clients.')
			],
			['folder', t('Folder access'), t('Let an app or device read or write one folder.')],
			['apkg', t('App publishing'), t('Publish app packages from a build pipeline.')],
			['custom', t('Custom integration'), t('Pick files and capabilities yourself.')],
			[
				'full',
				t('Full access'),
				t('Everything your account can do, like being logged in. Use sparingly.')
			]
		] as const
	).map(([id, label, description]) => ({
		id,
		label,
		description
	}))

/** "YYYY-MM-DD", `days` after `from` (default: now), in local time */
export function dateInDays(days: number, from?: string | Date): string {
	const d = from ? new Date(from) : new Date()
	d.setDate(d.getDate() + days)
	return expiresAtToDateInput(d.toISOString())
}

export function defaultExpiry(template: KeyTemplateId, now = new Date()): KeyExpiry {
	return { kind: 'date', date: dateInDays(template === 'dav' ? 365 : 90, now) }
}

export function draftFromTemplate(id: KeyTemplateId, root?: KeyTarget, owner?: KeyOwner): KeyDraft {
	const draft: KeyDraft = {
		name: '',
		template: id,
		full: false,
		targets: [],
		caps: [],
		postChannels: [],
		expiry: defaultExpiry(id),
		raw: [],
		rateTier: 'normal',
		...(owner && { owner }),
		...templatePrefill(id)
	}
	// The folder template is for an app or device that writes: its root starts at W
	if (root && !draft.full) {
		draft.targets = [{ target: root, level: id === 'folder' ? 'W' : 'R' }]
	}
	return draft
}

/** The draft's scope entries (empty when `full`) */
export function draftScopes(draft: KeyDraft): string[] {
	if (draft.full) return []
	// A comma in an id would smuggle extra scope entries into the list
	const delegated = draft.targets
		.filter(({ target }) => !targetId(target).includes(','))
		.map(({ target, level }) => `file:${targetId(target)}:${level}`)
	// apkg:publish must be the only delegated entry: file targets and post rooms win over it
	const caps =
		delegated.length || draft.postChannels.length
			? draft.caps.filter((c) => c !== 'apkg:publish')
			: draft.caps
	const all = new Set<string>(delegated)
	for (const r of draft.postChannels) all.add(`messages:post:~${r}`)
	for (const c of caps) {
		all.add(c)
		if (Object.hasOwn(IMPLIED, c)) all.add(IMPLIED[c])
	}
	for (const r of draft.raw) all.add(r)
	return [...all]
}

/** A scoped draft that grants nothing; must not be saved (blank scopes = full access) */
export function isEmptyGrant(draft: KeyDraft): boolean {
	return !draft.full && draftScopes(draft).length === 0
}

export function draftToRequest(draft: KeyDraft): {
	name: string
	scopes?: string
	expiresAt?: string
	rateTier: ApiKeyRateTier
} {
	const scopes = draftScopes(draft)
	// Blank scopes mean full access on the backend: never send them for a scoped draft
	if (!draft.full && !scopes.length) throw new Error('Empty grant')
	const expiresAt = draft.expiry.kind === 'date' ? dateInputToExpiresAt(draft.expiry.date) : null
	return {
		name: draft.name.trim(),
		...(draft.full ? {} : { scopes: scopes.join(',') }),
		...(expiresAt ? { expiresAt } : {}),
		rateTier: draft.rateTier
	}
}

/** `community`: the key came from the member list, so it gets an `owner` */
export function draftFromKey(item: ApiKeyListItem, community = false): KeyDraft {
	const entries = (item.scopes ?? '')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean)
	const draft: KeyDraft = {
		name: item.name ?? '',
		template: entries.length ? 'custom' : 'full',
		full: !entries.length,
		targets: [],
		caps: [],
		postChannels: [],
		expiry: item.expiresAt
			? { kind: 'date', date: expiresAtToDateInput(item.expiresAt) }
			: { kind: 'never' },
		raw: [],
		rateTier: item.rateTier === 'bulk' ? 'bulk' : 'normal',
		...(community && { owner: item.kind === 'community' ? 'community' : 'member' })
	}
	for (const e of entries) {
		const m = /^file:(.+):([RW])$/.exec(e)
		const post = /^messages:post:~(.+)$/.exec(e)
		if (m) {
			const id = m[1]
			// A duplicate id keeps the wider level
			const dup = draft.targets.find((x) => targetId(x.target) === id)
			if (dup) {
				if (m[2] === 'W') dup.level = 'W'
				continue
			}
			draft.targets.push({
				level: m[2] as 'R' | 'W',
				target:
					id === '__root__' || id === '*' || id.startsWith('~')
						? {
								kind: 'drive',
								drive: id as DriveId,
								label: id.startsWith('~') ? id : ''
							}
						: { kind: 'file', fileId: id, name: id }
			})
		} else if (post) {
			if (!draft.postChannels.includes(post[1])) draft.postChannels.push(post[1])
		} else if (KNOWN_CAPS.has(e) && !draft.caps.includes(e)) {
			draft.caps.push(e)
		} else if (!draft.raw.includes(e)) {
			draft.raw.push(e)
		}
	}
	return draft
}

// vim: ts=4
