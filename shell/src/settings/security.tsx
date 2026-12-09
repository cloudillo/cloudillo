// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	type ApiClient,
	type ApiKeyListItem,
	type CreateApiKeyResult,
	errorMessage,
	FetchError,
	getInstanceUrl,
	type ReauthRequest,
	type SigningKey,
	setApiToken,
	type TotpEnrollResult,
	type TotpStatus,
	type WebAuthnCredential
} from '@cloudillo/core'
import {
	ActionBar,
	Alert,
	Badge,
	Button,
	Checkbox,
	CodeBlock,
	Dialog,
	Field,
	HBox,
	IcAdd,
	IcClose,
	IcDelete,
	IcEdit,
	IcRefresh,
	Input,
	InputGroup,
	List,
	ListItem,
	LoadError,
	LoadingSpinner,
	Panel,
	PasswordInput,
	PasswordStrengthBar,
	Text,
	useApi,
	useAuth,
	useDialog,
	useToast,
	VBox
} from '@cloudillo/react'
import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser'
import type { TFunction } from 'i18next'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { AuditCategorySwitches } from '../audit/audit-log.js'
import { deviceName, TotpCodeField, TotpEnrollInfo, webAuthnErrorMessage } from '../auth/auth.js'
import { IcApiKey, IcPasskey } from '../icons.js'
import {
	deleteApiKey as swDeleteApiKey,
	getApiKey as swGetApiKey,
	installToken,
	setApiKey as swSetApiKey
} from '../pwa.js'
import { registerPasskey } from './passkey.js'
import { finishPasswordChange } from './password-change.js'
import { SettingsDenied, SwitchRow, useSettings } from './settings.js'

/** TOTP enroll / status / disable. Hidden while the server's `auth.mfa` is off and the
 *  user has nothing to disable (`GET /auth/totp` carries the mode; users cannot read it). */
export function TwoFactorPanel({
	onStatus,
	onAddPasskey
}: {
	onStatus?: (s: TotpStatus) => void
	onAddPasskey?: () => void
}) {
	const { t } = useTranslation()
	const { api } = useApi()
	const { error: toastError } = useToast()
	const [status, setStatus] = React.useState<TotpStatus>()
	const [enroll, setEnroll] = React.useState<TotpEnrollResult>()
	const [disabling, setDisabling] = React.useState(false)
	const [code, setCode] = React.useState('')
	const [busy, setBusy] = React.useState(false)
	const [justEnrolled, setJustEnrolled] = React.useState(false)

	React.useEffect(
		function reportStatus() {
			if (status) onStatus?.(status)
		},
		[status, onStatus]
	)

	React.useEffect(
		function loadTotp() {
			if (!api) return
			api.auth.getTotp().then(setStatus, (err) => {
				console.error('Failed to load TOTP status:', err)
			})
		},
		[api]
	)

	/** The server answers a bare 403 for a wrong code *and* for a mode that changed under
	 *  us, so `forbidden` is the caller's best guess and the status is re-read on any 403. */
	async function run(fn: (api: ApiClient) => Promise<void>, forbidden: string) {
		if (!api) return
		setBusy(true)
		try {
			await fn(api)
		} catch (err) {
			const isForbidden = err instanceof FetchError && err.httpStatus === 403
			toastError(
				isForbidden ? forbidden : err instanceof Error ? err.message : t('Failed to save')
			)
			if (isForbidden) {
				api.auth.getTotp().then(setStatus, (err) => {
					console.error('Failed to reload TOTP status:', err)
				})
			}
		} finally {
			setBusy(false)
			setCode('')
		}
	}

	if (!status || (status.mode === 'off' && !status.enrolled)) return null

	const codeReady = code.length === 6

	return (
		<Panel
			title={t('Two-factor authentication')}
			description={t(
				'Ask for a code from an authenticator app when you sign in with a password.'
			)}
		>
			<VBox gap={3}>
				<HBox gap={2} align="center">
					{status.enrolled ? (
						<Badge color="success">{t('Enabled')}</Badge>
					) : (
						<Badge>{t('Not enabled')}</Badge>
					)}
					{status.mode === 'required' && (
						<Text size="sm" emphasis="muted">
							{t('Required by the server administrator.')}
						</Text>
					)}
				</HBox>

				{justEnrolled && status.enrolled && (
					<Alert color="info" compact>
						<VBox gap={2}>
							<Text>
								{t(
									'Keep a way back in: add a passkey, or ask your server administrator to reset two-factor if you lose this device.'
								)}
							</Text>
							{onAddPasskey && (
								<HBox>
									<Button size="sm" icon={<IcPasskey />} onClick={onAddPasskey}>
										{t('Add passkey')}
									</Button>
								</HBox>
							)}
						</VBox>
					</Alert>
				)}

				{status.enrolled ? (
					status.mode !== 'required' &&
					status.mode !== 'unknown' &&
					(disabling ? (
						<>
							<TotpCodeField value={code} onChange={setCode} />
							<ActionBar>
								<Button
									onClick={() => {
										setDisabling(false)
										setCode('')
									}}
								>
									{t('Cancel')}
								</Button>
								<Button
									color="error"
									loading={busy}
									disabled={!codeReady}
									onClick={() =>
										run(async (api) => {
											setStatus(await api.auth.totpDisable({ code }))
											setDisabling(false)
										}, t('Invalid code. Please try again.'))
									}
								>
									{t('Disable')}
								</Button>
							</ActionBar>
						</>
					) : (
						<ActionBar>
							<Button color="error" onClick={() => setDisabling(true)}>
								{t('Disable two-factor authentication')}
							</Button>
						</ActionBar>
					))
				) : enroll ? (
					<>
						<TotpEnrollInfo secret={enroll.secret} otpauthUri={enroll.otpauthUri} />
						<TotpCodeField value={code} onChange={setCode} />
						<ActionBar>
							<Button
								onClick={() => {
									setEnroll(undefined)
									setCode('')
								}}
							>
								{t('Cancel')}
							</Button>
							<Button
								color="primary"
								loading={busy}
								disabled={!codeReady}
								onClick={() =>
									run(async (api) => {
										setStatus(await api.auth.totpEnrollConfirm({ code }))
										setEnroll(undefined)
										setJustEnrolled(true)
									}, t('Invalid code. Please try again.'))
								}
							>
								{t('Verify')}
							</Button>
						</ActionBar>
					</>
				) : (
					<ActionBar>
						<Button
							color="primary"
							loading={busy}
							onClick={() =>
								run(async (api) => {
									setEnroll(await api.auth.totpEnrollStart())
								}, t('Two-factor authentication is not available right now.'))
							}
						>
							{t('Enable')}
						</Button>
					</ActionBar>
				)}
			</VBox>
		</Panel>
	)
}

