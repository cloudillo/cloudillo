// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Document schema versions: what a node supports, what this bundle supports, and what a file has. */

import { createApiClient, type DocSchemas, delay, FetchError } from '@cloudillo/core'
import * as React from 'react'

import { appRequiresTrusted } from '../app-trust.js'
import type { File } from '../apps/files/types.js'
import {
	type ConvertScope,
	canSwapConvert,
	canWrite,
	resolveAccessLevel,
	type ScopedFile
} from '../apps/files/utils.js'
import { bundledManifests } from '../bundled-manifests.js'
import { idTagFromResId } from '../message-bus/handlers/resId.js'
import { getSchemaChoice, isHostAppTrusted, type SchemaChoice } from './choice.js'
import { rememberedHostSchemas, rememberHostSchemas } from './host-schemas-store.js'

export { hostBundleAppName, type SchemaChoice } from './choice.js'

/** How long opening a document or an embed waits for its host before it counts as slow */
const HOST_WAIT_MS = 3000

/** A hung request becomes a failure the user can retry */
const REQUEST_TIMEOUT_MS = 30_000

/** Delays of the checks after opening read-only (5, 15 and 30 s in), then every minute */
const RECHECK_MS = [5000, 10_000, 15_000]
const RECHECK_LATER_MS = 60_000

const CACHE_MS = 5 * 60_000
/** Failures are kept briefly, so a list of rows does not retry per row but a blip heals soon. */
const ERROR_CACHE_MS = 30_000

/** What a host answered: its schemas, `null` = a release too old to report them, `undefined` =
 *  it could not be reached */
type HostAnswer = DocSchemas | null | undefined

interface CacheEntry {
	expires: number
	failed?: boolean
	answer: Promise<HostAnswer>
}

const cache = new Map<string, CacheEntry>()

