// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type * as Types from '@cloudillo/core'
import type { ApiClient } from '@cloudillo/core'
import {
	ActionBar,
	Button,
	Center,
	Checkbox,
	Fieldset,
	Logo,
	ProfilePicture,
	Stepper,
	Text,
	useApi,
	useAuth,
	useToast,
	VBox
} from '@cloudillo/react'
import type { ProfileInfo } from '@cloudillo/types'
import { browserSupportsWebAuthn } from '@simplewebauthn/browser'
import { useSetAtom } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Navigate, Outlet, Route, useLocation, useNavigate, useParams } from 'react-router-dom'

import { AuthLayout } from '../auth/AuthLayout.js'
import { useCommunitiesList } from '../context/index.js'
import { useNotifications } from '../notifications/state.js'
import type { UsePWA } from '../pwa.js'
import { feedPath, HOME_BASE } from '../routes.js'
import { subscribeNotifications } from '../settings/notifications.js'
import { registerPasskey } from '../settings/passkey.js'
import { usePushAllowed } from '../settings/settings.js'
import { tourAtom } from '../tour/atoms.js'
import { loadOnboardingCommunity } from './community.js'
import { useOnboardingDraft } from './draft.js'
import { SignInAddress } from './sign-in-address.js'
import { VerifyIdp } from './verify-idp.js'
import { Welcome } from './welcome.js'

// Forward navigation only records the resume gate (`ui.onboarding`) so a full
// reload returns to the right step. Nothing is committed here — the reversible
// wizard defers every side effect to the Extras Finish handler, which also
// clears the gate.
// Build the path for a step, preserving the refId prefix when present so it
// survives reload. refId-less (gate-redirect) callers fall back to the bare
// shape.
function stepPath(refId: string | undefined, step: string) {
	return refId ? `/onboarding/${refId}/${step}` : `/onboarding/${step}`
}

function next(api: ApiClient | null, refId: string | undefined, location: string) {
	const nextPage = location == 'invites' ? 'extras' : null

	if (api) {
		api.settings.update('ui.onboarding', { value: nextPage })
	}
	// Onboarding always finishes at home — the wizard runs on the user's own tenant.
	return nextPage ? stepPath(refId, nextPage) : feedPath(HOME_BASE)
}

/**
 * The community a pending invite grants access to, or undefined when it grants none.
 *
 * INVT covers two unrelated things: a community invite, whose `subject` is
 * "@<community_id_tag>", and a group-chat invite, whose `subject` is a CONV action id (see
 * `tInvtAction` in @cloudillo/types, and CreateGroupDialog). Only the first names a community,
 * so require the "@" or an explicit community `subjectProfile` — a raw action id must never
 * reach `ui.pinned_communities`, where nothing renders it and so nothing can unpin it.
 *
 * CONN names one only when addressed to a community audience; a person-to-person connection
 * has nothing to add to the sidebar.
 */
function communityInviteTarget(a: Types.ActionView): ProfileInfo | undefined {
	if (a.type === 'INVT') {
		if (a.subjectProfile?.type === 'community') return a.subjectProfile
		if (a.subject?.startsWith('@'))
			return (
				a.subjectProfile ?? {
					idTag: a.subject.slice(1),
					name: a.subject.slice(1),
					type: 'community'
				}
			)
		return undefined
	}
	if (a.audience?.type === 'community' && a.audience.idTag) return a.audience
	return undefined
}