/** Profile signing keys: list, rotate, revoke verify-only keys. Owner-only on the server. */
function SigningKeysPanel() {
	const { t } = useTranslation()
	const { api } = useApi()
	const dialog = useDialog()
	const { error: toastError } = useToast()
	const [keys, setKeys] = React.useState<SigningKey[]>()

	const loadKeys = React.useCallback(
		async function loadKeys() {
			if (!api) return
			try {
				setKeys(await api.auth.listSigningKeys())
			} catch (err) {
				// Owner-only endpoint: other users simply get no panel
				if (err instanceof FetchError && err.httpStatus === 403) return
				toastError(errorMessage(err))
			}
		},
		[api, toastError]
	)

	React.useEffect(() => {
		void loadKeys()
	}, [loadKeys])

	async function run(action: () => Promise<unknown>) {
		try {
			await action()
		} catch (err) {
			toastError(errorMessage(err))
		}
		await loadKeys()
	}

	async function rotateKey() {
		if (!api) return
		const confirmed = await dialog.confirm(
			t('Rotate signing key?'),
			t(
				'A new key will sign your actions from now on. The current key becomes verify-only, so everything signed with it stays valid.'
			),
			{ confirmLabel: t('Rotate') }
		)
		if (confirmed) await run(() => api.auth.rotateSigningKey())
	}

	async function revokeKey(keyId: string) {
		if (!api) return
		const confirmed = await dialog.confirm(
			t('Revoke signing key?'),
			t(
				'Actions signed with this key will no longer verify at other servers. This cannot be undone.'
			),
			{ color: 'error', confirmLabel: t('Revoke') }
		)
		if (confirmed) await run(() => api.auth.revokeSigningKey(keyId))
	}

	if (!keys) return null
	return (
		<Panel
			title={t('Signing keys')}
			description={t('Keys that sign your actions so other servers can verify them.')}
			actions={
				<Button size="sm" icon={<IcRefresh />} onClick={rotateKey}>
					{t('Rotate key')}
				</Button>
			}
		>
			<List variant="divided">
				{keys.map((key) => (
					<ListItem
						key={key.keyId}
						leading={<IcApiKey />}
						title={
							<>
								{key.keyId}{' '}
								{key.status === 'active' ? (
									<Badge size="sm" color="success" className="ms-1">
										{t('Active')}
									</Badge>
								) : key.status === 'verifyOnly' ? (
									<Badge size="sm" className="ms-1">
										{t('Verify-only')}
									</Badge>
								) : (
									<Badge size="sm" color="error" className="ms-1">
										{t('Revoked')}
									</Badge>
								)}
							</>
						}
						subtitle={t('Created {{date}}', {
							date: new Date(key.createdAt).toLocaleDateString()
						})}
						trailing={
							key.status === 'verifyOnly' && (
								<Button
									variant="ghost"
									size="sm"
									className="danger-hover"
									icon={<IcDelete />}
									aria-label={t('Revoke')}
									onClick={() => revokeKey(key.keyId)}
								/>
							)
						}
					/>
				))}
			</List>
		</Panel>
	)
}

/** Tenant-level audit category choice; the categories come from the owner's audit list */
function AuditCategoriesPanel() {
	const { t } = useTranslation()
	const { api } = useApi()
	const { error: toastError } = useToast()
	const [auth] = useAuth()
	// The tenant category setting is SADM-only on the server
	const isSiteAdmin = !!auth?.roles?.includes('SADM')
	const [tenantCategories, setTenantCategories] = React.useState<string[]>()
	const [globalCategories, setGlobalCategories] = React.useState<string[]>([])

	React.useEffect(() => {
		if (!api) return
		api.auth.listAudit({ limit: 1 }).then(
			(res) => {
				setTenantCategories(res.data.tenantCategories)
				setGlobalCategories(res.data.globalCategories)
			},
			(err) => {
				// Owner-only endpoint: other users simply get no panel
				if (err instanceof FetchError && err.httpStatus === 403) return
				toastError(errorMessage(err))
			}
		)
	}, [api, toastError])

	async function saveCategories(next: string[]) {
		if (!api) return
		await api.settings.update('audit.tenant_categories', { value: next })
		setTenantCategories(next)
	}

	if (!tenantCategories) return null
	return (
		<Panel
			title={t('Security log')}
			description={
				isSiteAdmin
					? t('Choose which extra security events are logged for your account.')
					: t(
							'Security events logged for your account. The server administrator chooses the categories.'
						)
			}
		>
			<AuditCategorySwitches
				enabled={tenantCategories}
				locked={globalCategories}
				readOnly={!isSiteAdmin}
				onSave={saveCategories}
			/>
		</Panel>
	)
}

interface ScopeDef {
	value: string
	label: string
	description: string
}

const getAvailableScopes = (t: TFunction): ScopeDef[] => [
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
	}
]

