// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { FetchError, fetchAll, type MemoryStatus, type TenantView } from '@cloudillo/core'
import {
	Alert,
	Button,
	Card,
	Grid,
	HBox,
	IcCommunity,
	IcGoTo,
	IcPerson,
	IcSettings,
	List,
	ListItem,
	Panel,
	Text,
	useApi,
	useAuth,
	VBox
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { useBackgroundTask } from '../hooks/useBackgroundTask.js'
import {
	IcAvailable,
	IcDatabase,
	IcInvitation,
	IcMail,
	IcPeople,
	IcTrash,
	IcUnavailable
} from '../icons.js'
import { HOME_BASE, settingsPath, siteAdminPath } from '../routes.js'
import { useSettings } from '../settings/settings.js'

interface Ref {
	id: string
	type: string
	description?: string
	createdAt: Date
	expiresAt?: Date
	count?: number
}

export function AdminOverview() {
	const { t } = useTranslation()
	const { api } = useApi()
	const [auth] = useAuth()
	const gc = useBackgroundTask()
	const db = useBackgroundTask()

	// Settings
	const { settings: emailSettings } = useSettings('email')

	// Data
	const [tenants, setTenants] = React.useState<TenantView[]>([])
	const [invitations, setInvitations] = React.useState<Ref[]>([])
	const [loading, setLoading] = React.useState(true)
	const [memory, setMemory] = React.useState<MemoryStatus['status']>()

	// Load data
	React.useEffect(
		function loadData() {
			if (!auth || !api) return

			async function load() {
				setLoading(true)
				try {
					const [tenantsRes, refsRes] = await Promise.all([
						fetchAll((cursor) => api!.admin.listTenants({ cursor })),
						api!.refs.list({ type: 'register' })
					])
					setTenants(tenantsRes || [])
					setInvitations(
						Array.isArray(refsRes)
							? refsRes.map((ref) => ({
									...ref,
									createdAt: new Date(ref.createdAt),
									expiresAt: ref.expiresAt ? new Date(ref.expiresAt) : undefined
								}))
							: []
					)
				} catch (err) {
					console.error('Failed to load admin data:', err)
				} finally {
					setLoading(false)
				}
			}
			load()
		},
		[auth, api]
	)

	// On its own, so a failure costs only the memory warning
	React.useEffect(
		function loadMemory() {
			if (!auth || !api) return
			api.admin
				.memoryStatus()
				.then((res) => setMemory(res.status))
				.catch((err) => console.error('Failed to load memory status:', err))
		},
		[auth, api]
	)

	// Calculate stats
	const emailSettingsLoaded = emailSettings !== undefined
	const emailConfigured = emailSettings?.['email.enabled'] && emailSettings?.['email.smtp.host']
	const pendingInvitations = invitations.filter(
		(inv) => (inv.count ?? 0) > 0 && (!inv.expiresAt || new Date(inv.expiresAt) > new Date())
	)
	const personalProfiles = tenants.filter((t) => t.type !== 'community')
	const communityProfiles = tenants.filter((t) => t.type === 'community')

	// Server-wide and fire-and-forget: the outcome arrives on the WS bus, toasted by
	// `useGcNotifications` / `useDbMaintenanceNotifications`.
	// The backend answers 409 `E-CORE-CONFLICT` while any sweep runs, the nightly one included.
	function handleRunGc() {
		if (!api) return
		return gc.run({
			title: t('Run Garbage Collection'),
			confirm: t(
				'This deletes unreferenced files, blobs and scratch data across the whole server. It runs in the background and may take several minutes. Continue?'
			),
			started: t('Running garbage collection'),
			call: () => api.admin.runGc(),
			errorMessage: (err) =>
				err instanceof FetchError && err.is('E-CORE-CONFLICT')
					? t('Another garbage collection is in progress. Try again when it finishes.')
					: undefined
		})
	}

	// The metadata database is one file shared by every tenant.
	function handleOptimizeDb() {
		if (!api) return
		return db.run({
			title: t('Optimize Database'),
			confirm: t(
				'This merges search index segments and reclaims unused disk space across the whole server. It runs in the background and may briefly slow down writes. Continue?'
			),
			started: t('Optimizing database'),
			call: () => api.admin.dbMaintenance()
		})
	}

	return (
		<>
			{/* Critical Setup Warnings - only show after settings are loaded */}
			{emailSettingsLoaded && !emailConfigured && (
				<Alert
					color="warning"
					className="animate-fade-slide-up"
					title={t('Email Not Configured')}
					actions={
						<Button color="primary" href={siteAdminPath('email')}>
							{t('Configure')}
						</Button>
					}
				>
					{t('Password resets and email notifications will not work')}
				</Alert>
			)}

			{(memory === 'low' || memory === 'critical') && (
				<Alert
					color={memory === 'critical' ? 'error' : 'warning'}
					className="animate-fade-slide-up"
					title={
						memory === 'critical'
							? t('Memory is almost full')
							: t('Memory is getting low')
					}
					actions={
						<Button color="primary" href={siteAdminPath('memory')}>
							{t('View')}
						</Button>
					}
				>
					{memory === 'critical'
						? t('The server may slow down, or the system may stop it.')
						: t('See what is using it and how to use less.')}
				</Alert>
			)}

			{/* Stats Overview */}
			<Panel title={t('Overview')} className="animate-fade-slide-up stagger-1">
				<Grid min="140px" gap={3}>
					{/* Profiles card with breakdown */}
					<StatCard
						value={loading ? '...' : tenants.length}
						label={t('Profiles')}
						icon={<IcPeople size={20} />}
					>
						{!loading && (
							<HBox gap={3} justify="center" className="mt-2">
								<Text size="sm" emphasis="muted">
									<IcPerson size={14} /> {personalProfiles.length}
								</Text>
								<Text size="sm" emphasis="muted">
									<IcCommunity size={14} /> {communityProfiles.length}
								</Text>
							</HBox>
						)}
					</StatCard>
					<StatCard
						value={loading ? '...' : pendingInvitations.length}
						label={t('Pending Invitations')}
						icon={<IcInvitation size={20} />}
					/>
					<StatCard
						value={
							!emailSettingsLoaded ? (
								'...'
							) : emailConfigured ? (
								<IcAvailable size={24} className="text-success" />
							) : (
								<IcUnavailable size={24} className="text-warning" />
							)
						}
						label={t('Email')}
						icon={<IcMail size={20} />}
					/>
				</Grid>
			</Panel>

			<Panel title={t('Troubleshooting')} className="animate-fade-slide-up stagger-2">
				<List variant="divided">
					<ListItem
						leading={<IcTrash size={24} />}
						title={t('Run Garbage Collection')}
						subtitle={t(
							'Delete unreferenced files and reclaim storage. Affects the whole server.'
						)}
						trailing={
							<Button variant="soft" onClick={handleRunGc} loading={gc.busy}>
								{t('Run')}
							</Button>
						}
					/>
					<ListItem
						leading={<IcDatabase size={24} />}
						title={t('Optimize Database')}
						subtitle={t(
							'Compact the search index and reclaim unused disk space. Affects the whole server.'
						)}
						trailing={
							<Button variant="soft" onClick={handleOptimizeDb} loading={db.busy}>
								{t('Optimize')}
							</Button>
						}
					/>
				</List>
			</Panel>

			{/* Personal Settings Link */}
			<Card
				className="animate-fade-slide-up stagger-3"
				// `AdminOverview` only ever renders under `~` — the SiteAdmin chrome
				// redirects any other context.
				href={settingsPath(HOME_BASE)}
			>
				<HBox gap={3} align="center" className="p-2">
					<IcSettings className="text-primary" size={24} />
					<VBox className="flex-fill">
						<Text weight="medium">{t('Personal Settings')}</Text>
						<Text size="sm" emphasis="muted">
							{t('Configure your personal account settings')}
						</Text>
					</VBox>
					<IcGoTo className="text-muted" />
				</HBox>
			</Card>
		</>
	)
}

interface StatCardProps {
	value: React.ReactNode
	label: string
	icon: React.ReactNode
	children?: React.ReactNode
}

function StatCard({ value, label, icon, children }: StatCardProps) {
	return (
		<Card>
			<VBox align="center" gap={1}>
				<Text emphasis="muted">{icon}</Text>
				<Text size="2xl" weight="semibold">
					{value}
				</Text>
				<Text size="sm" emphasis="muted">
					{label}
				</Text>
				{children}
			</VBox>
		</Card>
	)
}

// vim: ts=4