// Invites step — presents the operator's auto-connect (CONN) and auto-join
// community invitations (INVT) as default-ON, opt-out toggles held in the
// shared draft, plus a pre-selected "Join a community" card for the operator's
// configured onboarding community folded in at the bottom (suppressed when the
// inviter already invited the user to it). Nothing is accepted here; acceptance happens at Finish.
// The page always has content, so it never auto-advances.
function Invites() {
	const { t } = useTranslation()
	const navigate = useNavigate()
	const { api } = useApi()
	const [auth] = useAuth()
	const { refId } = useParams<{ refId?: string }>()
	const [draft, setDraft] = useOnboardingDraft()
	const [loading, setLoading] = React.useState(true)
	const [conns, setConns] = React.useState<Types.ActionView[]>([])
	const [invts, setInvts] = React.useState<Types.ActionView[]>([])
	// True when an invite already covers the default community, so we suppress
	// the folded-in Cloudillo card to avoid offering it twice.
	const [alreadyInvited, setAlreadyInvited] = React.useState(false)
	// `onboarding.community`, '' when there is none to offer (card hidden, no CONN).
	const [community, setCommunity] = React.useState('')

	React.useEffect(
		function loadInvites() {
			if (!api) return
			let cancelled = false
			;(async function () {
				try {
					const [connList, invtList, community] = await Promise.all([
						api.actions.list({ type: 'CONN', status: ['confirmation'] }),
						api.actions.list({ type: 'INVT', status: ['confirmation'] }),
						loadOnboardingCommunity(api)
					])
					if (cancelled) return
					// Backend default-scopes to this tenant; additionally drop
					// anything the user issued themselves so only genuine inbound
					// invitations are shown.
					const self = auth?.idTag
					const c = (Array.isArray(connList) ? connList : []).filter(
						(a) => a.issuer.idTag !== self
					)
					const i = (Array.isArray(invtList) ? invtList : [])
						.filter((a) => a.issuer.idTag !== self)
						// Group-chat invites ride the same action type (see
						// communityInviteTarget). The wizard is about communities, so they
						// are ignored here entirely — not shown, not accepted, not pinned.
						// They stay pending server-side and surface in the notification
						// inbox afterwards.
						.filter((a) => !!communityInviteTarget(a))
					// Does an existing invite already cover the default community?
					// If so, suppress the folded-in Cloudillo card below.
					const inviteHasDefault =
						i.some((a) => communityInviteTarget(a)?.idTag === community) ||
						c.some((a) => a.audience?.idTag === community)
					setCommunity(community)
					setAlreadyInvited(inviteHasDefault)
					setConns(c)
					setInvts(i)
					// Default every invite ON, but preserve prior toggles when
					// the user returns to this step via Back. Seed the join
					// default-ON when we'll show the Cloudillo card; force it off
					// when the inviter already covered the default community.
					setDraft((d) => {
						const merged = { ...d.invitesChecked }
						// Merged, so a Back-navigation re-run keeps earlier entries.
						const communities = { ...d.inviteCommunities }
						for (const a of [...c, ...i]) {
							if (merged[a.id] === undefined) merged[a.id] = true
						}
						// Only invites that name a community pin anything.
						for (const a of [...c, ...i]) {
							const target = communityInviteTarget(a)
							if (target?.idTag) communities[a.id] = target.idTag
						}
						return {
							...d,
							invitesChecked: merged,
							inviteCommunities: communities,
							community,
							join:
								!community || inviteHasDefault
									? false
									: d.join === undefined
										? true
										: d.join
						}
					})
					setLoading(false)
				} catch (err) {
					console.error('Failed to load onboarding invites:', err)
					if (!cancelled) {
						navigate(next(api, refId, 'invites'), { replace: true })
					}
				}
			})()
			return () => {
				cancelled = true
			}
		},
		[api, navigate, setDraft, refId, auth?.idTag]
	)

	function toggle(actionId: string) {
		setDraft((d) => ({
			...d,
			invitesChecked: { ...d.invitesChecked, [actionId]: !d.invitesChecked[actionId] }
		}))
	}

	function onContinue() {
		navigate(next(api, refId, 'invites'))
	}

	// Skip = decline everything: clear the toggles and the Cloudillo card so
	// Finish accepts nothing.
	function onSkip() {
		setDraft((d) => {
			const cleared = { ...d.invitesChecked }
			for (const a of [...conns, ...invts]) cleared[a.id] = false
			// Both halves of the same keyed state, cleared together so they cannot drift.
			// A later Back re-seeds the record from the loader while `invitesChecked`
			// stays false, so nothing is pinned either way.
			return { ...d, invitesChecked: cleared, inviteCommunities: {}, join: false }
		})
		navigate(next(api, refId, 'invites'))
	}

	if (loading) {
		return (
			<AuthLayout logo={<Logo animated />} title={t("You're in!")}>
				<Text as="p" emphasis="muted" role="status">
					{t('Loading…')}
				</Text>
			</AuthLayout>
		)
	}

	return (
		<AuthLayout
			logo={<Logo />}
			title={t("You're in!")}
			subtitle={
				conns.length || invts.length
					? t('Someone invited you. Choose what to accept — you can change this later.')
					: t('Get started by joining a community.')
			}
			footer={
				/* First reversible step — going back would land on the password
				   screen, so no Back button here. */
				<ActionBar>
					<Button onClick={onSkip}>{t('Skip')}</Button>
					<Button color="primary" onClick={onContinue}>
						{t('Continue')}
					</Button>
				</ActionBar>
			}
		>
			{conns.length > 0 && (
				<Fieldset legend={t('People')}>
					<Text as="p" size="sm" emphasis="muted">
						{t('These people want to connect with you.')}
					</Text>
					<VBox gap={2}>
						{conns.map((a) => (
							<Checkbox
								key={a.id}
								variant="card"
								leading={
									<ProfilePicture
										profile={a.issuer}
										srcTag={a.issuer.idTag}
										small
									/>
								}
								label={t('Connect with {{name}}', {
									name: a.issuer.name || a.issuer.idTag
								})}
								description={a.issuer.idTag}
								checked={!!draft.invitesChecked[a.id]}
								onChange={() => toggle(a.id)}
							/>
						))}
					</VBox>
				</Fieldset>
			)}

			{invts.length > 0 && (
				<Fieldset legend={t('Communities')}>
					<Text as="p" size="sm" emphasis="muted">
						{t("You've been invited to join these communities.")}
					</Text>
					<VBox gap={2}>
						{invts.map((a) => {
							// The loader dropped every invite that names no community.
							const target = communityInviteTarget(a)
							if (!target) return null
							return (
								<Checkbox
									key={a.id}
									variant="card"
									leading={
										<ProfilePicture
											profile={target}
											srcTag={target.idTag}
											small
										/>
									}
									label={t('Join {{name}}', {
										name: target.name || target.idTag
									})}
									description={target.idTag}
									checked={!!draft.invitesChecked[a.id]}
									onChange={() => toggle(a.id)}
								/>
							)
						})}
					</VBox>
				</Fieldset>
			)}

			{!!community && !alreadyInvited && (
				<Fieldset legend={t('Join a community')}>
					<Text as="p" size="sm" emphasis="muted">
						{t('Connect with other users, get help, and stay updated.')}
					</Text>
					<VBox gap={2}>
						<Checkbox
							variant="card"
							leading={
								<ProfilePicture
									profile={{ type: 'community' }}
									srcTag={community}
									small
								/>
							}
							label={community}
							checked={!!draft.join}
							onChange={(e) => setDraft((d) => ({ ...d, join: e.target.checked }))}
						/>
					</VBox>
				</Fieldset>
			)}
		</AuthLayout>
	)
}