function scopeLabel(t: TFunction, scope: string): string {
	return getAvailableScopes(t).find((s) => s.value === scope)?.label ?? scope
}

// Scope checkboxes shared by the create and edit dialogs (submitted with the form → Checkbox)
interface ScopeChecklistProps {
	scopes: ScopeDef[]
	selected: string[]
	onToggle: (scope: string) => void
}

function ScopeChecklist({ scopes, selected, onToggle }: ScopeChecklistProps) {
	const { t } = useTranslation()

	return (
		<VBox gap={2} role="group" aria-label={t('Permissions')}>
			<Text emphasis="strong">{t('Permissions')}</Text>
			<Text size="sm" emphasis="muted">
				{t('Leave all unchecked for full access.')}
			</Text>
			{scopes.map((scope) => (
				<Checkbox
					key={scope.value}
					checked={selected.includes(scope.value)}
					onChange={() => onToggle(scope.value)}
					label={scope.label}
					description={scope.description}
				/>
			))}
		</VBox>
	)
}
interface ReauthOptions {
	description?: string
	allowWithMfa?: boolean
}
type ReauthPrompt = (opts?: ReauthOptions) => Promise<ReauthRequest | undefined>

/** Re-authentication the server requires for an unscoped API key or a new passkey (403
 *  without it): the password or a fresh passkey assertion. For API keys it is refused outright
 *  while TOTP is enrolled or MFA is required; the prompt option `allowWithMfa` (passkey
 *  enrollment) skips that, and its `description` overrides the hook's default.
 *  Render the returned node; the prompt resolves `undefined` when the user cancels. */
function useReauth(description?: string): [React.ReactNode, ReauthPrompt] {
	const { t } = useTranslation()
	const { api } = useApi()
	const resolveRef = React.useRef<(reauth: ReauthRequest | undefined) => void>(undefined)
	const [open, setOpen] = React.useState(false)
	const [password, setPassword] = React.useState('')
	// undefined until `getTotp` answers; on failure the server decides
	const [refused, setRefused] = React.useState<boolean | undefined>()
	const [error, setError] = React.useState<string>()
	const [opts, setOpts] = React.useState<ReauthOptions>({})

	const prompt = React.useCallback<ReauthPrompt>(
		(nextOpts = {}) => {
			// A still-pending caller is settled as cancelled
			resolveRef.current?.(undefined)
			setOpts(nextOpts)
			setPassword('')
			setError(undefined)
			setOpen(true)
			if (nextOpts.allowWithMfa) {
				setRefused(false)
			} else {
				setRefused(undefined)
				api?.auth.getTotp().then(
					(status) =>
						setRefused(
							status.enrolled ||
								status.mode === 'required' ||
								status.mode === 'unknown'
						),
					() => setRefused(false)
				)
			}
			return new Promise((resolve) => {
				resolveRef.current = resolve
			})
		},
		[api]
	)

	function finish(reauth: ReauthRequest | undefined) {
		setOpen(false)
		setPassword('')
		resolveRef.current?.(reauth)
		resolveRef.current = undefined
	}

	async function onPasskey() {
		if (!api) return
		setError(undefined)
		try {
			const challenge = await api.auth.getWebAuthnLoginChallenge()
			const response = await startAuthentication({
				optionsJSON: challenge.options as Parameters<
					typeof startAuthentication
				>[0]['optionsJSON']
			})
			finish({ webauthn: { token: challenge.token, response } })
		} catch (err) {
			const msg = webAuthnErrorMessage(err, t)
			if (msg) setError(msg)
		}
	}

	const canSubmit = refused === false && !!password
	const node = (
		<Dialog
			open={open}
			onClose={() => finish(undefined)}
			title={t('Confirm your identity')}
			description={
				opts.description ??
				description ??
				t('Creating a full-access API key requires re-authentication.')
			}
			onSubmit={() => {
				if (canSubmit) finish({ password })
			}}
			footer={
				<ActionBar>
					<Button onClick={() => finish(undefined)}>{t('Cancel')}</Button>
					{!refused && browserSupportsWebAuthn() && (
						<Button icon={<IcPasskey />} onClick={onPasskey}>
							{t('Use passkey')}
						</Button>
					)}
					<Button type="submit" color="primary" disabled={!canSubmit}>
						{t('Confirm')}
					</Button>
				</ActionBar>
			}
		>
			<VBox gap={3}>
				{error && <Alert color="error">{error}</Alert>}
				{refused ? (
					<Alert color="error">
						{t(
							'Full-access API keys are unavailable while two-factor authentication is enabled or required. Choose at least one scope instead.'
						)}
					</Alert>
				) : (
					<Field label={t('Password')}>
						<PasswordInput
							autoComplete="current-password"
							value={password}
							onChange={(evt) => setPassword(evt.target.value)}
						/>
					</Field>
				)}
			</VBox>
		</Dialog>
	)
	return [node, prompt]
}

// Create API Key Modal
interface CreateApiKeyModalProps {
	open: boolean
	onClose: () => void
	onCreated: (result: CreateApiKeyResult) => void
}

