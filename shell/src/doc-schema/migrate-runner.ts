// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Mass document upgrade: opens each outdated document of a node in a hidden iframe in migrate
 * mode, where the app migrates it, flushes it to the server and answers `embed:migrate.res`.
 */

import {
	type ApiClient,
	appBundleUrl,
	appSandbox,
	type DocSchemas,
	type EmbedMigrateResPayload
} from '@cloudillo/core'

import { version } from '../../package.json'
import { shellEmbedAppName } from '../app-name.js'
import { appRequiresTrusted, appTrust, bundleIdentity } from '../app-trust.js'
import { convertFileView } from '../apps/files/file-view.js'
import type { File } from '../apps/files/types.js'
import { fileSrcIdTag } from '../apps/files/utils.js'
import { releaseClientIdsForWindow } from '../message-bus/handlers/crdt.js'
import { getShellBus } from '../message-bus/shell-bus.js'
import { embedRegistrationKey, registerShellEmbed, releaseShellEmbed } from '../shell-embed.js'
import { getSchemaChoice } from './choice.js'
import {
	canUpgrade,
	fetchHostDocSchemas,
	homeDocSchema,
	hostSchemaDiff,
	needsHostTrust
} from './index.js'

/** More than the server's 120 s conversion lock plus the time to close the others' connections */
const MIGRATE_TIMEOUT_MS = 180_000
const PAGE_SIZE = 100
/** Documents upgraded at the same time */
const CONCURRENCY = 2

export interface MigrateOptions {
	/** Client of the node whose documents are upgraded (`contextIdTag`) */
	api: ApiClient
	/** The node that hosts the documents */
	contextIdTag: string
	/** The node serving this shell, whose bundles are used by default */
	homeIdTag: string
	/** What `contextIdTag`'s node supports; must be known, or nothing can be called outdated */
	hostSchemas: DocSchemas
	authIdTag: string | undefined
	/** Roles held on `contextIdTag`, for rows without an `accessLevel` */
	scopeRoles: string[]
	/** Aborting starts no further document; the ones in flight finish */
	signal: AbortSignal
	/** Upgrade documents others have open too, interrupting them. Only on the user's request. */
	force?: boolean
	/** Entry ids to repeat a run for; the rest of the list is passed over */
	only?: ReadonlySet<string>
	/** Called after each document with the number handled so far */
	onProgress: (handled: number) => void
}

export interface MigrateResult {
	done: number
	/** Entry ids that failed or timed out */
	failed: string[]
	/** Entry ids left alone because somebody else has them open */
	inUse: string[]
	/** What the conversion could not carry over, per upgraded document; `file` is its name */
	warnings: { file: string; lines: string[] }[]
	/** Entry ids not attempted: the user may not upgrade them, or no bundle here may write them */
	skipped: string[]
	/** Entry ids not attempted because the user has not chosen an app version for this host yet */
	undecided: string[]
	/** Entry ids not attempted: the host's version was chosen, but the app must be trusted first */
	untrusted: string[]
	/** A page of the list could not be read, so the run stopped before the end */
	listError?: unknown
	/** Every entry id the run reached, whatever the outcome: a cancelled run misses some */
	handled: string[]
}

type MigrateTarget = { app: string; bundleIdTag?: string } | 'skipped' | 'undecided' | 'untrusted'

/** Which bundle may upgrade `file`, if any. `bundleIdTag` is set for the host's own bundle.
 *  `homeSchemas`: what our own node reports. */
function migrateTarget(
	file: File,
	opts: MigrateOptions,
	homeSchemas: DocSchemas | undefined
): MigrateTarget {
	const { contextIdTag, homeIdTag, hostSchemas, authIdTag, scopeRoles } = opts
	const app = shellEmbedAppName(file.contentType)
	if (
		!file.contentId ||
		homeDocSchema(app, file.contentType) == null ||
		// Not a format this node reports on: it cannot have judged the document outdated
		hostSchemas[file.contentType] == null ||
		fileSrcIdTag(file, { contextIdTag }) !== contextIdTag ||
		!canUpgrade(file, { host: contextIdTag, authIdTag, roles: scopeRoles })
	) {
		return 'skipped'
	}

	if (contextIdTag === homeIdTag || !hostSchemaDiff(app, hostSchemas, homeSchemas)) {
		return appRequiresTrusted(app) && appTrust(app) !== 'trusted' ? 'skipped' : { app }
	}

	const choice = getSchemaChoice(contextIdTag)
	if (choice !== 'host') return choice ? 'skipped' : 'undecided'
	return needsHostTrust(app, contextIdTag) ? 'untrusted' : { app, bundleIdTag: contextIdTag }
}

// The bus keeps one handler per message type, so all the open iframes share this one. An embed's
// connection does not keep its registration key: the source window tells which document replied.
const waiting = new Map<MessageEventSource, (answer: EmbedMigrateResPayload) => void>()

function onMigrateRes(
	{ payload }: { payload: EmbedMigrateResPayload },
	source: MessageEventSource | null
) {
	if (!payload.ok && !payload.inUse) {
		console.warn('[Migrate] Document upgrade failed:', payload.error)
	}
	if (source) waiting.get(source)?.(payload)
}

