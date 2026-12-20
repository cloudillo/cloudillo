// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { MemoryStatus } from '@cloudillo/core'
import {
	Alert,
	Button,
	Disclosure,
	Field,
	HBox,
	IcError,
	IcRefresh,
	IcSuccess,
	IcWarning,
	Input,
	LoadError,
	Panel,
	Progress,
	RadioGroup,
	Table,
	TableCell,
	TableRow,
	Text,
	useApi,
	useToast,
	VBox
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { SettingsDenied, useSettings } from '../settings/settings.js'
import { formatBytes, formatIsoTime } from '../utils.js'

const DB_FILE_MB = 'cache.db_file_mb'
const IDLE_MINUTES = 'cache.idle_minutes'

// Must match the `cache.*` definitions in cloudillo-rs crates/cloudillo-core/src/core_settings.rs
const MAX = { mb: 1024, minutes: 1440 }
const DEFAULTS = { mb: 32, minutes: 60 }

const PRESETS = {
	small: { mb: 8, minutes: 10 },
	balanced: { mb: 32, minutes: 60 },
	fast: { mb: 128, minutes: 240 }
}
type PresetId = keyof typeof PRESETS
const PRESET_IDS = Object.keys(PRESETS) as PresetId[]

export function Memory() {
	const { t } = useTranslation()
	const { api } = useApi()
	const { error: toastError } = useToast()
	const {
		settings,
		setSettings,
		denied,
		error: settingsError,
		refresh
	} = useSettings('cache', { level: 'global' })
	const [status, setStatus] = React.useState<MemoryStatus | undefined>()
	const [error, setError] = React.useState<unknown>()
	const [loading, setLoading] = React.useState(false)
	const [customSelected, setCustomSelected] = React.useState(false)
	const saves = React.useRef<Promise<void>>(Promise.resolve())
	const queued = React.useRef(0)
	const failed = React.useRef(false)

	const load = React.useCallback(async () => {
		if (!api) return
		setLoading(true)
		try {
			setStatus(await api.admin.memoryStatus())
			setError(undefined)
		} catch (err) {
			console.error('Failed to load memory status:', err)
			setError(err)
		} finally {
			setLoading(false)
		}
	}, [api])

	React.useEffect(() => {
		load()
	}, [load])

	// One after another, so two quick choices cannot leave a mix of both stored
	function save(changes: Record<string, number>) {
		if (!api) return
		setSettings((s) => ({ ...s, ...changes }))
		queued.current++
		saves.current = saves.current.then(async () => {
			try {
				for (const [name, value] of Object.entries(changes)) {
					await api.settings.update(name, { value }, { level: 'global' })
				}
			} catch (err) {
				console.error('Failed to update memory settings:', err)
				toastError(t('Failed to save setting. Please try again.'))
				failed.current = true
			}
			// Only the last save reloads, so a reload cannot overwrite a newer choice
			if (queued.current === 1 && failed.current) {
				failed.current = false
				await refresh()
				// A save was added meanwhile: the last one has to reload again
				if (queued.current > 1) failed.current = true
			}
			queued.current--
		})
	}

	if (denied) return <SettingsDenied />

	// The server lists stored values only; the fallbacks are its defaults
	const mb = Number(settings?.[DB_FILE_MB] ?? DEFAULTS.mb)
	const minutes = Number(settings?.[IDLE_MINUTES] ?? DEFAULTS.minutes)
	const preset = PRESET_IDS.find((id) => PRESETS[id].mb === mb && PRESETS[id].minutes === minutes)
	const selected = customSelected ? 'custom' : (preset ?? 'custom')
	// "Small server" must not raise either limit
	const canShrink =
		settings !== undefined &&
		preset !== 'small' &&
		mb >= PRESETS.small.mb &&
		minutes >= PRESETS.small.minutes

	const presetLabels: Record<PresetId, string> = {
		small: t('Small server'),
		balanced: t('Balanced'),
		fast: t('Fast')
	}

	return (
		<VBox gap={3}>
			{error != null && (
				<LoadError
					error={error}
					onRetry={load}
					title={t("Couldn't load memory information")}
				/>
			)}

			{status && (
				<>
					<Verdict
						status={status}
						loading={loading}
						onRefresh={load}
						canShrink={canShrink}
					/>
					<Breakdown status={status} />
					{status.topAccounts && <TopAccounts accounts={status.topAccounts} />}
					<TechnicalDetails status={status} />
				</>
			)}

			{settingsError != null && (
				<LoadError
					error={settingsError}
					onRetry={refresh}
					title={t("Couldn't load these settings")}
				/>
			)}
			{settingsError == null && settings && (
				<Panel title={t('Memory use')}>
					<VBox gap={3}>
						<RadioGroup<PresetId | 'custom'>
							aria-label={t('Memory use')}
							value={selected}
							options={[
								...PRESET_IDS.map((id) => ({
									value: id,
									label: presetLabels[id],
									description: t(
										'Up to {{mb}} MB per open database, closed after {{minutes}} minutes unused',
										PRESETS[id]
									)
								})),
								{
									value: 'custom' as const,
									label: t('Custom'),
									description: t('Choose both numbers yourself.')
								}
							]}
							onChange={(id) => {
								setCustomSelected(id === 'custom')
								if (id !== 'custom')
									save({
										[DB_FILE_MB]: PRESETS[id].mb,
										[IDLE_MINUTES]: PRESETS[id].minutes
									})
							}}
						/>
						{selected === 'custom' && (
							<VBox gap={2}>
								<LimitInput
									label={t('Memory per open database')}
									unit={t('MB')}
									max={MAX.mb}
									value={mb}
									onSave={(value) => {
										// Stay on Custom even if the numbers now match a preset
										setCustomSelected(true)
										save({ [DB_FILE_MB]: value })
									}}
								/>
								<LimitInput
									label={t('Close unused databases after')}
									unit={t('minutes')}
									max={MAX.minutes}
									value={minutes}
									onSave={(value) => {
										setCustomSelected(true)
										save({ [IDLE_MINUTES]: value })
									}}
								/>
							</VBox>
						)}
						<Text size="sm" emphasis="muted">
							{t(
								'Changes apply gradually, as databases are closed and opened again.'
							)}
						</Text>
					</VBox>
				</Panel>
			)}
		</VBox>
	)
}

/** Saves on blur or Enter; an invalid number shows an error and is not sent */
function LimitInput({
	label,
	unit,
	max,
	value,
	onSave
}: {
	label: string
	unit: string
	max: number
	value: number
	onSave: (value: number) => void
}) {
	const { t } = useTranslation()
	const [text, setText] = React.useState(String(value))
	const [invalid, setInvalid] = React.useState(false)

	React.useEffect(() => {
		setText(String(value))
		setInvalid(false)
	}, [value])

	function commit() {
		const n = Number(text)
		const ok = Number.isInteger(n) && n >= 1 && n <= max
		setInvalid(!ok)
		if (ok && n !== value) onSave(n)
	}

	return (
		<Field
			label={label}
			orientation="horizontal"
			error={
				invalid
					? t('Enter a whole number between {{min}} and {{max}}.', { min: 1, max })
					: undefined
			}
		>
			<Input
				type="number"
				min={1}
				max={max}
				step={1}
				trailing={unit}
				value={text}
				onChange={(evt) => setText(evt.target.value)}
				onBlur={commit}
				onKeyDown={(evt) => {
					if (evt.key === 'Enter') commit()
				}}
			/>
		</Field>
	)
}

function percent(part: number, whole: number) {
	return whole > 0 ? (part / whole) * 100 : 0
}

function Verdict({
	status,
	loading,
	onRefresh,
	canShrink
}: {
	status: MemoryStatus
	loading: boolean
	onRefresh: () => void
	canShrink: boolean
}) {
	const { t } = useTranslation()
	const { total, peak, capacity } = status
	const used = capacity && Math.max(0, capacity.bytes - capacity.available)
	const others = used !== undefined && total !== undefined ? Math.max(0, used - total) : undefined

	const refreshButton = (
		<Button variant="soft" icon={<IcRefresh />} loading={loading} onClick={onRefresh}>
			{t('Refresh')}
		</Button>
	)
	const peakLine = peak !== undefined && (
		<Text size="sm" emphasis="muted">
			{t('Highest since the server started ({{time}}): {{size}}', {
				time: formatIsoTime(status.startedAt, 'YYYY-MM-DD HH:mm'),
				size: formatBytes(peak)
			})}
		</Text>
	)

	let verdict: { icon: React.ReactNode; text: string; color: 'success' | 'warning' | 'error' }
	switch (status.status) {
		case 'ok':
			verdict = {
				icon: <IcSuccess size={24} />,
				text: t('Memory is fine'),
				color: 'success'
			}
			break
		case 'low':
			verdict = {
				icon: <IcWarning size={24} />,
				text: t('Memory is getting low'),
				color: 'warning'
			}
			break
		case 'critical':
			verdict = {
				icon: <IcError size={24} />,
				text: t('Memory is almost full'),
				color: 'error'
			}
			break
		default:
			return (
				<Panel title={t('Server memory')} actions={refreshButton}>
					<VBox gap={2}>
						<Text>{t("This information isn't available on this system.")}</Text>
						{total !== undefined && (
							<Text>
								{t('Cloudillo is using {{used}}.', { used: formatBytes(total) })}
							</Text>
						)}
						{peakLine}
					</VBox>
				</Panel>
			)
	}

	const sentences: string[] = []
	if (status.status === 'critical')
		sentences.push(t('The server may slow down, or the system may stop it.'))
	// Without Cloudillo's own figure there is no telling who uses the most
	if (status.status !== 'ok' && total !== undefined && used !== undefined) {
		if (total <= used / 2)
			// In a container the rest may be kernel or shared memory, so do not call it programs
			sentences.push(
				capacity?.kind === 'container'
					? t('Most of the memory in use is not used by Cloudillo.')
					: t('Other programs use most of the memory.')
			)
		else if (canShrink)
			sentences.push(
				t('Choose "Small server" under "Memory use" to make Cloudillo use less.')
			)
	}

	return (
		<Panel title={t('Server memory')} actions={refreshButton}>
			<VBox gap={2}>
				<HBox gap={2} align="center">
					<Text color={verdict.color}>{verdict.icon}</Text>
					<Text size="lg" weight="semibold">
						{verdict.text}
					</Text>
				</HBox>
				<Text>
					{total !== undefined &&
						`${t('Cloudillo is using {{used}}.', { used: formatBytes(total) })} `}
					{capacity &&
						(capacity.kind === 'container'
							? t("This server's limit is {{size}}, with {{free}} free.", {
									size: formatBytes(capacity.bytes),
									free: formatBytes(capacity.available)
								})
							: t('This computer has {{free}} of {{size}} free.', {
									size: formatBytes(capacity.bytes),
									free: formatBytes(capacity.available)
								}))}
				</Text>
				{capacity && used !== undefined && (
					<Progress
						aria-hidden="true"
						value={percent(used, capacity.bytes)}
						color={verdict.color}
					/>
				)}
				{others !== undefined && (
					<Text size="sm" emphasis="muted">
						{capacity?.kind === 'container'
							? t('Other memory counted towards the limit: about {{size}}.', {
									size: formatBytes(others)
								})
							: t('Other programs are using about {{size}}.', {
									size: formatBytes(others)
								})}
					</Text>
				)}
				{peakLine}
				{sentences.length > 0 && (
					<Alert color={verdict.color}>
						<VBox gap={1}>
							{sentences.map((sentence) => (
								<Text key={sentence}>{sentence}</Text>
							))}
						</VBox>
					</Alert>
				)}
			</VBox>
		</Panel>
	)
}

function Breakdown({ status }: { status: MemoryStatus }) {
	const { t } = useTranslation()
	const { total, docCache, openDocs, mainDb, smallCaches } = status
	const everythingElse =
		total !== undefined && docCache && mainDb !== undefined
			? Math.max(0, total - docCache.bytes - openDocs.bytes - mainDb - smallCaches)
			: undefined
	const whole = total ?? (docCache?.bytes ?? 0) + openDocs.bytes + (mainDb ?? 0) + smallCaches

	return (
		<Panel title={t('What Cloudillo is using')}>
			<VBox gap={3}>
				<Part
					label={t('Saved document data kept ready')}
					hint={t('Makes documents open faster. Shrinks when unused.')}
					bytes={docCache?.bytes}
					whole={whole}
					precision="exact"
				/>
				<Part
					label={t('Documents open right now')}
					hint={t(
						'Being viewed or edited: {{docs}}. Notillo, Taskillo and Scanillo documents are not counted.',
						{ docs: openDocs.count }
					)}
					bytes={openDocs.bytes}
					whole={whole}
				/>
				<Part
					label={t('Main database')}
					hint={t('Accounts, posts and file lists.')}
					bytes={mainDb}
					whole={whole}
					precision="max"
				/>
				<Part
					label={t('Small caches')}
					hint={t('Recently used bits of information, kept to answer faster.')}
					bytes={smallCaches}
					whole={whole}
				/>
				{everythingElse !== undefined && (
					<Part
						label={t('Everything else')}
						hint={t('The program itself, and work like resizing images.')}
						bytes={everythingElse}
						whole={whole}
					/>
				)}
			</VBox>
		</Panel>
	)
}

function Part({
	label,
	hint,
	bytes,
	whole,
	precision
}: {
	label: string
	hint: string
	/** Undefined: the server could not read it */
	bytes?: number
	whole: number
	/** Default: an estimate, shown with `~`; `max` is an upper limit */
	precision?: 'exact' | 'max'
}) {
	const { t } = useTranslation()

	function amount(n: number) {
		const size = formatBytes(n)
		if (precision === 'max') return t('up to {{size}}', { size })
		return precision === 'exact' ? size : `~${size}`
	}

	return (
		<VBox gap={1}>
			<HBox gap={2} align="baseline">
				<Text className="flex-fill" weight="medium">
					{label}
				</Text>
				{bytes === undefined ? (
					<Text emphasis="muted">{t('not available')}</Text>
				) : (
					<Text>{amount(bytes)}</Text>
				)}
			</HBox>
			{bytes !== undefined && <Progress aria-hidden="true" value={percent(bytes, whole)} />}
			<Text size="sm" emphasis="muted">
				{hint}
			</Text>
		</VBox>
	)
}

function TopAccounts({ accounts }: { accounts: NonNullable<MemoryStatus['topAccounts']> }) {
	const { t } = useTranslation()

	return (
		<Disclosure variant="panel" summary={t('Which accounts use the most?')}>
			{accounts.length ? (
				<VBox gap={2}>
					<Table
						stack
						aria-label={t('Which accounts use the most?')}
						columns={[t('Name'), t('Saved data'), t('Open documents')]}
					>
						{accounts.map((account) => (
							<TableRow key={account.idTag}>
								<TableCell>{account.name}</TableCell>
								<TableCell>{formatBytes(account.cacheBytes)}</TableCell>
								<TableCell>{account.openDocs}</TableCell>
							</TableRow>
						))}
					</Table>
					<Text size="sm" emphasis="muted">
						{t('Notillo, Taskillo and Scanillo documents are not counted as open.')}
					</Text>
				</VBox>
			) : (
				<Text emphasis="muted">{t('No account has documents in memory right now.')}</Text>
			)}
		</Disclosure>
	)
}

function TechnicalDetails({ status }: { status: MemoryStatus }) {
	const { t } = useTranslation()
	const bytes = (n: number | undefined) =>
		n === undefined ? t('not available') : `${n.toLocaleString()} B`
	const { capacity, docCache, openDocs } = status

	const rows: [string, React.ReactNode][] = [
		[t('Server started'), formatIsoTime(status.startedAt, 'YYYY-MM-DD HH:mm:ss')],
		[t('Process memory (VmRSS)'), bytes(status.total)],
		[t('Peak process memory (VmHWM)'), bytes(status.peak)],
		[
			capacity?.kind === 'container'
				? t('Memory limit (container)')
				: t('Memory size (machine)'),
			bytes(capacity?.bytes)
		],
		[t('Available memory'), bytes(capacity?.available)],
		[t('Document database cache (redb)'), bytes(docCache?.bytes)],
		[t('Open document database files'), docCache?.files ?? t('not available')],
		[t('Open documents'), openDocs.count],
		[t('Open documents, encoded size'), bytes(openDocs.bytes)],
		[t('Main database cache limit (SQLite)'), bytes(status.mainDb)],
		[t('Small caches, estimate'), bytes(status.smallCaches)]
	]

	return (
		<Disclosure variant="panel" summary={t('Technical details')}>
			<Table
				stack
				aria-label={t('Technical details')}
				columns={[t('Measurement'), t('Value')]}
			>
				{rows.map(([label, value]) => (
					<TableRow key={label}>
						<TableCell>{label}</TableCell>
						<TableCell>
							<Text mono>{value}</Text>
						</TableCell>
					</TableRow>
				))}
			</Table>
		</Disclosure>
	)
}

// vim: ts=4
