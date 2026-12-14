// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { useApi, useAuth, useToast } from '@cloudillo/react'
import { type ActionView, tNotification } from '@cloudillo/types'
import * as T from '@symbion/runtype'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router-dom'

import { liveMsgConvId } from '../apps/messages/hooks/useConversationUnread.js'
import { useWsBus } from '../ws-bus.js'
import { getKind } from './kinds.js'
import { NOTIFICATION_SOUNDS } from './sounds.js'
import { inflightAction } from './state.js'
import { categorySettings, useLocalNotifySettings } from './useLocalNotifySettings.js'

// MSG toast/sound key from the backend gate stamp (`notify`), or undefined to stay silent:
// muted, own echo, edit/delete, or the conversation is open in a visible tab. The backend
// stamps only inbound non-UPD/DEL MSGs, so no stamp on a plain inbound MSG means a legacy
// server → 'message'.
export function msgNotifyKey(
	a: ActionView & { notify?: string },
	openConvId: string | undefined,
	convId: string | undefined,
	myIdTag: string | undefined
): 'message' | 'mention' | undefined {
	if (a.subType === 'UPD' || a.subType === 'DEL' || (myIdTag && a.issuer?.idTag === myIdTag))
		return
	if (a.notify === 'none' || (convId && convId === openConvId)) return
	return a.notify === 'mention' ? 'mention' : 'message'
}

// The conversation id in `/<ctx>/app/messages/<convId>`, if any.
function openMsgConvId(pathname: string): string | undefined {
	const seg = pathname.split('/')
	const i = seg.indexOf('app')
	if (i < 0 || seg[i + 1] !== 'messages' || !seg[i + 2]) return
	try {
		return decodeURIComponent(seg[i + 2])
	} catch {
		return undefined // malformed escape (URIError)
	}
}

/**
 * Toasts and sounds: MSG from WS `action` frames, everything else from newly inserted
 * WS `notification` rows, through the kind registry. Call once in Layout.
 */
export function useActionNotifications() {
	const { t } = useTranslation()
	const location = useLocation()
	const [auth] = useAuth()
	const { api } = useApi()
	const { settings } = useLocalNotifySettings()
	const { toast } = useToast()
	const audioRefs = React.useRef<Record<string, HTMLAudioElement>>({})
	// Use ref to avoid stale closure in useWsBus callback
	const settingsRef = React.useRef(settings)
	settingsRef.current = settings
	// Rows already toasted: two upserts of a group in the same second both look like inserts
	const toastedRef = React.useRef(new Set<string>())

	// Initialize audio elements for all sounds
	React.useEffect(function initAudio() {
		Object.entries(NOTIFICATION_SOUNDS).forEach(([key, filename]) => {
			const audio = new Audio(`/sounds/${filename}`)
			audio.preload = 'auto'
			audioRefs.current[key] = audio
		})

		return () => {
			// Cleanup audio elements
			Object.values(audioRefs.current).forEach((audio) => {
				audio.pause()
				audio.src = ''
				audio.load()
			})
			audioRefs.current = {}
		}
	}, [])

	const playSound = React.useCallback((soundKey: string) => {
		const audio = audioRefs.current[soundKey]
		if (audio) {
			// Get volume based on window state
			const currentSettings = settingsRef.current
			const isActive = document.visibilityState === 'visible'
			const volumePercent = isActive
				? (currentSettings['volume.active'] ?? 50)
				: (currentSettings['volume.inactive'] ?? 100)

			audio.volume = volumePercent / 100 // HTMLAudioElement.volume is 0.0 - 1.0
			audio.currentTime = 0
			audio.play().catch(() => {
				// Silently fail if blocked by browser autoplay policy
			})
		}
	}, [])

	// Sound + toast for one item, gated by its category's local settings.
	const notify = React.useCallback(
		(category: string, title: string, message: string | undefined, duration = 5000) => {
			const current = settingsRef.current
			const cat = categorySettings(current, category)
			if (cat.sound) playSound(cat.sound)
			if (current.toast !== false && cat.toast) {
				toast({ variant: 'info', title, message, duration })
			}
		},
		[playSound, toast]
	)

	// Stay silent during onboarding: invites/connections are handled inline
	// in the wizard, so a toast or sound here only distracts the new user.
	const onboarding = location.pathname.startsWith('/onboarding/')

	useWsBus({ types: ['action'] }, (msg) => {
		if (onboarding) return
		const action = msg.data as ActionView
		if (action.type !== 'MSG') return
		if (action.status && !['confirmation', 'active'].includes(action.status)) return
		const open =
			document.visibilityState === 'visible' ? openMsgConvId(location.pathname) : undefined
		const key = msgNotifyKey(action, open, liveMsgConvId(action, auth?.idTag), auth?.idTag)
		if (!key) return
		const name = action.issuer?.name || action.issuer?.idTag || t('Someone')
		if (key === 'mention') {
			notify('mentions', t('Mention'), t('{{name}} mentioned you', { name }))
		} else {
			notify('message', t('New Message'), t('New message from {{name}}', { name }))
		}
	})

	useWsBus({ types: ['notification'] }, async (msg) => {
		if (onboarding) return
		const res = T.decode(tNotification, msg.data, { unknownFields: 'drop' })
		if (!T.isOk(res)) return
		const n = res.ok
		// Inserts only: a group upsert, read, archive or revoke is an update. The backend
		// flags inserts (`inserted`, dropped by the decode); older backends: equal timestamps.
		// The bell's store may not hold the row (lazy list) or may have applied this frame
		// already, so "not in the store yet" cannot tell an insert apart.
		const inserted = (msg.data as { inserted?: unknown }).inserted
		const isInsert = typeof inserted === 'boolean' ? inserted : n.createdAt === n.updatedAt
		if (!isInsert || n.readAt || n.archivedAt || n.data.revoked) return
		if (toastedRef.current.has(n.id)) return
		toastedRef.current.add(n.id)
		// MSG toasts stay on action frames (the `msg.mention` row would double them)
		if (n.kind.startsWith('msg.')) return
		const kind = getKind(n.kind)
		if (kind.toast === false) return
		// Reuse the store's in-flight fetch if any; else (list unloaded, cached action) fetch it
		const a =
			kind.decision && n.ref && api
				? ((await (inflightAction(n.ref) ?? api.actions.get(n.ref)).catch(() => null)) ??
					undefined)
				: undefined
		const { title, body } = kind.render(n, t, a)
		notify(kind.category, title, body, kind.decision ? 7000 : 5000)
	})
}

// vim: ts=4
