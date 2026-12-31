// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The notification kind registry: one entry per backend `kind` decides the icon, the
 * category (filter tabs, settings), the text, the click target and the buttons. The bell,
 * the notifications page and the toasts all render through `getKind()`.
 */

import { parseChannel } from '@cloudillo/react'
import {
	type ActionView,
	isFileId,
	isIdTag,
	type Notification,
	tConnectAction
} from '@cloudillo/types'
import * as T from '@symbion/runtype'
import type { TFunction } from 'i18next'
import type { IconType } from 'react-icons'

import {
	IcCalendar,
	IcCertificate,
	IcConnect,
	IcFiles,
	IcFollow,
	IcHeart,
	IcIdTag,
	IcInvitation,
	IcLogin,
	IcMessage,
	IcNotifications,
	IcPost,
	IcSecurity,
	IcStorage,
	IcSystemTheme
} from '../icons.js'
import { getHandlersForContentType } from '../manifest-registry.js'
import {
	appPath,
	type CtxBase,
	communityCreatePath,
	feedPath,
	filesPath,
	HOME_BASE,
	messagesPath,
	profilePath,
	settingsPath,
	viewPath
} from '../routes.js'
import { formatBytes } from '../utils.js'

const SHARED_FILES = filesPath(HOME_BASE, { view: 'shared' })
const BADGE_SETTINGS = settingsPath(HOME_BASE, 'badges')

export type NotificationCategory =
	| 'connections'
	| 'files'
	| 'invites'
	| 'mentions'
	| 'social'
	| 'calendar'
	| 'system'
	| 'signins'
	| 'security'
	| 'other'

/** Tab / settings order; the notifications page shows only categories present in the rows. */
export const CATEGORIES: {
	key: NotificationCategory
	icon: IconType
	label: (t: TFunction) => string
}[] = [
	{ key: 'connections', icon: IcConnect, label: (t) => t('Connections') },
	{ key: 'files', icon: IcFiles, label: (t) => t('Files') },
	{ key: 'invites', icon: IcInvitation, label: (t) => t('Invitations') },
	{ key: 'mentions', icon: IcIdTag, label: (t) => t('Mentions') },
	{ key: 'social', icon: IcHeart, label: (t) => t('Social') },
	{ key: 'calendar', icon: IcCalendar, label: (t) => t('Calendar') },
	{ key: 'system', icon: IcSystemTheme, label: (t) => t('System') },
	{ key: 'signins', icon: IcLogin, label: (t) => t('Sign-ins') },
	{ key: 'security', icon: IcSecurity, label: (t) => t('Security') },
	{ key: 'other', icon: IcNotifications, label: (t) => t('Other') }
]

export interface KindAction {
	label: string
	run: () => unknown
	primary?: boolean
	danger?: boolean
}

export interface KindOps {
	accept(actionId: string, opts?: { parentId?: string }): Promise<boolean>
	reject(actionId: string): Promise<boolean>
	archive(n: Notification): unknown
	navigate(path: string): void
	switchTo(idTag: string): Promise<unknown>
	/** Folder picker; resolves the folder id (`'__root__'` at Home), or undefined when cancelled. */
	pickFolder(): Promise<string | undefined>
	/** The active context's path base, for building hrefs. */
	base: CtxBase
	t: TFunction
}

export interface NotificationKind {
	icon: IconType
	category: NotificationCategory
	/** default true */
	toast?: boolean
	/** Buttons depend on the referenced action's status (`n.ref` is the action id). */
	decision?: boolean
	/** `a`: the referenced action of a decision kind, when loaded. */
	render(n: Notification, t: TFunction, a?: ActionView): { title: string; body?: string }
	href?(n: Notification, ctx: { base: CtxBase }): string | undefined
	/** `a`: undefined while the action loads, null when its fetch failed. */
	actions?(n: Notification, a: ActionView | null | undefined, ops: KindOps): KindAction[]
}

/** The note sent along with a connection request or an invitation. */
export function inviteMessage(action: ActionView): string | undefined {
	const c = action.content
	if (typeof c === 'string') return c
	if (action.type === 'CONN') {
		// A bare message or `{ msg?, roles? }`
		const res = T.decode(tConnectAction.props.content, c, { unknownFields: 'drop' })
		return T.isOk(res) && typeof res.ok === 'object' ? res.ok.msg : undefined
	}
	if (action.type !== 'INVT' && action.type !== 'PRINVT') return undefined
	return (c as { message?: string } | undefined)?.message
}

