// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import '@symbion/opalui'
import '@symbion/opalui/themes/opaque.css'
import '@symbion/opalui/themes/glass.css'
import '@cloudillo/fonts/fonts.css'
import '@cloudillo/react/components.css'
import './style.css'

import { delay, errorMessage, getAppBus } from '@cloudillo/core'
import { initPresence } from '@cloudillo/crdt'
import {
	Alert,
	AppDocBar,
	Button,
	CloseCodeError,
	DialogContainer,
	LoadError,
	LoadingSpinner,
	PresenceProvider,
	Toasts,
	useBusDocInfo,
	useCloudilloEditor,
	useDialog,
	useDocSchemaGate,
	useMigrateMode
} from '@cloudillo/react'

import { isLegacy, mayImport, openWorkbook } from './crdt/open'
import { EmbedApp } from './embed/EmbedApp'
import { embedEditable } from './embed/edit'
import { registerRender } from './embed/render'
import type { AwarenessLike } from './grid/presence'
import { importXlsx, NOT_SYNCED } from './io/xlsx-import'
import type { SheetId } from './model/ids'
import { APP_NAME, CALCILLO_MIN_SCHEMA, CALCILLO_SCHEMA } from './schema'
import { createSheetSession, type Scheduler, type SheetSession } from './session/session'
import { useViewDoc } from './session/view-doc'
import { DocMenu } from './ui/DocMenu'
import { type ImportMessage, importFailure, importWarnings } from './ui/import-message'
import { escapeMarkdown } from './ui/markdown'
import { SheetTabs } from './ui/SheetTabs'
import { Toolbar } from './ui/Toolbar'
import { Workbook } from './ui/Workbook'
import { answerUpgrade, runUpgrade, upgradeDocument } from './upgrade'

/** Without the document after this long, the spinner gives way to a load error */
const LOAD_TIMEOUT_MS = 10_000
/** No sheet: matches nothing (session.axis → undefined) */
const NO_SHEET = '' as SheetId

const timer: Scheduler = (fn) => {
	const h = setTimeout(fn, 0)
	return () => clearTimeout(h)
}