// Combined convenience options (notifications + install + passkey). This is the
// wizard's single commit point: the Finish handler applies every deferred
// choice (accept invites, join CONN, notifications, install, passkey), consumes
// the welcome ref, and clears the resume gate. Each step is warn-and-continue
// so one failure never blocks reaching the feed.
function Extras({ pwa }: { pwa: UsePWA }) {
	const { t } = useTranslation()
	const navigate = useNavigate()
	const { api } = useApi()
	const [auth] = useAuth()
	const { error: toastError } = useToast()
	const { load: loadNotifications, loadCounts: loadNotificationCounts } = useNotifications()
	const { loadCommunities, pinCommunities } = useCommunitiesList()
	const setTour = useSetAtom(tourAtom)
	const { refId } = useParams<{ refId?: string }>()
	const [draft, setDraft] = useOnboardingDraft()
	const [finishing, setFinishing] = React.useState(false)
	const [passkeySupported] = React.useState(() => browserSupportsWebAuthn())
	const finishedRef = React.useRef(false)
	const pushAllowed = usePushAllowed()

	const canNotify = pwa.askNotify && pushAllowed
	const canInstall = pwa.doInstall
	const canPasskey = passkeySupported
	const nothingToShow = !canNotify && !canInstall && !canPasskey

	async function finish() {
		if (finishedRef.current) return
		finishedRef.current = true
		setFinishing(true)

		// 1. Accept the invites the user kept checked.
		const toAccept = Object.entries(draft.invitesChecked)
			.filter(([, v]) => v)
			.map(([id]) => id)
		// Only what actually succeeded may be pinned, so track outcomes rather than
		// intentions. `api?.` would resolve to undefined without throwing, counting a
		// missing client as a success and skipping the toast — hence the explicit throw.
		const accepted: string[] = []
		for (const actionId of toAccept) {
			try {
				if (!api) throw new Error('API client unavailable')
				await api.actions.accept(actionId)
				accepted.push(actionId)
			} catch (err) {
				console.error('Failed to accept action', actionId, err)
				toastError(
					t('Some invitations could not be accepted. You can retry in your inbox.')
				)
			}
		}

		// 2. Join the onboarding community (CONN to `onboarding.community`).
		let joined = ''
		if (draft.join && draft.community) {
			try {
				if (!api) throw new Error('API client unavailable')
				await api.actions.create({ type: 'CONN', audienceTag: draft.community })
				joined = draft.community
			} catch (err) {
				console.error('Failed to join community:', err)
				toastError(t('Failed to join community. You can try again later in Settings.'))
			}
		}

		// 2b. Pin the joined communities. loadCommunities() first: favoriteCommunitiesAtom
		// drops pinned idTags missing from communitiesAtom, last loaded before the accepts.
		const pinTags = [
			...accepted
				.map((id) => draft.inviteCommunities[id])
				.filter((tag): tag is string => !!tag),
			...(joined ? [joined] : [])
		]
		if (pinTags.length) {
			try {
				await loadCommunities()
				pinCommunities(pinTags)
			} catch (err) {
				console.warn('Failed to pin joined communities:', err)
			}
		}

		// 3. Convenience options.
		if (draft.enableNotifications && canNotify) {
			try {
				await subscribeNotifications(api, pwa)
			} catch (err) {
				console.error('Failed to enable notifications:', err)
			}
		}
		if (draft.enableInstall && canInstall) {
			try {
				pwa.doInstall?.()
			} catch (err) {
				console.error('Failed to install app:', err)
			}
		}
		if (draft.enablePasskey && canPasskey && api) {
			try {
				await registerPasskey(api)
			} catch (err) {
				// NotAllowedError = user cancelled the OS prompt; skip silently.
				console.error('Failed to register passkey:', err)
				if (err instanceof Error && err.name !== 'NotAllowedError') {
					toastError(t('Could not set up a passkey. You can add one later in Settings.'))
				}
			}
		}

		// 4. Commit: consume the welcome ref and clear the resume gate.
		let gateCleared = false
		if (api) {
			if (refId) {
				try {
					await api.onboarding.complete({ refId })
				} catch (err) {
					console.warn('Failed to complete onboarding (welcome ref):', err)
				}
			}
			try {
				await api.settings.update('ui.onboarding', { value: null })
				gateCleared = true
			} catch (err) {
				console.warn('Failed to clear onboarding gate:', err)
			}
		}

		// 5. Refresh the notification bell from server state now that the gate is
		// cleared. The invites handled in the wizard (accepted ones are gone
		// server-side) were suppressed during onboarding; this loads the true
		// post-onboarding state so the bell never flashes stale, already-handled
		// invitations on the way to the feed.
		try {
			await Promise.all([loadNotifications(), loadNotificationCounts()])
		} catch (err) {
			console.warn('Failed to refresh notifications after onboarding:', err)
		}

		// 6. Done — offer the guided tour once the feed is up. A failed gate clear
		// reruns onboarding next visit, which would offer it again.
		if (gateCleared) setTour('offer')
		navigate(feedPath(HOME_BASE))
	}

	function onBack() {
		navigate(stepPath(refId, 'invites'))
	}

	const [capabilitiesSettled, setCapabilitiesSettled] = React.useState(false)

	// pwa.doInstall only appears after the async `beforeinstallprompt` event, so
	// `nothingToShow` is not trustworthy on the first render. Give the install
	// prompt a moment to arrive before auto-committing and dropping to the feed.
	React.useEffect(() => {
		const id = setTimeout(() => setCapabilitiesSettled(true), 1500)
		return () => clearTimeout(id)
	}, [])

	// Nothing to offer on this device → still run the single commit (invites,
	// join, ref consume) once, then drop to the feed. finish() is idempotent via
	// finishedRef; deps intentionally omitted.
	React.useEffect(() => {
		if (capabilitiesSettled && nothingToShow) finish()
	}, [capabilitiesSettled, nothingToShow])

	if (nothingToShow) {
		return (
			<AuthLayout logo={<Logo animated />} title={t("You're all set!")}>
				<Text as="p" emphasis="muted" role="status">
					{t('Loading…')}
				</Text>
			</AuthLayout>
		)
	}

	return (
		<AuthLayout
			logo={<Logo animated={finishing} />}
			title={t('A couple more things')}
			subtitle={t('optional')}
			footer={
				<ActionBar>
					<Button onClick={onBack} disabled={finishing}>
						{t('Back')}
					</Button>
					<Button
						color="primary"
						onClick={finish}
						loading={finishing}
						disabled={finishing}
					>
						{t('Finish')}
					</Button>
				</ActionBar>
			}
		>
			<VBox gap={2}>
				{auth?.idTag && <SignInAddress idTag={auth.idTag} />}
				{canNotify && (
					<Checkbox
						label={t('Enable notifications')}
						description={t('Know when someone messages you')}
						checked={draft.enableNotifications}
						onChange={(e) =>
							setDraft((d) => ({ ...d, enableNotifications: e.target.checked }))
						}
					/>
				)}
				{canInstall && (
					<Checkbox
						label={t('Add to home screen')}
						description={t('Quick access on your phone')}
						checked={draft.enableInstall}
						onChange={(e) =>
							setDraft((d) => ({ ...d, enableInstall: e.target.checked }))
						}
					/>
				)}
				{canPasskey && (
					<Checkbox
						label={t('Set up a passkey')}
						description={t('Sign in without a password next time')}
						checked={draft.enablePasskey}
						onChange={(e) =>
							setDraft((d) => ({ ...d, enablePasskey: e.target.checked }))
						}
					/>
				)}
			</VBox>
		</AuthLayout>
	)
}