/** Opens one document in a hidden migrate-mode iframe; the app's answer. */
async function migrateInFrame(
	file: File,
	{ app, bundleIdTag }: { app: string; bundleIdTag?: string },
	{ contextIdTag, homeIdTag, force }: MigrateOptions
): Promise<EmbedMigrateResPayload> {
	const bus = getShellBus()
	if (!bus) return { ok: false }

	const { appName, trusted } = bundleIdentity(app, bundleIdTag)
	const bundleUrl = appBundleUrl(bundleIdTag ?? homeIdTag, app)
	const resId = `${contextIdTag}:${file.contentId}`
	const key = embedRegistrationKey()

	const iframe = document.createElement('iframe')
	iframe.setAttribute('sandbox', appSandbox(trusted))
	iframe.setAttribute('aria-hidden', 'true')
	iframe.inert = true // an app focusing its editor must not take the user's focus
	iframe.style.cssText = 'position:fixed;left:-9999px;width:0;height:0;border:0'
	iframe.src = `${bundleUrl}?v=${version}#${resId}:${key}`

	// Before the iframe loads: its init consumes the registration
	registerShellEmbed(key, {
		access: 'write',
		resId,
		idTag: contextIdTag,
		appName,
		mode: 'migrate',
		migrateForce: force,
		origin: trusted ? new URL(bundleUrl).origin : undefined
	})
	bus.on('embed:migrate.res', onMigrateRes)
	document.body.append(iframe)
	const win = iframe.contentWindow // null once the iframe is removed

	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		return await new Promise<EmbedMigrateResPayload>((resolve) => {
			timer = setTimeout(() => {
				console.warn('[Migrate] Document upgrade timed out:', resId)
				resolve({ ok: false })
			}, MIGRATE_TIMEOUT_MS)
			if (win) waiting.set(win, resolve)
			else resolve({ ok: false })
		})
	} finally {
		clearTimeout(timer)
		releaseShellEmbed(key)
		if (win) {
			waiting.delete(win)
			releaseClientIdsForWindow(win)
			bus.unregisterApp(win)
		}
		if (waiting.size === 0) bus.off('embed:migrate.res', onMigrateRes)
		iframe.remove()
	}
}

/** Upgrades one document. `replaced`: the local cache was of an earlier version of the document,
 *  and that frame only dropped it. A fresh frame loads the current one, so try once more. */
async function migrateFile(...args: Parameters<typeof migrateInFrame>) {
	const answer = await migrateInFrame(...args)
	return !answer.ok && answer.replaced ? migrateInFrame(...args) : answer
}

/** Every outdated document once. Follows the cursor instead of re-reading the first page: the
 *  server re-reads a document's schema with a delay, so upgraded ones stay listed for a while. */
async function* outdatedFiles({ api, signal, only }: MigrateOptions): AsyncGenerator<File> {
	const seen = new Set<string>()
	let cursor: string | undefined
	do {
		const { data, meta } = await api.files.listPaginated({
			outdated: true,
			limit: PAGE_SIZE,
			cursor
		})
		for (const view of data) {
			if (signal.aborted) return
			const file = convertFileView(view)
			if (seen.has(file.id) || (only && !only.has(file.id))) continue
			seen.add(file.id)
			yield file
		}
		cursor = meta.next
	} while (cursor && !signal.aborted)
}

/**
 * Upgrades every outdated document of `contextIdTag` the user may upgrade, or those in `only`. A
 * failed document is recorded and the run goes on. Never rejects: when the list cannot be read to
 * the end, the documents in flight finish and `listError` is set.
 */
export async function runMigrations(opts: MigrateOptions): Promise<MigrateResult> {
	const result: MigrateResult = {
		done: 0,
		failed: [],
		inUse: [],
		warnings: [],
		skipped: [],
		undecided: [],
		untrusted: [],
		handled: []
	}
	const homeSchemas =
		opts.contextIdTag === opts.homeIdTag ? undefined : await fetchHostDocSchemas(opts.homeIdTag)
	// Shared by the workers: a generator serves concurrent `next()` calls one at a time
	const files = outdatedFiles(opts)

	async function worker() {
		for (;;) {
			let next: IteratorResult<File, void>
			try {
				next = await files.next()
			} catch (err) {
				// The generator is finished by this: the other workers end at their next call
				result.listError ??= err
				return
			}
			if (next.done || opts.signal.aborted) return
			const file = next.value
			const target = migrateTarget(file, opts, homeSchemas)
			if (typeof target === 'string') {
				result[target].push(file.id)
			} else {
				const { ok, inUse, warnings } = await migrateFile(file, target, opts)
				if (ok) {
					result.done++
					if (warnings?.length) {
						result.warnings.push({ file: file.fileName, lines: warnings })
					}
				} else {
					result[inUse ? 'inUse' : 'failed'].push(file.id)
				}
			}
			result.handled.push(file.id)
			opts.onProgress(result.handled.length)
		}
	}

	await Promise.all(Array.from({ length: CONCURRENCY }, worker))
	return result
}

// vim: ts=4