export function CreateApiKeyModal({ open, onClose, onCreated }: CreateApiKeyModalProps) {
	const { t } = useTranslation()
	const { api } = useApi()
	const availableScopes = React.useMemo(() => getAvailableScopes(t), [t])
	const [name, setName] = React.useState('')
	const [selectedScopes, setSelectedScopes] = React.useState<string[]>([])
	const [isSubmitting, setIsSubmitting] = React.useState(false)
	const [error, setError] = React.useState<string | undefined>()
	const [reauthDialog, promptReauth] = useReauth()

	React.useEffect(() => {
		if (open) {
			setName('')
			setSelectedScopes([])
			setError(undefined)
		}
	}, [open])

	function toggleScope(scope: string) {
		setSelectedScopes((prev) =>
			prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
		)
	}

	async function handleCreate() {
		if (!api) return
		setIsSubmitting(true)
		setError(undefined)

		// Server-side, write access requires read in the same protocol family.
		// Auto-add the matching read scope so users don't have to think about it.
		const finalScopes = new Set(selectedScopes)
		if (finalScopes.has('carddav:write')) finalScopes.add('carddav:read')
		if (finalScopes.has('caldav:write')) finalScopes.add('caldav:read')

		try {
			let reauth: ReauthRequest | undefined
			if (finalScopes.size === 0) {
				reauth = await promptReauth()
				if (!reauth) return
			}
			const result = await api.auth.createApiKey({
				name: name || undefined,
				scopes: finalScopes.size > 0 ? Array.from(finalScopes).join(',') : undefined,
				reauth
			})
			onCreated(result)
			onClose()
		} catch (err: unknown) {
			if (err instanceof Error) {
				setError(err.message)
			} else {
				setError(t('Failed to create API key'))
			}
		} finally {
			setIsSubmitting(false)
		}
	}

	return (
		<>
			{reauthDialog}
			<Dialog
				open={open}
				onClose={onClose}
				title={t('Create API Key')}
				footer={
					<ActionBar>
						<Button onClick={onClose}>{t('Cancel')}</Button>
						<Button color="primary" loading={isSubmitting} onClick={handleCreate}>
							{t('Create API Key')}
						</Button>
					</ActionBar>
				}
			>
				<VBox gap={3}>
					{error && <Alert color="error">{error}</Alert>}

					<Field label={t('Name (optional)')}>
						<Input
							placeholder={t('e.g., CI pipeline')}
							value={name}
							onChange={(e) => setName(e.target.value)}
						/>
					</Field>

					<ScopeChecklist
						scopes={availableScopes}
						selected={selectedScopes}
						onToggle={toggleScope}
					/>
				</VBox>
			</Dialog>
		</>
	)
}

// Edit API Key Modal
interface EditApiKeyModalProps {
	open: boolean
	apiKey: ApiKeyListItem | undefined
	onClose: () => void
	onSaved: () => void
}

// Convert an ISO time → "YYYY-MM-DD" in the user's local timezone for <input type="date">.
function expiresAtToDateInput(expiresAt: string | undefined): string {
	if (!expiresAt) return ''
	const d = new Date(expiresAt)
	const y = d.getFullYear()
	const m = String(d.getMonth() + 1).padStart(2, '0')
	const day = String(d.getDate()).padStart(2, '0')
	return `${y}-${m}-${day}`
}

// Convert "YYYY-MM-DD" → ISO time at end-of-day in the user's *local*
// timezone. This matches the UX of "valid through this date where I am";
// near the international date line the resulting instant can land on a
// different UTC calendar day, which is acceptable as long as the server
// compares against the timestamp (not a UTC calendar date).
function dateInputToExpiresAt(value: string): string | null {
	if (!value) return null
	return new Date(`${value}T23:59:59`).toISOString()
}

function EditApiKeyModal({ open, apiKey, onClose, onSaved }: EditApiKeyModalProps) {
	const { t } = useTranslation()
	const { api } = useApi()
	const availableScopes = React.useMemo(() => getAvailableScopes(t), [t])
	const [name, setName] = React.useState('')
	const [selectedScopes, setSelectedScopes] = React.useState<string[]>([])
	const [expiresAtInput, setExpiresAtInput] = React.useState('')
	const [isSubmitting, setIsSubmitting] = React.useState(false)
	const [error, setError] = React.useState<string | undefined>()
	const [reauthDialog, promptReauth] = useReauth()

	React.useEffect(() => {
		if (open && apiKey) {
			setName(apiKey.name ?? '')
			setSelectedScopes(apiKey.scopes?.split(',').filter(Boolean) ?? [])
			setExpiresAtInput(expiresAtToDateInput(apiKey.expiresAt))
			setError(undefined)
		}
	}, [open, apiKey])

	function toggleScope(scope: string) {
		setSelectedScopes((prev) =>
			prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]
		)
	}

	async function handleSave() {
		if (!api || !apiKey) return
		setIsSubmitting(true)
		setError(undefined)

		// Server-side, write access requires read in the same protocol family.
		// Auto-add the matching read scope so users don't have to think about it.
		const finalScopes = new Set(selectedScopes)
		if (finalScopes.has('carddav:write')) finalScopes.add('carddav:read')
		if (finalScopes.has('caldav:write')) finalScopes.add('caldav:read')

		// Only send expiresAt if the date part changed — avoids overwriting the
		// original second-precision timestamp when the user didn't touch the field.
		const originalInput = expiresAtToDateInput(apiKey.expiresAt)
		const expiresAtChanged = expiresAtInput !== originalInput

		try {
			// Widening a scoped key to full access needs the same re-auth as creating one
			let reauth: ReauthRequest | undefined
			if (finalScopes.size === 0 && apiKey.scopes) {
				reauth = await promptReauth()
				if (!reauth) return
			}
			await api.auth.updateApiKey(apiKey.id, {
				name: name || null,
				scopes: finalScopes.size > 0 ? Array.from(finalScopes).join(',') : null,
				...(expiresAtChanged && { expiresAt: dateInputToExpiresAt(expiresAtInput) }),
				reauth
			})
			onSaved()
		} catch (err: unknown) {
			if (err instanceof Error) {
				setError(err.message)
			} else {
				setError(t('Failed to update API key'))
			}
		} finally {
			setIsSubmitting(false)
		}
	}

	return (
		<>
			{reauthDialog}
			<Dialog
				open={open}
				onClose={onClose}
				title={t('Edit API key')}
				footer={
					<ActionBar>
						<Button onClick={onClose}>{t('Cancel')}</Button>
						<Button color="primary" loading={isSubmitting} onClick={handleSave}>
							{t('Save changes')}
						</Button>
					</ActionBar>
				}
			>
				<VBox gap={3}>
					{error && <Alert color="error">{error}</Alert>}

					<Field label={t('Name (optional)')}>
						<Input
							placeholder={t('e.g., CI pipeline')}
							value={name}
							onChange={(e) => setName(e.target.value)}
						/>
					</Field>

					<Field
						label={t('Expires (optional)')}
						hint={
							expiresAtInput
								? t('Key is valid until the end of this day.')
								: t('No expiration — the key is valid until revoked.')
						}
					>
						<InputGroup>
							<Input
								type="date"
								className="flex-fill pe-4"
								value={expiresAtInput}
								min={expiresAtToDateInput(new Date().toISOString())}
								onChange={(e) => setExpiresAtInput(e.target.value)}
							/>
							{expiresAtInput && (
								// biome-ignore lint/plugin/no-raw-intrinsic: ds-allow: .c-input-clear has no component
								<button
									type="button"
									className="c-input-clear"
									aria-label={t('Clear expiry')}
									onClick={() => setExpiresAtInput('')}
								>
									<IcClose />
								</button>
							)}
						</InputGroup>
					</Field>

					<ScopeChecklist
						scopes={availableScopes}
						selected={selectedScopes}
						onToggle={toggleScope}
					/>
				</VBox>
			</Dialog>
		</>
	)
}