async function probeHost(idTag: string): Promise<HostAnswer> {
	const api = createApiClient({ idTag })
	const opts = () => ({ signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
	for (let retried = false; ; retried = true) {
		try {
			return await api.docSchemas.get(opts())
		} catch (err) {
			if (err instanceof FetchError && err.httpStatus === 404) return null
			const name = (err as { name?: string } | null)?.name
			const timedOut = name === 'TimeoutError' || name === 'AbortError'
			if (err instanceof FetchError || timedOut) {
				console.warn(`No document schemas from ${idTag}:`, err)
				return undefined
			}
			// Anything else is a network error. Releases up to v0.8.22 send that 404 without CORS
			// headers, which looks like a dead host. `/me` tells them apart; the second try rules
			// out a short network blip. A node that has reported schemas before cannot be that
			// old, so for it this is a failure.
			if (retried) return rememberedHostSchemas(idTag) ? undefined : null
			try {
				await api.profiles.getOwn(opts())
			} catch (meErr) {
				console.warn(`${idTag} cannot be reached:`, meErr)
				return undefined
			}
		}
	}
}

/** Every content type of the bundled apps */
const bundledTypes = () => bundledManifests.flatMap((m) => m.contentTypes ?? [])

/** `answer` with only what is compared: a host must not fill this device's storage */
function knownSchemas(answer: DocSchemas): DocSchemas {
	const known: DocSchemas = {}
	for (const { mimeType, docSchema } of bundledTypes()) {
		const host = docSchema != null && Object.hasOwn(answer, mimeType) && answer[mimeType]
		if (!host) continue
		known[mimeType] = { docSchema: host.docSchema, minDocSchema: host.minDocSchema }
	}
	return known
}

/** The cached answer of `idTag`'s node. Never rejects; concurrent callers share one request.
 *  `retry` asks again when the cached answer is a failure. */
function askHost(idTag: string, retry = false): Promise<HostAnswer> {
	const cached = cache.get(idTag)
	if (cached && cached.expires > Date.now() && !(retry && cached.failed)) return cached.answer

	const entry: CacheEntry = {
		expires: Date.now() + CACHE_MS,
		answer: probeHost(idTag).then((reported) => {
			const answer = reported && knownSchemas(reported)
			if (answer) {
				rememberHostSchemas(idTag, answer)
			} else if (answer === undefined) {
				entry.failed = true
				entry.expires = Date.now() + ERROR_CACHE_MS
			}
			return answer
		})
	}
	cache.set(idTag, entry)
	return entry.answer
}

/** The schemas `idTag`'s node supports, `undefined` when it cannot tell (an older node) or does
 *  not answer. Never rejects. Cached per node; concurrent callers share one request. */
export async function fetchHostDocSchemas(idTag: string): Promise<DocSchemas | undefined> {
	return (await askHost(idTag)) ?? undefined
}

/** The content types our bundle of `app` declares a schema for; none for an unknown app. */
function schemaTypes(app: string | undefined) {
	const types = bundledManifests.find((m) => m.id === app)?.contentTypes ?? []
	return types.filter((ct) => ct.docSchema != null)
}

/** The schema this shell's own bundle of `appName` writes for `contentType`. */
export function homeDocSchema(appName: string, contentType: string): number | undefined {
	return schemaTypes(appName).find((ct) => ct.mimeType === contentType)?.docSchema
}

/** Whether `file` is below the schema its node writes. A missing `docSchema` means the node has
 *  not read the document yet, so nothing is claimed about it. Never a file kept by an upgrade:
 *  it is read-only, so nobody upgrades it. */
export function isOutdated(
	file: Pick<File, 'contentType' | 'docSchema' | 'keptFor'>,
	schemas: DocSchemas | undefined
): boolean {
	if (file.keptFor) return false
	const current = schemas?.[file.contentType]?.docSchema
	return current != null && file.docSchema != null && file.docSchema < current
}

/** Whether the user may upgrade `file`: write access is enough for a migration in place, but not
 *  for a conversion by swap. Never a type that no bundle here can upgrade. */
export function canUpgrade(
	file: ScopedFile & Pick<File, 'contentType' | 'docSchema'>,
	scope: ConvertScope
): boolean {
	const type = bundledTypes().find((ct) => ct.mimeType === file.contentType)
	if (type?.docSchema == null) return false
	const { swapBelow } = type
	return swapBelow != null && file.docSchema != null && file.docSchema < swapBelow
		? canSwapConvert(file, scope)
		: canWrite(resolveAccessLevel(file, scope.authIdTag, scope.roles))
}

/** `'unreported'`: the host answered, but without a content type our app declares a schema for */
export type SchemaDiff = 'newer' | 'older' | 'unreported'

/** How the host's schema for `appName`'s documents differs from our own bundle; `undefined` when it
 *  is the same, or `hostSchemas` is (an old release reports nothing). `homeSchemas`: what our node
 *  reports now. It may have been upgraded since this shell was loaded, and it serves the bundles. */
export function hostSchemaDiff(
	appName: string,
	hostSchemas: DocSchemas | undefined,
	homeSchemas?: DocSchemas
): SchemaDiff | undefined {
	if (!hostSchemas) return undefined
	let unreported = false
	for (const { mimeType, docSchema } of schemaTypes(appName)) {
		const home = homeSchemas?.[mimeType]?.docSchema ?? docSchema
		if (home == null) continue
		const host = hostSchemas[mimeType]?.docSchema
		if (host == null) unreported = true
		else if (host !== home) return host > home ? 'newer' : 'older'
	}
	return unreported ? 'unreported' : undefined
}

/** Whether `app` declares a document schema; without one there is nothing to compare. */
export function hasDocSchema(app: string | undefined): boolean {
	return schemaTypes(app).length > 0
}

/** `'unknown'`: the host did not answer. Our bundle must not write into its documents then. */
export type HostDiff = SchemaDiff | 'unknown'

interface HostResult {
	diff?: HostDiff
	/** Not the host's own answer: it did not give one (in time), so `diff` is what is remembered
	 *  of it, or `'unknown'` */
	stale?: boolean
}

/** What is remembered of a host that does not answer. One that did not report the app's content
 *  type then may do so by now. */
function rememberedDiff(app: string, host: string): HostResult {
	const diff = hostSchemaDiff(app, rememberedHostSchemas(host))
	return { diff: diff && diff !== 'unreported' ? diff : 'unknown', stale: true }
}

/** How `host`'s schema differs from ours; no `diff` = it does not, or the host is too old to
 *  report one. Waits for the host as long as it takes, unless it is remembered to match: a
 *  remembered version is a lower bound, and writing an older format is safe. Never rejects. */
async function hostDiff(
	app: string,
	host: string,
	homeIdTag: string,
	retry?: boolean
): Promise<HostResult> {
	const answer = askHost(host, retry)
	// Our node's answer is cached for CACHE_MS, so an upgrade of it within that time is
	// missed; a reload prompt when the server's version changes would close that.
	const home = await fetchHostDocSchemas(homeIdTag)
	const remembered = rememberedHostSchemas(host)
	// Nothing remembered has no diff either, but is not a match
	if (remembered && !hostSchemaDiff(app, remembered, home)) return {}
	const schemas = await answer
	if (schemas === undefined) return rememberedDiff(app, host)
	return { diff: hostSchemaDiff(app, schemas ?? undefined, home) }
}

/** What counts when `host` is slow. One remembered to match our bundle can only still differ by
 *  what our own node reports, so wait for that. */
async function slowHostDiff(app: string, host: string, homeIdTag: string): Promise<HostResult> {
	await delay(HOST_WAIT_MS)
	const remembered = rememberedHostSchemas(host)
	if (remembered && !hostSchemaDiff(app, remembered)) await fetchHostDocSchemas(homeIdTag)
	return rememberedDiff(app, host)
}

/** `hostDiff` with a limited wait; a host that does not answer in time counts with what is
 *  remembered of it. Our own node, and an app without schemas, never differ. Never rejects. */
export async function fetchHostDiff(
	app: string,
	host: string,
	homeIdTag: string
): Promise<HostDiff | undefined> {
	if (host === homeIdTag || !hasDocSchema(app)) return undefined
	const { diff } = await Promise.race([
		hostDiff(app, host, homeIdTag, true),
		slowHostDiff(app, host, homeIdTag)
	])
	return diff
}

/** Whether `host`'s version of `app` cannot run: the app refuses to boot untrusted, and the user
 *  has not trusted it from that host */
export function needsHostTrust(app: string, host: string): boolean {
	return appRequiresTrusted(app) && !isHostAppTrusted(host, app)
}

/** The `choice` for `host` as `app` can follow it: "the host's version" is undecided again for an
 *  app that needs trust it does not have there. */
export function usableChoice(
	app: string,
	host: string,
	choice: SchemaChoice | undefined
): SchemaChoice | undefined {
	return choice === 'host' && needsHostTrust(app, host) ? undefined : choice
}

interface HostVersionState extends HostResult {
	key: string
	choice?: SchemaChoice
	/** With an `'unknown'` diff: the request failed, not just slow */
	failed?: boolean
	/** Opened read-only on a `stale` result, and the host has answered since */
	answer?: { diff?: SchemaDiff; canEdit: boolean }
}

/** Nothing is open yet for `state`: an answer from the host may still replace it */
const isProvisional = (state: HostVersionState) => !!state.stale && !state.choice

/**
 * Which app version may open `resId`. The app must not be mounted while `pending` or `wait`, nor
 * while there is a `diff` without a `choice`: the home bundle would open the document for writing.
 *
 * Decided once per document and then kept, so a refetch, a token renewal or a changed setting
 * never swaps the app under an open document. `choicesReady`: the user's settings are loaded. A
 * remote document stays `pending` until then; one on our own node needs no choice and never waits.
 *
 * While nothing is known of the host there is a `wait` to show, unless only reading was asked for
 * or chosen for this host. With a remembered `diff` there is none, but until the user chooses, the
 * host's answer replaces it. A document opened read-only without the host's answer can be edited
 * later: `canEdit`.
 */
export function useHostVersion(
	app: string | undefined,
	resId: string | undefined,
	homeIdTag: string | undefined,
	wantsWrite: boolean,
	choicesReady: boolean
) {
	const resHost = idTagFromResId(resId)
	const host = hasDocSchema(app) ? resHost : undefined
	const key = `${app} ${resId}`
	const [state, setState] = React.useState<HostVersionState>()
	const [attempt, setAttempt] = React.useState(0)

	React.useEffect(
		function warmUp() {
			// No schema of its own, but its embeds live on the same host and will ask
			if (app && !host && resHost && homeIdTag && resHost !== homeIdTag) {
				void fetchHostDocSchemas(resHost)
			}
		},
		[app, host, resHost, homeIdTag]
	)

	React.useEffect(
		function check() {
			if (!app || !host || !homeIdTag) return
			// Keeps an earlier decision for this document when the effect runs again
			const decide = (next: HostVersionState) =>
				setState((prev) => (prev?.key === key && !isProvisional(prev) ? prev : next))
			if (host === homeIdTag) {
				decide({ key })
				return
			}
			if (!choicesReady) return
			const settle = ({ diff, stale }: HostResult, failed?: boolean) => {
				const saved = getSchemaChoice(host)
				let choice = diff && diff !== 'unknown' ? usableChoice(app, host, saved) : undefined
				// Nothing to protect, or reading is what the user chose for this host
				if (diff === 'unknown' && (!wantsWrite || saved === 'read')) choice = 'read'
				decide({ key, diff, stale, choice, failed })
			}
			// Set by cleanup too. A late slow result must not turn `failed` back into `slow`.
			let done = false
			slowHostDiff(app, host, homeIdTag).then((result) => {
				if (!done) settle(result)
			})
			hostDiff(app, host, homeIdTag, attempt > 0).then((result) => {
				if (done) return
				done = true
				settle(result, result.diff === 'unknown')
			})
			return () => {
				done = true
			}
		},
		[app, host, homeIdTag, key, wantsWrite, choicesReady, attempt]
	)

	const current = host && state?.key === key ? state : undefined
	const unknown = current?.diff === 'unknown'
	const choice = current?.choice
	const wait = unknown && !choice ? (current?.failed ? 'failed' : 'slow') : undefined

	const retry = React.useCallback(() => {
		setState((prev) => (prev && isProvisional(prev) ? { ...prev, failed: false } : prev))
		setAttempt((n) => n + 1)
	}, [])

	React.useEffect(
		function retryOnline() {
			if (wait !== 'failed') return
			window.addEventListener('online', retry)
			return () => window.removeEventListener('online', retry)
		},
		[wait, retry]
	)

	// Until the host answers: to offer editing after read-only, or to replace a remembered
	// difference the user is asked about. The waiting screen has its own Retry.
	const recheck =
		!!current?.stale &&
		!current.answer &&
		(choice === 'read' ? wantsWrite : !choice && !unknown)
	React.useEffect(
		function recheckHost() {
			if (!recheck || !app || !host || !homeIdTag) return
			let live = true
			let count = 0
			let timer: ReturnType<typeof setTimeout>
			function schedule() {
				clearTimeout(timer)
				timer = setTimeout(ask, RECHECK_MS[count++] ?? RECHECK_LATER_MS)
			}
			async function ask() {
				if (!app || !host || !homeIdTag) return
				clearTimeout(timer)
				const { diff, stale } = await hostDiff(app, host, homeIdTag, true)
				if (!live) return
				if (stale || diff === 'unknown') {
					schedule()
					return
				}
				if (!choice) {
					// Nothing is open yet: `check` takes the answer, now cached
					setAttempt((n) => n + 1)
					return
				}
				// Read-only chosen knowing of a difference: only its absence is news
				const canEdit =
					!diff ||
					(unknown && getSchemaChoice(host) !== 'read' && !needsHostTrust(app, host))
				setState((prev) =>
					prev?.key === key ? { ...prev, answer: { diff, canEdit } } : prev
				)
			}
			schedule()
			window.addEventListener('online', ask)
			return () => {
				live = false
				clearTimeout(timer)
				window.removeEventListener('online', ask)
			}
		},
		[recheck, app, host, homeIdTag, key, choice, unknown]
	)

	/** Reopens a read-only document with what the host answered since */
	const switchToEditing = React.useCallback(() => {
		if (!app || !host) return
		setState((prev) => {
			if (prev?.key !== key || !prev.answer) return prev
			const { diff } = prev.answer
			return { key, diff, choice: diff && usableChoice(app, host, getSchemaChoice(host)) }
		})
	}, [app, host, key])

	return {
		host,
		pending: !!host && !current && host !== homeIdTag,
		/** The host has not answered yet, or could not be reached */
		wait: wait as 'slow' | 'failed' | undefined,
		diff: current?.diff === 'unknown' ? undefined : current?.diff,
		choice,
		/** Decides for the open document only */
		choose(choice: SchemaChoice) {
			setState((prev) => (prev?.key === key ? { ...prev, choice } : prev))
		},
		retry,
		canEdit: !!current?.answer?.canEdit,
		switchToEditing
	}
}

// vim: ts=4