function str(v: unknown): string | undefined {
	return typeof v === 'string' && v ? v : undefined
}

function archiveAction(n: Notification, ops: KindOps): KindAction {
	return { label: ops.t('Dismiss'), run: () => ops.archive(n) }
}

/** Accept / Reject while the action awaits confirmation, nothing while it loads, else Dismiss. */
function decisionActions(
	n: Notification,
	a: ActionView | null | undefined,
	ops: KindOps,
	opts?: { onAccepted?: () => unknown; extra?: (id: string) => KindAction[] }
): KindAction[] {
	if (n.ref && a === undefined) return []
	if (!n.ref || a?.status !== 'confirmation') return [archiveAction(n, ops)]
	const id = n.ref
	const onAccepted = opts?.onAccepted
	return [
		{
			label: ops.t('Accept'),
			primary: true,
			run: async () => {
				if ((await ops.accept(id)) && onAccepted) await onAccepted()
			}
		},
		...(opts?.extra?.(id) ?? []),
		{ label: ops.t('Reject'), danger: true, run: () => ops.reject(id) }
	]
}

/** "wants to join ~x" / "invited you to ~x at T" for knocks and invitations into a room */
function roomText(n: Notification, t: TFunction, a?: ActionView): string | undefined {
	const { tenant, name: room } = parseChannel(str(n.data.subject) ?? '')
	if (!tenant || !room) return undefined
	if (n.kind === 'action.SUBS') return t('wants to join ~{{room}}', { room })
	return t('invited you to ~{{room}} at {{tenant}}', {
		room,
		tenant: a?.subjectProfile?.name || tenant
	})
}

/** A kind with Dismiss as its only button. */
const withRender = (
	icon: IconType,
	category: NotificationCategory,
	render: NotificationKind['render'],
	extra?: Partial<NotificationKind>
): NotificationKind => ({
	icon,
	category,
	render,
	actions: (n, _a, ops) => [archiveAction(n, ops)],
	...extra
})

/** `withRender` with a fixed title and `data.snippet` as the body. */
const simple = (
	icon: IconType,
	category: NotificationCategory,
	title: (t: TFunction) => string,
	extra?: Partial<NotificationKind>
): NotificationKind =>
	withRender(icon, category, (n, t) => ({ title: title(t), body: str(n.data.snippet) }), extra)

/** Feed link for a post; `root` is peer-supplied, so it must be a safe single path segment. */
const postHref: NotificationKind['href'] = (n, { base }) => {
	const root = str(n.data.root)
	return isFileId(root) ? feedPath(base, root) : undefined
}

/**
 * `security.apikey*`: the Access keys page of the tenant whose inbox carries the notification.
 * A notification has no tenant field; the inbox is the active context's, so `base` is it.
 */
function apiKeysHref(_n: Notification, { base }: { base: CtxBase }): string {
	return settingsPath(base, 'keys')
}