// One row in the DAV setup helper (CardDAV or CalDAV).
interface DavSetupRowProps {
	label: string
	idTag: string
	plaintextKey: string
	hint: string
	comingSoon?: boolean
}

function DavSetupRow({ label, idTag, plaintextKey, hint, comingSoon }: DavSetupRowProps) {
	const { t } = useTranslation()
	const serverUrl = `${getInstanceUrl(idTag)}/dav/principal/`

	return (
		<Panel padding={3}>
			<VBox gap={2}>
				<HBox align="center">
					<Text emphasis="strong" className="flex-fill">
						{label}
					</Text>
					{comingSoon && (
						<Badge size="sm" title={t('Server support not yet available')}>
							{t('Coming soon')}
						</Badge>
					)}
				</HBox>
				<VBox gap={1}>
					<Text size="sm">{t('Server URL')}</Text>
					<CodeBlock copyable>{serverUrl}</CodeBlock>
				</VBox>
				<VBox gap={1}>
					<Text size="sm">{t('Username')}</Text>
					<CodeBlock copyable>cloudillo</CodeBlock>
					<Text size="sm" emphasis="muted">
						{t('Any value works — the server ignores the username.')}
					</Text>
				</VBox>
				<VBox gap={1}>
					<Text size="sm">{t('Password')}</Text>
					<CodeBlock copyable>{plaintextKey}</CodeBlock>
				</VBox>
				<Text size="sm" emphasis="muted">
					{hint}
				</Text>
			</VBox>
		</Panel>
	)
}

// API Key Created Modal (one-time plaintext key display)
interface ApiKeyCreatedModalProps {
	open: boolean
	result: CreateApiKeyResult | null
	onClose: () => void
}

function ApiKeyCreatedModal({ open, result, onClose }: ApiKeyCreatedModalProps) {
	const { t } = useTranslation()
	const [auth] = useAuth()

	if (!result) return null

	const scopes = result.scopes?.split(',').filter(Boolean)
	const hasCardDav = scopes?.some((s) => s.startsWith('carddav:'))
	const hasCalDav = scopes?.some((s) => s.startsWith('caldav:'))
	const idTag = auth?.idTag

	return (
		<Dialog
			open={open}
			onClose={onClose}
			dismissable={false}
			size="md"
			icon={<IcApiKey />}
			title={t('API Key Created')}
			footer={
				<ActionBar>
					<Button color="primary" onClick={onClose}>
						{t("I've saved the key")}
					</Button>
				</ActionBar>
			}
		>
			<VBox gap={3}>
				<Alert color="warning" title={t('Save this key now!')}>
					{t('This key will only be shown once. Store it securely.')}
				</Alert>

				<VBox gap={1}>
					<Text emphasis="strong">{t('API Key')}</Text>
					<CodeBlock copyable>{result.plaintextKey}</CodeBlock>
				</VBox>

				{scopes && scopes.length > 0 && (
					<VBox gap={1}>
						<Text emphasis="strong">{t('Scopes')}</Text>
						<HBox gap={1} wrap>
							{scopes.map((scope) => (
								<Badge key={scope} size="sm">
									{scopeLabel(t, scope)}
								</Badge>
							))}
						</HBox>
					</VBox>
				)}

				{(hasCardDav || hasCalDav) && idTag && (
					<VBox gap={2}>
						<Text emphasis="strong">{t('Connect a DAV client')}</Text>
						{hasCardDav && (
							<DavSetupRow
								label={t('CardDAV (contacts)')}
								idTag={idTag}
								plaintextKey={result.plaintextKey}
								hint={t(
									'Apple Contacts → Internet Accounts → Other / Thunderbird → Address Book → New CardDAV / DAVx⁵ → Add account.'
								)}
							/>
						)}
						{hasCalDav && (
							<DavSetupRow
								label={t('CalDAV (calendars)')}
								idTag={idTag}
								plaintextKey={result.plaintextKey}
								hint={t(
									'Apple Calendar → Add Account → Other / Thunderbird → New Calendar → On the Network / DAVx⁵ → Add account.'
								)}
							/>
						)}
					</VBox>
				)}
			</VBox>
		</Dialog>
	)
}

