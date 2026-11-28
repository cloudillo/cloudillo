// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { useAuth, useToast } from '@cloudillo/react'
import type { ActionView } from '@cloudillo/types'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router-dom'

import { liveMsgConvId } from '../apps/messages/hooks/useConversationUnread.js'
import { useWsBus } from '../ws-bus.js'
import { NOTIFICATION_SOUNDS } from './sounds.js'
import { type LocalNotifySettings, useLocalNotifySettings } from './useLocalNotifySettings.js'

// Map action types to setting keys
const ACTION_TYPE_MAP: Record<string, keyof LocalNotifySettings> = {
	MSG: 'sound.message',
	CONN: 'sound.connection',
	PRINVT: 'sound.connection',
	FSHR: 'sound.file_share',
	FLLW: 'sound.follow',
	CMNT: 'sound.comment',
	REACT: 'sound.reaction',
	MNTN: 'sound.mention',
	POST: 'sound.post'
}

// Actionable types get a longer toast duration
const ACTIONABLE_TYPES = new Set(['CONN', 'FSHR', 'INVT', 'PRINVT'])

function getSettingKey(actionType: string): string | undefined {
	const key = ACTION_TYPE_MAP[actionType]
	return key?.replace('sound.', '')
}

function getNotificationTitle(t: (key: string) => string, actionType: string): string {
	switch (actionType) {
		case 'MSG':
			return t('New Message')
		case 'CONN':
			return t('Connection Request')
		case 'FSHR':
			return t('File Shared')
		case 'FLLW':
			return t('New Follower')
		case 'CMNT':
			return t('New Comment')
		case 'REACT':
			return t('New Reaction')
		case 'MNTN':
			return t('Mention')
		case 'POST':
			return t('New Post')
		case 'INVT':
			return t('Group Invitation')
		case 'PRINVT':
			return t('Community Invitation')
		default:
			return t('Notification')
	}
}

function getNotificationMessage(
	t: (key: string, ...rest: [options: Record<string, string>] | []) => string,
	action: ActionView
): string {
	const name = action.issuer?.name || action.issuer?.idTag || t('Someone')
	switch (action.type) {
		case 'MSG':
			return t('New message from {{name}}', { name })
		case 'CONN':
			return t('{{name}} wants to connect', { name })
		case 'FSHR':
			return t('{{name}} shared a file with you', { name })
		case 'FLLW':
			return t('{{name}} started following you', { name })
		case 'CMNT':
			return t('{{name}} commented on your post', { name })
		case 'REACT':
			return t('{{name}} reacted to your post', { name })
		case 'MNTN':
			return t('{{name}} mentioned you', { name })
		case 'POST':
			return t('New post from {{name}}', { name })
		case 'INVT':
			return t('{{name}} invited you to join a group', { name })
		case 'PRINVT':
			return t('{{name}} invited you to create a community', { name })
		default:
			return t('New notification from {{name}}', { name })
	}
}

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
 * Hook for handling action notifications (sound + toast).
 * Should be called once in Layout to enable global notification handling.
 */
export function useActionNotifications() {
	const { t } = useTranslation()
	const location = useLocation()
	const [auth] = useAuth()
	const { settings } = useLocalNotifySettings()
	const { toast } = useToast()
	const audioRefs = React.useRef<Record<string, HTMLAudioElement>>({})
	// Use ref to avoid stale closure in useWsBus callback
	const settingsRef = React.useRef(settings)
	settingsRef.current = settings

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

	const notify = React.useCallback(
		(action: ActionView) => {
			let type = action.type
			if (type === 'MSG') {
				const open =
					document.visibilityState === 'visible'
						? openMsgConvId(location.pathname)
						: undefined
				const key = msgNotifyKey(
					action,
					open,
					liveMsgConvId(action, auth?.idTag),
					auth?.idTag
				)
				if (!key) return
				if (key === 'mention') type = 'MNTN'
			}
			const settingKey = getSettingKey(type)
			if (!settingKey) return

			const currentSettings = settingsRef.current
			// Play sound if configured (non-empty string)
			const soundKey = currentSettings[
				`sound.${settingKey}` as keyof LocalNotifySettings
			] as string
			if (soundKey) {
				playSound(soundKey)
			}

			// Show toast if enabled
			const toastEnabled =
				currentSettings.toast &&
				currentSettings[`toast.${settingKey}` as keyof LocalNotifySettings]
			if (toastEnabled) {
				const title = getNotificationTitle(t, type)
				const message = getNotificationMessage(t, { ...action, type })
				const duration = ACTIONABLE_TYPES.has(type) ? 7000 : 5000
				toast({ variant: 'info', title, message, duration })
			}
		},
		[t, playSound, toast, location.pathname, auth?.idTag]
	)

	useWsBus({ types: ['action'] }, (msg) => {
		// Stay silent during onboarding: invites/connections are handled inline
		// in the wizard, so a toast or sound here only distracts the new user.
		if (location.pathname.startsWith('/onboarding/')) return
		const action = msg.data as ActionView
		// Play sounds for active notifications (not drafts or deleted)
		if (!action.status || ['notification', 'confirmation', 'active'].includes(action.status)) {
			notify(action)
		}
	})
}

// vim: ts=4