// Legacy routes for backwards compatibility
function Notifications({ pwa: _pwa }: { pwa: UsePWA }) {
	return <Navigate to="/onboarding/extras" />
}

function Install({ pwa: _pwa }: { pwa: UsePWA }) {
	return <Navigate to="/onboarding/extras" />
}

// Note: 'verify-idp' is intentionally excluded from the step indicator. It only
// appears for IDP-typed registrations, runs before the user has set a password,
// and we don't want it to inflate the visible "step X of Y" count for the
// password → invites → extras journey shown to every user. The invites step is
// always present now (it always has content — at minimum the Cloudillo card).
const STEPS = ['welcome', 'invites', 'extras'] as const

// Map an onboarding pathname → step index. verify-idp is intentionally
// excluded from the indicator (returns -1 → indicator hidden). Anything that
// isn't a known trailing step is the welcome page (/onboarding/:refId or legacy
// /onboarding/welcome/:refId) → step 0.
function stepIndexFromPath(pathname: string): number {
	if (/\/extras\/?$/.test(pathname)) return 2
	if (/\/invites\/?$/.test(pathname)) return 1
	if (/\/verify-idp\/?$/.test(pathname)) return -1
	return 0
}

/**
 * The wizard chrome, as the `/onboarding` layout route. A layout route rather than a
 * wrapper around a `<Routes>` tree, which is what keeps the `Stepper` mounted across
 * steps instead of remounting on every navigation. Each step brings its own `AuthLayout`.
 */