export function SecuritySettings() {
	const { t } = useTranslation()
	const [auth, setAuth] = useAuth()
	const { api } = useApi()
	const dialog = useDialog()
	const { settings, onSettingChange, denied, error, refresh } = useSettings(['sec', 'auth'])
	// auth.remember_days is PermissionLevel::Admin: listed to every owner, writable by SADM only.
	// Only the remember-days field reads settings, so its load state gates that field alone.
	const isSiteAdmin = !!auth?.roles?.includes('SADM')

	// Password change state
	const [currentPassword, setCurrentPassword] = React.useState('')
	const [newPassword, setNewPassword] = React.useState('')
	const [confirmNewPassword, setConfirmNewPassword] = React.useState('')
	const [passwordError, setPasswordError] = React.useState<string | undefined>()

	// WebAuthn state
	const [passkeys, setPasskeys] = React.useState<WebAuthnCredential[]>([])
	const [passkeysError, setPasskeysError] = React.useState<unknown>()
	const [passkeyDescription, setPasskeyDescription] = React.useState('')
	const [isAddingPasskey, setIsAddingPasskey] = React.useState(false)
	const [webAuthnSupported] = React.useState(() => browserSupportsWebAuthn())

	// API Key state
	const [apiKeys, setApiKeys] = React.useState<ApiKeyListItem[]>([])
	const [apiKeysError, setApiKeysError] = React.useState<unknown>()
	const [stayLoggedIn, setStayLoggedIn] = React.useState(false)
	const [totpBlocks, setTotpBlocks] = React.useState(false)
	const onTotpStatus = React.useCallback((s: TotpStatus) => {
		setTotpBlocks(s.enrolled || s.mode === 'required' || s.mode === 'unknown')
	}, [])
	const stayLoggedInBlocked = !stayLoggedIn && totpBlocks
	const [currentDeviceKeyPrefix, setCurrentDeviceKeyPrefix] = React.useState<string | undefined>()

	// Modal state
	const [showCreateModal, setShowCreateModal] = React.useState(false)
	const [showKeyCreatedModal, setShowKeyCreatedModal] = React.useState(false)
	const [createdKeyResult, setCreatedKeyResult] = React.useState<CreateApiKeyResult | null>(null)
	const [reauthDialog, promptReauth] = useReauth(
		t('Keeping you logged in on this device requires re-authentication.')
	)
	const [editingKey, setEditingKey] = React.useState<ApiKeyListItem | undefined>()

	// Load passkeys and API keys on mount
	React.useEffect(
		function loadCredentials() {
			if (!api) return
			loadPasskeys()
			loadApiKeys()
			checkStayLoggedIn()
		},
		[api]
	)

	async function loadPasskeys() {
		if (!api) return
		try {
			const credentials = await api.auth.listWebAuthnCredentials()
			setPasskeys(credentials)
			setPasskeysError(undefined)
		} catch (err) {
			console.error('Failed to load passkeys:', err)
			setPasskeysError(err)
		}
	}

	async function loadApiKeys() {
		if (!api) return
		try {
			const keys = await api.auth.listApiKeys()
			setApiKeys(keys)
			setApiKeysError(undefined)
		} catch (err) {
			console.error('Failed to load API keys:', err)
			setApiKeysError(err)
		}
	}

	async function checkStayLoggedIn() {
		const storedKey = await swGetApiKey()
		setStayLoggedIn(!!storedKey)
		if (storedKey) {
			setCurrentDeviceKeyPrefix(storedKey.substring(0, 8))
		} else {
			setCurrentDeviceKeyPrefix(undefined)
		}
	}

	async function addPasskey() {
		if (!api) return
		const reauth = await promptReauth({
			description: t('Adding a passkey requires re-authentication.'),
			allowWithMfa: true
		})
		if (!reauth) return
		setIsAddingPasskey(true)

		try {
			await registerPasskey(api, passkeyDescription || undefined, reauth)

			setPasskeyDescription('')
			await loadPasskeys()

			await dialog.tell(
				t('Passkey added'),
				t('Your passkey has been registered successfully.')
			)
		} catch (err: unknown) {
			console.error('Failed to add passkey:', err)
			// NotAllowedError means user cancelled - don't show error
			if (err instanceof Error && err.name !== 'NotAllowedError') {
				await dialog.tell(t('Error'), err.message || t('Failed to add passkey'))
			}
		} finally {
			setIsAddingPasskey(false)
		}
	}

	async function deletePasskey(credentialId: string) {
		if (!api) return

		const confirmed = await dialog.confirm(
			t('Delete passkey?'),
			t(
				'This passkey will be permanently removed. You may lose access to your account if this is your only authentication method.'
			),
			{ color: 'error', confirmLabel: t('Delete') }
		)

		if (!confirmed) return

		try {
			await api.auth.deleteWebAuthnCredential(credentialId)
			await loadPasskeys()
		} catch (err: unknown) {
			if (err instanceof Error) {
				await dialog.tell(t('Error'), err.message || t('Failed to delete passkey'))
			}
		}
	}

	async function deleteApiKey(keyId: string, keyPrefix: string) {
		if (!api) return

		// Check if this is the current device's key
		const isCurrentDevice = currentDeviceKeyPrefix === keyPrefix

		const confirmed = await dialog.confirm(
			t('Delete API key?'),
			isCurrentDevice
				? t(
						'This is the API key for this device. Deleting it will log you out on next visit.'
					)
				: t('This API key will be permanently revoked.'),
			{ color: 'error', confirmLabel: t('Delete') }
		)

		if (!confirmed) return

		try {
			await api.auth.deleteApiKey(keyId)
			if (isCurrentDevice) {
				await swDeleteApiKey()
				setStayLoggedIn(false)
				setCurrentDeviceKeyPrefix(undefined)
			}
			await loadApiKeys()
		} catch (err: unknown) {
			if (err instanceof Error) {
				await dialog.tell(t('Error'), err.message || t('Failed to delete API key'))
			}
		}
	}

	async function toggleStayLoggedIn(enabled: boolean) {
		if (!api) return

		if (enabled) {
			// Show security warning
			const confirmed = await dialog.confirm(
				t('Enable stay logged in?'),
				t(
					'This will create an API key stored on this device. Only use this on trusted devices. Anyone with access to this device will be able to access your account.'
				),
				{ confirmLabel: t('Enable') }
			)

			if (!confirmed) return
			const reauth = await promptReauth()
			if (!reauth) return

			try {
				// Create API key with device info as name
				const result = await api.auth.createApiKey({
					name: deviceName(),
					reauth
				})

				// Store the plaintext key in SW encrypted storage
				await swSetApiKey(result.plaintextKey)
				setStayLoggedIn(true)
				setCurrentDeviceKeyPrefix(result.plaintextKey.substring(0, 8))
				await loadApiKeys()
			} catch (err: unknown) {
				if (err instanceof Error) {
					await dialog.tell(t('Error'), err.message || t('Failed to create API key'))
				}
			}
		} else {
			// Find and delete the API key for this device. Fetch a fresh list
			// from the server — the `apiKeys` state can be stale if another
			// session rotated keys, and a stale find() would silently leak an
			// active server-side key while we delete only the local SW copy.
			if (currentDeviceKeyPrefix) {
				try {
					const freshKeys = await api.auth.listApiKeys()
					setApiKeys(freshKeys)
					const matchingKey = freshKeys.find(
						(k) => k.keyPrefix === currentDeviceKeyPrefix
					)
					if (matchingKey) {
						await api.auth.deleteApiKey(matchingKey.id)
					}
				} catch (err) {
					// Dropping only the local copy would leave an active server-side
					// key nobody can see or revoke from this device. Keep both and
					// let the user retry.
					console.error('Failed to delete API key:', err)
					await dialog.tell(
						t('Error'),
						err instanceof Error && err.message
							? err.message
							: t('Failed to remove the API key from the server. Please try again.')
					)
					return
				}
			}

			await swDeleteApiKey()
			setStayLoggedIn(false)
			setCurrentDeviceKeyPrefix(undefined)
			await loadApiKeys()
		}
	}

	function handleApiKeyCreated(result: CreateApiKeyResult) {
		setCreatedKeyResult(result)
		setShowKeyCreatedModal(true)
		loadApiKeys()
	}

	async function onChangePassword() {
		if (!api) return
		setPasswordError(undefined)
		try {
			// Older sessions and remembered-kind keys die with the change; user keys ("Stay logged
			// in") survive. Ask for a fresh remembered key when this device holds any key, and
			// settle which kind it was from the key list afterwards.
			const storedKey = await swGetApiKey()
			const res = await api.auth.changePassword({
				currentPassword,
				newPassword,
				...(storedKey ? { remember: true, deviceName: deviceName() } : {})
			})
			const prefix = await finishPasswordChange(res, storedKey, {
				setApiToken,
				setAuth,
				installToken,
				listApiKeys: () => api.auth.listApiKeys(),
				deleteApiKey: (id) => api.auth.deleteApiKey(id),
				storeKey: swSetApiKey,
				forgetKey: () => swDeleteApiKey()
			})
			setCurrentDeviceKeyPrefix(prefix)
			setStayLoggedIn(!!prefix)
			await loadApiKeys()
			setCurrentPassword('')
			setNewPassword('')
			setConfirmNewPassword('')
			await dialog.tell(
				t('Password changed'),
				t('Your password has been changed successfully.')
			)
		} catch (err) {
			setPasswordError(err instanceof Error ? err.message : t('Failed to change password'))
		}
	}

	return (
		<>
			{reauthDialog}
			<Panel title={t('Change password')}>
				<VBox gap={2}>
					<Field
						label={t('Current password')}
						orientation="horizontal"
						id="sec-current-password"
					>
						<PasswordInput
							id="sec-current-password"
							name="sec.current_password"
							autoComplete="current-password"
							value={currentPassword}
							onChange={(evt) => {
								setCurrentPassword(evt.target.value)
								setPasswordError(undefined)
							}}
						/>
					</Field>
					<Field label={t('New password')} orientation="horizontal" id="sec-new-password">
						<PasswordInput
							id="sec-new-password"
							name="sec.new_password"
							autoComplete="new-password"
							value={newPassword}
							onChange={(evt) => {
								setNewPassword(evt.target.value)
								setPasswordError(undefined)
							}}
						/>
					</Field>
					<PasswordStrengthBar password={newPassword} align="right" />
					<Field
						label={t('Confirm new password')}
						orientation="horizontal"
						id="sec-confirm-new-password"
						error={
							confirmNewPassword && newPassword !== confirmNewPassword
								? t('Passwords do not match')
								: undefined
						}
					>
						<PasswordInput
							id="sec-confirm-new-password"
							name="sec.confirm_new_password"
							autoComplete="new-password"
							value={confirmNewPassword}
							onChange={(evt) => {
								setConfirmNewPassword(evt.target.value)
								setPasswordError(undefined)
							}}
						/>
					</Field>
					{passwordError && <Alert color="error">{passwordError}</Alert>}
					<ActionBar>
						<Button
							color="primary"
							disabled={
								!currentPassword ||
								!newPassword ||
								!confirmNewPassword ||
								newPassword !== confirmNewPassword ||
								newPassword.length < 8
							}
							onClick={onChangePassword}
						>
							{t('Change password')}
						</Button>
					</ActionBar>
				</VBox>
			</Panel>

			{webAuthnSupported && (
				<Panel
					title={t('Passkeys')}
					description={t(
						'Use biometric authentication or security keys for passwordless login.'
					)}
				>
					{!!passkeysError && passkeys.length === 0 && (
						<LoadError
							error={passkeysError}
							onRetry={loadPasskeys}
							title={t("Couldn't load passkeys")}
						/>
					)}
					{passkeys.length > 0 && (
						<List variant="divided">
							{passkeys.map((pk) => (
								<ListItem
									key={pk.credentialId}
									leading={<IcPasskey />}
									title={pk.description}
									trailing={
										<Button
											variant="ghost"
											size="sm"
											className="danger-hover"
											icon={<IcDelete />}
											aria-label={t('Delete passkey')}
											onClick={() => deletePasskey(pk.credentialId)}
										/>
									}
								/>
							))}
						</List>
					)}

					<InputGroup className="mt-3">
						<Input
							aria-label={t('Passkey name (optional)')}
							placeholder={t('Passkey name (optional)')}
							value={passkeyDescription}
							onChange={(e) => setPasskeyDescription(e.target.value)}
						/>
						<Button
							color="primary"
							icon={<IcAdd />}
							loading={isAddingPasskey}
							onClick={addPasskey}
						>
							{t('Add passkey')}
						</Button>
					</InputGroup>
				</Panel>
			)}

			<TwoFactorPanel
				onStatus={onTotpStatus}
				onAddPasskey={webAuthnSupported ? addPasskey : undefined}
			/>

			<Panel title={t('Stay logged in')}>
				<List variant="divided">
					<SwitchRow
						checked={stayLoggedIn}
						disabled={stayLoggedInBlocked}
						onChange={(e) => toggleStayLoggedIn(e.target.checked)}
						label={t('Keep me logged in on this device')}
						description={
							stayLoggedInBlocked
								? t(
										'Not available while two-factor authentication is on. Use "Remember me on this device" when you sign in instead.'
									)
								: undefined
						}
					/>
				</List>
				<Alert color="warning" compact>
					{t(
						'Only enable this on personal, trusted devices. The login credentials will be stored locally.'
					)}
				</Alert>
				{isSiteAdmin && denied && <SettingsDenied />}
				{isSiteAdmin && !denied && !!error && (
					<LoadError
						error={error}
						onRetry={refresh}
						title={t("Couldn't load these settings")}
					/>
				)}
				{isSiteAdmin && !denied && !error && !settings && <LoadingSpinner />}
				{isSiteAdmin && !denied && !error && settings && (
					<Field
						label={t('Remember devices for (days)')}
						orientation="horizontal"
						hint={t(
							'How long a kept login stays valid on a device. 0 turns "stay logged in" off.'
						)}
					>
						<Input
							className="w-sm"
							name="auth.remember_days"
							type="number"
							min="0"
							value={String(settings['auth.remember_days'] ?? 30)}
							onChange={onSettingChange}
						/>
					</Field>
				)}
			</Panel>

			<Panel
				title={t('API Keys')}
				description={t(
					'API keys allow programmatic access or keeping devices logged in. Revoking a key will revoke its access.'
				)}
				actions={
					<Button
						color="primary"
						size="sm"
						icon={<IcAdd />}
						onClick={() => setShowCreateModal(true)}
					>
						{t('Create API key')}
					</Button>
				}
			>
				{apiKeysError && apiKeys.length === 0 ? (
					<LoadError
						error={apiKeysError}
						onRetry={loadApiKeys}
						title={t("Couldn't load API keys")}
					/>
				) : apiKeys.length === 0 ? (
					<Text emphasis="muted">{t('No API keys yet.')}</Text>
				) : (
					<List variant="divided">
						{apiKeys.map((key) => {
							const isCurrentDevice = currentDeviceKeyPrefix === key.keyPrefix
							const scopes = key.scopes?.split(',').filter(Boolean)
							return (
								<ListItem
									key={key.id}
									leading={<IcApiKey />}
									title={
										<>
											{key.name || t('Unnamed key')}{' '}
											{scopes && scopes.length > 0 ? (
												scopes.map((scope) => (
													<Badge key={scope} size="sm" className="ms-1">
														{scopeLabel(t, scope)}
													</Badge>
												))
											) : (
												<Badge size="sm" color="success" className="ms-1">
													{t('Full access')}
												</Badge>
											)}
										</>
									}
									subtitle={
										<>
											{key.keyPrefix}...
											{isCurrentDevice && (
												<Text color="primary" className="ms-2">
													({t('this device')})
												</Text>
											)}
											{key.expiresAt &&
												(Date.parse(key.expiresAt) < Date.now() ? (
													<Text color="error" className="ms-2">
														{t('Expired {{date}}', {
															date: new Date(
																key.expiresAt
															).toLocaleDateString()
														})}
													</Text>
												) : (
													<Text className="ms-2">
														{t('Expires {{date}}', {
															date: new Date(
																key.expiresAt
															).toLocaleDateString()
														})}
													</Text>
												))}
										</>
									}
									trailing={
										<HBox gap={2}>
											<Button
												variant="ghost"
												size="sm"
												icon={<IcEdit />}
												aria-label={t('Edit API key')}
												onClick={() => setEditingKey(key)}
											/>
											<Button
												variant="ghost"
												size="sm"
												className="danger-hover"
												icon={<IcDelete />}
												aria-label={t('Delete API key')}
												onClick={() => deleteApiKey(key.id, key.keyPrefix)}
											/>
										</HBox>
									}
								/>
							)
						})}
					</List>
				)}
			</Panel>

			<SigningKeysPanel />

			<AuditCategoriesPanel />

			<CreateApiKeyModal
				open={showCreateModal}
				onClose={() => setShowCreateModal(false)}
				onCreated={handleApiKeyCreated}
			/>

			<ApiKeyCreatedModal
				open={showKeyCreatedModal}
				result={createdKeyResult}
				onClose={() => {
					setShowKeyCreatedModal(false)
					setCreatedKeyResult(null)
				}}
			/>

			<EditApiKeyModal
				open={!!editingKey}
				apiKey={editingKey}
				onClose={() => setEditingKey(undefined)}
				onSaved={() => {
					setEditingKey(undefined)
					loadApiKeys()
				}}
			/>
		</>
	)
}

// vim: ts=4