const KINDS: Record<string, NotificationKind> = {
	'action.CONN': {
		decision: true,
		icon: IcConnect,
		category: 'connections',
		render: (n, t, a) => ({
			title:
				n.data.subType === 'DEL'
					? t('User disconnected, or refused to connect')
					: a?.status === 'active'
						? t('is now a connection')
						: a?.status === 'rejected'
							? t('Connection request declined')
							: t('Wants to connect'),
			body: a && n.data.subType !== 'DEL' ? inviteMessage(a) : undefined
		}),
		href: (n, { base }) => (n.actor ? profilePath(base, n.actor) : undefined),
		actions: (n, a, ops) =>
			n.data.subType === 'DEL' ? [archiveAction(n, ops)] : decisionActions(n, a, ops)
	},
	'action.FSHR': {
		decision: true,
		icon: IcFiles,
		category: 'files',
		render: (n, t, a) => ({
			title:
				a?.status === 'confirmation'
					? t('Wants to share a file with you')
					: t('Shared a file with you'),
			body: str(n.data.fileName)
		}),
		href: () => SHARED_FILES,
		actions: (n, a, ops) => {
			if (n.ref && (a === undefined || a?.status === 'confirmation')) {
				// No parentId on Accept: the backend files it into the shared folder ('__shared__')
				return decisionActions(n, a, ops, {
					extra: (id) => [
						{
							label: ops.t('Accept to…'),
							run: async () => {
								const parentId = await ops.pickFolder()
								if (parentId) await ops.accept(id, { parentId })
							}
						}
					]
				})
			}
			if (a?.status !== 'active' && n.data.autoAccepted !== true) {
				return [archiveAction(n, ops)]
			}
			const res: KindAction[] = []
			const contentType = (a?.content as { contentType?: string } | undefined)?.contentType
			if (isFileId(a?.subject) && n.actor) {
				const resId = `${n.actor}:${a.subject}`
				const app = contentType ? getHandlersForContentType(contentType)[0] : undefined
				res.push({
					label: ops.t('Open file'),
					primary: true,
					run: () =>
						ops.navigate(
							app
								? appPath(ops.base, app.manifest.id, resId)
								: viewPath(ops.base, resId)
						)
				})
			}
			res.push(
				{
					label: ops.t('Add to folder'),
					run: () => ops.navigate(SHARED_FILES)
				},
				archiveAction(n, ops)
			)
			return res
		}
	},
	'action.INVT': {
		decision: true,
		icon: IcInvitation,
		category: 'invites',
		render: (n, t, a) => ({
			title:
				roomText(n, t, a) ??
				(str(n.data.subject)?.startsWith('@')
					? t('Invited you to join this community')
					: t('Invited you to join this group')),
			body: a ? inviteMessage(a) : undefined
		}),
		actions: (n, a, ops) => {
			const subject = str(n.data.subject) ?? a?.subject
			return decisionActions(n, a, ops, {
				onAccepted: async () => {
					if (!subject) return
					if (subject.startsWith('@')) {
						// Community invite: switch into the community (lands on its feed).
						// Non-fatal — the invite is already accepted. Room channels
						// (`@tenant~room`) fail `isIdTag` and are skipped.
						const tag = subject.slice(1)
						if (!isIdTag(tag)) return
						try {
							await ops.switchTo(tag)
						} catch (err) {
							console.error('Failed to switch context:', err)
						}
					} else if (isFileId(subject)) {
						ops.navigate(messagesPath(ops.base, subject))
					}
				}
			})
		}
	},
	'action.PRINVT': {
		decision: true,
		icon: IcInvitation,
		category: 'invites',
		render: (_n, t, a) => ({
			title: t('Invited you to create a community'),
			body: a ? inviteMessage(a) : undefined
		}),
		actions: (n, a, ops) =>
			decisionActions(n, a, ops, {
				onAccepted: () => {
					const refId = (a?.content as { refId?: string } | undefined)?.refId
					ops.navigate(
						communityCreatePath(
							ops.base,
							undefined,
							refId ? { invite: refId } : undefined
						)
					)
				}
			})
	},
	'action.SUBS': {
		decision: true,
		icon: IcInvitation,
		category: 'invites',
		render: (n, t, a) => ({ title: roomText(n, t, a) ?? t('Wants to join') }),
		actions: (n, a, ops) => decisionActions(n, a, ops)
	},
	// A post on a wall we moderate (own or a community's) from someone not auto-approved, held at 'C'.
	// Links the post detail, where the card has Accept / Reject.
	'action.held': {
		decision: true,
		icon: IcPost,
		category: 'social',
		render: (n, t) => ({
			title: t('New post awaiting your approval'),
			body: str(n.data.snippet)
		}),
		href: (n, { base }) => (isFileId(n.ref) ? feedPath(base, n.ref) : undefined),
		actions: (n, a, ops) => decisionActions(n, a, ops)
	},
	'action.BDG': {
		icon: IcCertificate,
		category: 'social',
		render: (_n, t) => ({ title: t('Gave you a badge') }),
		// BDG has no actionStates entry, hence the link; lazy-fetch it if one-click add matters
		href: () => BADGE_SETTINGS,
		actions: (n, _a, ops) => [
			{
				label: ops.t('Show on profile'),
				primary: true,
				run: () => ops.navigate(BADGE_SETTINGS)
			},
			archiveAction(n, ops)
		]
	},
	'action.CMNT': simple(IcPost, 'social', (t) => t('Commented on your post'), {
		href: postHref
	}),
	'action.REACT': simple(IcHeart, 'social', (t) => t('Reacted to your post'), {
		href: postHref
	}),
	'action.FLLW': simple(IcFollow, 'social', (t) => t('Started following you'), {
		href: (n, { base }) => (n.actor ? profilePath(base, n.actor) : undefined)
	}),
	'msg.mention': simple(IcMessage, 'mentions', (t) => t('Mentioned you'), {
		href: (n, { base }) => {
			const conv = str(n.data.conv)
			return isFileId(conv) || isIdTag(conv) ? messagesPath(base, conv) : undefined
		}
	}),
	'system.task': withRender(
		IcNotifications,
		'system',
		(n, t) => ({
			title: n.data.ok === false ? t('Task failed') : t('Task completed'),
			body: str(n.data.summary) ?? str(n.data.task)
		}),
		// The *Done WS hooks already toast these
		{ toast: false }
	),
	'system.quota': withRender(
		IcStorage,
		'system',
		(n, t) => {
			const { used, quota } = n.data
			return {
				title: t('Storage {{percent}}% full', { percent: Number(n.data.percent) || 0 }),
				body:
					typeof used === 'number' && typeof quota === 'number'
						? t('{{used}} of {{quota}}', {
								used: formatBytes(used),
								quota: formatBytes(quota)
							})
						: undefined
			}
		},
		// `base`, as for `apiKeysHref`: the inbox is the active context's
		{ href: (_n, { base }) => settingsPath(base, 'files') }
	),
	'system.delivery': withRender(IcNotifications, 'system', (n, t) => ({
		title: t('Delivery failed'),
		body: t('{{target}} — {{count}} attempts', {
			target: str(n.data.target) ?? '',
			count: Number(n.data.attempts) || 0
		})
	})),
	'action.published': simple(IcPost, 'system', (t) => t('Your scheduled post was published')),
	'action.failed': withRender(IcNotifications, 'system', (n, t) => ({
		title: t('An action failed'),
		body: str(n.data.title)
	})),
	'security.login': withRender(
		IcLogin,
		'signins',
		(n, t) => {
			const ip = str(n.data.ip)
			const method = str(n.data.method)
			if (!ip) return { title: t('New sign-in'), body: method }
			return {
				title: method
					? t('New sign-in from {{ip}} · {{method}}', { ip, method })
					: t('New sign-in from {{ip}}', { ip })
			}
		},
		{ href: () => settingsPath(HOME_BASE, 'security') }
	),
	'security.passkey': withRender(
		IcSecurity,
		'security',
		(n, t) => ({ title: t('Passkeys changed'), body: str(n.data.summary) }),
		{ href: () => settingsPath(HOME_BASE, 'security') }
	),
	'security.apikey': withRender(
		IcSecurity,
		'security',
		(n, t) => ({ title: t('API keys changed'), body: str(n.data.summary) }),
		{ href: apiKeysHref }
	),
	'security.apikey.widen': withRender(
		IcSecurity,
		'security',
		(n, t) => ({ title: t('API key access widened'), body: str(n.data.summary) }),
		{ href: apiKeysHref }
	),
	'security.apikey.expiring': withRender(
		IcSecurity,
		'security',
		(n, t) => ({ title: t('API key expires soon'), body: str(n.data.summary) }),
		{
			// The key's editor, whose expiry field is the "Extend" action
			href: (n, ctx) => {
				const keyId = n.data.keyId
				return typeof keyId === 'number' || (typeof keyId === 'string' && keyId)
					? settingsPath(ctx.base, ['keys', String(keyId)])
					: apiKeysHref(n, ctx)
			}
		}
	),
	'calendar.alarm': withRender(
		IcCalendar,
		'calendar',
		(n, t) => ({ title: str(n.data.summary) ?? t('Event reminder') }),
		{ href: (_n, { base }) => appPath(base, 'calendar') }
	)
}

/** Unknown kinds: `data.title`, else the kind string, plus Dismiss. Never hidden. */
const FALLBACK: NotificationKind = {
	icon: IcNotifications,
	category: 'other',
	render: (n) => ({ title: str(n.data.title) ?? n.kind, body: str(n.data.body) }),
	actions: (n, _a, ops) => [archiveAction(n, ops)]
}

export function getKind(kind: string): NotificationKind {
	return KINDS[kind] ?? FALLBACK
}

/**
 * Whether a row stays on the Unread tab. A read decision row stays while its state is
 * unknown (not fetched yet, or a failed fetch: null) or still waiting; only a fetched
 * decided state drops it.
 */
export function keepInUnread(
	n: Notification,
	actionStates: Map<string, ActionView | null>
): boolean {
	if (!n.readAt) return true
	if (!n.ref || !getKind(n.kind).decision) return false
	const st = actionStates.get(n.ref)
	return st == null || st.status === 'confirmation'
}

// vim: ts=4