function Page() {
	const location = useLocation()
	const currentStep = stepIndexFromPath(location.pathname)

	return (
		<>
			{currentStep >= 0 && (
				<Center className="pt-3">
					<Stepper count={STEPS.length} current={currentStep} />
				</Center>
			)}
			<Outlet />
		</>
	)
}

/**
 * The `/onboarding/…` branch. Context-free and top-level: the backend mails
 * `/onboarding/{ref}` links, and the shape is pinned by the SPA fallback allowlist in
 * `cloudillo-rs/crates/cloudillo/src/routes/static_files.rs`.
 *
 * A plain function, not a component — see `layout.tsx` for why.
 */
export function onboardingRoutes(pwa: UsePWA) {
	return (
		<Route path="onboarding" element={<Page />}>
			{/* refId-scoped steps (refId rides in the URL and survives reload) */}
			<Route path=":refId/verify-idp" element={<VerifyIdp />} />
			<Route path=":refId/invites" element={<Invites />} />
			<Route path=":refId/extras" element={<Extras pwa={pwa} />} />
			{/* refId-less fallbacks for gate/IDP redirects (returning users) */}
			<Route path="verify-idp" element={<VerifyIdp />} />
			<Route path="invites" element={<Invites />} />
			<Route path="extras" element={<Extras pwa={pwa} />} />
			{/* Legacy step routes (static paths; React Router ranks these by
			    specificity over the bare :refId welcome regardless of order) */}
			<Route path="notifications" element={<Notifications pwa={pwa} />} />
			<Route path="install" element={<Install pwa={pwa} />} />
			{/* Legacy welcome-email shape */}
			<Route path="welcome/:refId" element={<Welcome />} />
			{/* Welcome (new email shape): bare /onboarding/:refId. React Router
			    matches by specificity, so the static paths above always win
			    their exact paths; order here is for readability only. */}
			<Route path=":refId" element={<Welcome />} />
		</Route>
	)
}

// vim: ts=4