export function CalcilloApp() {
	const { i18n } = useTranslation()
	const editor = useCloudilloEditor(APP_NAME)
	const m = React.useMemo(() => editor.yDoc.getMap<unknown>('m'), [editor.yDoc])
	// Read-only until synced, and for good when the doc's schema is out of our range
	const cloudillo = useDocSchemaGate(editor, m, CALCILLO_SCHEMA, CALCILLO_MIN_SCHEMA)
	const { yDoc, access } = cloudillo
	const { provider, idTag, displayName, authenticated } = editor
	const dialog = useDialog()
	// When the document id changes, the hook reports the previous provider and its `synced` for one
	// more render: opening the new, still empty document then would stamp it
	const synced = editor.synced && provider?.doc === yDoc
	const [session, setSession] = React.useState<SheetSession>()
	const [sheets, setSheets] = React.useState<SheetId[]>([])
	const [active, setActive] = React.useState<SheetId>()
	const [importing, setImporting] = React.useState(false)
	// Pick-view (the host's view picker) runs the normal UI read-only and reports the selection;
	// view mode paints the nav's range bare and may edit cell values in it (`embedEditable`);
	// render and migrate show nothing
	const bus = getAppBus()
	const pickView = bus.pickView
	const renderMode = bus.embedMode === 'render'
	const viewMode = bus.embedded && !pickView && !bus.headless
	// May upgrade, import into and edit the whole document: no embed does, except the headless
	// migration. Value edits in a view embed are gated by `embedEditable` instead
	const writer = access === 'write' && (!bus.embedded || bus.embedMode === 'migrate')

	// `synced` is also true for an offline open from the local cache. This latch is not: it holds
	// the provider that has received the server's state, and survives a later disconnect
	const [syncedProvider, setSyncedProvider] = React.useState<typeof provider>()
	// Connected and up to date now; false again after a disconnect the socket has noticed
	const [online, setOnline] = React.useState(false)
	React.useEffect(() => {
		if (!provider) return setOnline(false)
		const onSync = (isSynced: boolean) => {
			setOnline(isSynced)
			if (isSynced) setSyncedProvider(provider)
		}
		onSync(provider.synced)
		provider.on('sync', onSync)
		return () => provider.off('sync', onSync)
	}, [provider])
	const serverSynced = !!provider && (provider.synced || syncedProvider === provider)
	// For handlers that outlive a render. Not `serverSynced`: after a disconnect the local copy may
	// be behind again
	const providerRef = React.useRef(provider)
	providerRef.current = provider
	const isSynced = () => providerRef.current?.doc === yDoc && providerRef.current.synced
	const migrateMode = bus.embedMode === 'migrate'
	const [upgrading, setUpgrading] = React.useState(false)
	const docInfo = useBusDocInfo()
	const themeKey = `${cloudillo.theme}:${cloudillo.darkMode}`

	// The bus keeps the UI language private; useCloudillo applies it to i18next
	const locale = i18n.resolvedLanguage || i18n.language || 'en'

	// Load-time writes. Keep this effect above `useViewDoc`: the view must see the opened workbook.
	// It runs again when write access or the server sync comes late; only the server's state can
	// tell a blank duplicate sheet from one that others have filled
	const [opened, setOpened] = React.useState(false)
	const [openError, setOpenError] = React.useState<Error>()
	React.useEffect(() => {
		setOpened(false)
		setOpenError(undefined)
		if (!synced || !writer || isLegacy(yDoc, m)) return
		try {
			openWorkbook(yDoc, m, locale, { dropBlank: !!provider?.synced })
			setOpened(true)
		} catch (err) {
			console.error('[Load] opening the workbook failed:', err)
			setOpenError(err instanceof Error ? err : new Error(String(err)))
			const bus = getAppBus()
			if (bus.embedMode === 'migrate') {
				bus.answerMigrate({ ok: false, error: errorMessage(err) })
			}
		}
	}, [yDoc, m, synced, serverSynced, writer])
	useMigrateMode(cloudillo, opened, m)

	// "Upgrade all" of a legacy document, once; `useMigrateMode` answers for every other one
	const migrated = React.useRef(false)
	React.useEffect(() => {
		if (!migrateMode || migrated.current || !synced || !serverSynced || !writer) return
		if (!provider || !isLegacy(yDoc, m)) return
		migrated.current = true
		const bus = getAppBus()
		const run = upgradeDocument({ provider, force: bus.migrateForce }, locale)
		void answerUpgrade(run, provider, bus, i18n.t)
	}, [yDoc, m, synced, serverSynced, writer, provider, migrateMode])

	// Nobody looks at a migration, so it needs no preview
	const view = useViewDoc(yDoc, m, synced && !migrateMode, locale)
	const loadError = openError ?? view.error
	// An in-memory copy of an old document is on screen. The session follows `view` one effect
	// later, so check both
	const legacy = view.legacy || (!!session && session.yDoc !== yDoc)
	const readOnly = !writer || bus.embedded || legacy
	// Not `writer`: a view embed may edit cell values
	const canWriteRef = React.useRef(false)
	canWriteRef.current = access === 'write' && !legacy

	// `locale` only seeds a workbook without one; a language switch must not recreate the session
	const viewDoc = loadError ? undefined : view.doc
	React.useEffect(() => {
		if (!viewDoc) return
		// An offscreen iframe may get no animation frames: a timer runs the slices. They are longer
		// than usual, as background tabs throttle timers too
		const s = createSheetSession(viewDoc, {
			locale,
			canWrite: () => canWriteRef.current,
			...(renderMode && { engine: { sliceMs: 250 }, schedule: timer })
		})
		setSession(s)
		return () => {
			s.dispose()
			setSession(undefined)
		}
	}, [viewDoc])

	// Render mode: answer the host's render requests once the session exists (the bus buffers
	// requests that arrive earlier)
	React.useEffect(() => {
		if (!renderMode) return
		if (loadError) {
			return getAppBus().onRenderRequest(async () => {
				throw loadError
			})
		}
		if (!session) return
		return registerRender(session)
	}, [renderMode, session, loadError])

	// Shell-initiated import (Import → Excel Spreadsheet). Registered on mount, not after `synced`
	// re-renders: the shell pushes once, right at the synced signal, and an unhandled push is
	// dropped. The importer refuses a non-empty doc and replaces the default sheet itself
	React.useEffect(() => {
		const bus = getAppBus()
		return bus.onImportData(async (payload) => {
			// The shell only logs the outcome
			let message: ImportMessage | undefined
			try {
				// bus.access, not the hook's `access`: that one lags until React re-renders
				const canWrite = () => bus.access === 'write' && !bus.embedded
				if (!canWrite()) throw new Error('Import failed')
				// hides the default sheet load-time setup creates while the file is still parsing
				setImporting(true)
				// The push may come before the provider or its first sync
				const deadline = Date.now() + LOAD_TIMEOUT_MS
				while (!isSynced()) {
					if (Date.now() >= deadline) throw new Error(NOT_SYNCED)
					await delay(100)
				}
				// after the sync, which may bring an old document
				if (!mayImport({ writer: canWrite(), yDoc, m })) throw new Error('Import failed')
				const bytes = Uint8Array.from(atob(payload.data), (c) => c.charCodeAt(0))
				const locale = i18n.resolvedLanguage || i18n.language || 'en'
				// The load effect may not have run yet
				openWorkbook(yDoc, m, locale)
				const { warnings } = await importXlsx(yDoc, bytes.buffer, {
					locale,
					isSynced,
					canWrite
				})
				message = importWarnings(i18n.t, warnings)
				bus.notifyImportComplete(true)
			} catch (err) {
				console.error('[Import] xlsx import failed:', err)
				message = importFailure(i18n.t, err)
				bus.notifyImportComplete(false, message[1])
			} finally {
				setImporting(false)
			}
			if (message) await dialog.tell(...message)
		})
	}, [yDoc, m, i18n])

	React.useEffect(() => {
		if (!session) return
		const update = () => setSheets(session.sheetIds())
		update()
		return session.subscribe((dirty) => {
			if (dirty.structure) update()
		})
	}, [session])

	const { headless } = bus
	React.useEffect(() => {
		if (!provider || headless) return
		initPresence(provider.awareness, { idTag, displayName, authenticated })
	}, [provider, headless, idTag, displayName, authenticated])

	// Off in an embed, where the host watches the load. A session that arrives late wins
	const [timedOut, setTimedOut] = React.useState(false)
	const waitingForDoc = !session && !importing && !bus.embedded
	React.useEffect(() => {
		setTimedOut(false)
		if (!waitingForDoc) return
		const timer = setTimeout(() => setTimedOut(true), LOAD_TIMEOUT_MS)
		return () => clearTimeout(timer)
	}, [waitingForDoc])

	const sheetId = active && sheets.includes(active) ? active : sheets[0]

	// The connection stopped for good (no such document, no access): nothing more will load
	if (editor.error && !headless) return <CloseCodeError code={editor.error.code} />

	if (importing) {
		return (
			<div className="c-vbox h-100 justify-content-center align-items-center">
				<LoadingSpinner size="lg" label={i18n.t('Importing spreadsheet…')} />
			</div>
		)
	}
	// nobody looks at it; without a <Workbook> no cell presence is published either
	if (headless) return null
	if (loadError || (!session && timedOut)) {
		return (
			<div className="c-vbox h-100 justify-content-center align-items-center">
				<LoadError
					error={loadError ?? new Error('Spreadsheet load timed out')}
					title={i18n.t("Couldn't open this spreadsheet")}
					onRetry={() => window.location.reload()}
				/>
			</div>
		)
	}
	if (!session) {
		return (
			<div className="c-vbox h-100 justify-content-center align-items-center">
				<LoadingSpinner size="lg" label={i18n.t('Loading spreadsheet…')} />
			</div>
		)
	}
	const lossList = (view.warnings ?? []).map((w) => i18n.t(w))
	const upgrade = async (force: boolean) => {
		if (!provider) return
		setUpgrading(true)
		try {
			await upgradeDocument({ provider, force }, locale)
		} finally {
			setUpgrading(false)
		}
	}
	const askUpgrade = async () => {
		const name = getAppBus().docInfo?.fileName
		const text = [
			name
				? i18n.t(
						'The original stays in the same folder as {{name}}, and you can restore it.',
						{ name: escapeMarkdown(`${name}.original`) }
					)
				: i18n.t(
						'The original stays in the same folder with “.original” added to its name, and you can restore it.'
					),
			i18n.t('Changes made in older versions that have not synced yet will be lost.')
		]
		if (lossList.length) {
			text.push(
				i18n.t('Some content cannot be converted:'),
				lossList.map((w) => `- ${escapeMarkdown(w)}`).join('\n')
			)
		}
		const go = await dialog.confirm(i18n.t('Upgrade this spreadsheet?'), text.join('\n\n'), {
			confirmLabel: i18n.t('Upgrade')
		})
		if (go) await runUpgrade(upgrade, dialog, i18n.t)
	}
	const infoLoading = docInfo?.state === 'loading'
	const mayNotUpgrade = !infoLoading && docInfo?.canConvert === false
	const upgradeNotice =
		view.legacy &&
		writer &&
		serverSynced &&
		(mayNotUpgrade ? (
			<Alert color="warning" className="m-2">
				{i18n.t(
					'This spreadsheet uses an older format and is read-only until its owner or a community leader upgrades it.'
				)}
			</Alert>
		) : (
			<Alert
				color="warning"
				className="m-2"
				actions={
					!infoLoading && (
						<Button
							color="primary"
							disabled={!online || upgrading}
							onClick={() => void askUpgrade()}
						>
							{i18n.t('Upgrade')}
						</Button>
					)
				}
			>
				{i18n.t(
					'This spreadsheet uses an older format and is read-only until you upgrade it.'
				)}
				{lossList.length > 0 && (
					<>
						<div>{i18n.t('Some content cannot be converted:')}</div>
						<ul>
							{lossList.map((w) => (
								<li key={w}>{w}</li>
							))}
						</ul>
					</>
				)}
				{upgrading ? (
					<div>{i18n.t('Upgrading…')}</div>
				) : (
					!online && <div>{i18n.t('Connect to the server to upgrade.')}</div>
				)}
			</Alert>
		))
	// zero sheets (concurrent deletes of the last two): undo or "+" brings a sheet back
	if (!sheetId) {
		const msg = (
			<div className="c-vbox flex-fill justify-content-center align-items-center">
				{i18n.t('This spreadsheet has no sheets')}
			</div>
		)
		if (viewMode) return <div className="c-vbox h-100">{msg}</div>
		return (
			<PresenceProvider source={provider?.awareness}>
				<div className="c-vbox h-100">
					<AppDocBar provider={provider} />
					{upgradeNotice}
					<Toolbar session={session} sheetId={NO_SHEET} readOnly={readOnly} />
					{msg}
					<SheetTabs
						session={session}
						sheets={[]}
						sheetId={NO_SHEET}
						readOnly={readOnly}
						onSelect={setActive}
					/>
				</div>
				<DialogContainer />
				<Toasts />
			</PresenceProvider>
		)
	}
	if (viewMode) {
		return (
			<>
				<EmbedApp
					session={session}
					themeKey={themeKey}
					editable={embedEditable({ access, viewMode, legacy })}
				/>
				<Toasts />
			</>
		)
	}

	return (
		<PresenceProvider source={provider?.awareness}>
			<div className="c-vbox h-100">
				<AppDocBar provider={provider}>
					<DocMenu
						session={session}
						readOnly={readOnly}
						isSynced={isSynced}
						onImporting={setImporting}
					/>
				</AppDocBar>
				{upgradeNotice}
				<Workbook
					session={session}
					sheets={sheets}
					sheetId={sheetId}
					themeKey={themeKey}
					readOnly={readOnly}
					pickView={pickView}
					awareness={provider?.awareness as AwarenessLike | undefined}
					onSheetChange={setActive}
				/>
			</div>
			<DialogContainer />
			<Toasts />
		</PresenceProvider>
	)
}

// vim: ts=4
