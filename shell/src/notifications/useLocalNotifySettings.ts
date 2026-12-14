// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

import type { NotificationCategory } from './kinds.js'

const STORAGE_KEY = 'notify.local'

/** A settings-matrix row: every registry category but the fallback, plus direct messages. */
export type LocalNotifyCategory = Exclude<NotificationCategory, 'other'> | 'message'

export interface LocalCategorySettings {
	toast: boolean
	// '' = disabled, otherwise a key of NOTIFICATION_SOUNDS
	sound: string
}

export interface LocalNotifySettings {
	// Master toggle for toasts
	toast: boolean
	categories: Record<LocalNotifyCategory, LocalCategorySettings>
	// Volume settings (0-100)
	'volume.active': number // Volume when tab is focused
	'volume.inactive': number // Volume when tab is in background
}

const on: LocalCategorySettings = { toast: true, sound: '' }

const defaultSettings: LocalNotifySettings = {
	toast: true,
	categories: {
		connections: on,
		files: on,
		invites: on,
		mentions: on,
		social: { toast: false, sound: '' },
		calendar: on,
		system: on,
		signins: on,
		security: on,
		message: on
	},
	'volume.active': 50,
	'volume.inactive': 100
}

/**
 * Per-category settings. Unknown kinds (the `'other'` fallback) follow `system`, as the
 * backend's `category_of` (cloudillo-push) files them; a category with no entry toasts silently.
 */
export function categorySettings(
	settings: Partial<LocalNotifySettings>,
	category: string
): LocalCategorySettings {
	const key = category === 'other' ? 'system' : category
	return settings.categories?.[key as LocalNotifyCategory] ?? on
}

// Pre-category shape: flat `'sound.<type>'` strings and `'toast.<type>'` booleans.
function migrate(
	old: Record<string, unknown>
): Partial<Record<LocalNotifyCategory, LocalCategorySettings>> {
	const pick = (...types: string[]): LocalCategorySettings | undefined => {
		if (!types.some((ty) => `toast.${ty}` in old || `sound.${ty}` in old)) return
		return {
			toast: types.some((ty) => old[`toast.${ty}`] === true),
			sound:
				(types
					.map((ty) => old[`sound.${ty}`])
					.find((s) => typeof s === 'string' && s) as string) ?? ''
		}
	}
	const res: Partial<Record<LocalNotifyCategory, LocalCategorySettings>> = {
		connections: pick('connection'),
		files: pick('file_share'),
		social: pick('follow', 'comment', 'reaction', 'post'),
		mentions: pick('mention'),
		message: pick('message')
	}
	for (const k of Object.keys(res) as LocalNotifyCategory[]) {
		if (!res[k]) delete res[k]
	}
	return res
}

/** Stored categories over the defaults: known keys only, each field only with the default's type. */
function mergeCategories(stored: unknown): LocalNotifySettings['categories'] {
	const res = { ...defaultSettings.categories }
	if (!stored || typeof stored !== 'object') return res
	const src = stored as Record<string, unknown>
	for (const key of Object.keys(res) as LocalNotifyCategory[]) {
		// `signins` split off `security`: an older stored object inherits its setting
		const c = src[key] ?? (key === 'signins' ? src.security : undefined)
		if (!c || typeof c !== 'object') continue
		const { toast, sound } = c as Record<string, unknown>
		res[key] = {
			toast: typeof toast === 'boolean' ? toast : res[key].toast,
			sound: typeof sound === 'string' ? sound : res[key].sound
		}
	}
	return res
}

function volume(v: unknown, def: number): number {
	return typeof v === 'number' && v >= 0 && v <= 100 ? v : def
}

export function loadSettings(): LocalNotifySettings {
	try {
		const stored = localStorage.getItem(STORAGE_KEY)
		if (stored) {
			const parsed = JSON.parse(stored)
			return {
				toast: typeof parsed.toast === 'boolean' ? parsed.toast : defaultSettings.toast,
				categories: mergeCategories(parsed.categories ?? migrate(parsed)),
				'volume.active': volume(parsed['volume.active'], defaultSettings['volume.active']),
				'volume.inactive': volume(
					parsed['volume.inactive'],
					defaultSettings['volume.inactive']
				)
			}
		}
	} catch (e) {
		console.error('[LocalNotifySettings] Failed to load settings:', e)
	}
	return defaultSettings
}

function saveSettings(settings: LocalNotifySettings): void {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(settings))
	} catch (e) {
		console.error('[LocalNotifySettings] Failed to save settings:', e)
	}
}

export function useLocalNotifySettings() {
	const [settings, setSettings] = React.useState<LocalNotifySettings>(loadSettings)

	const update = React.useCallback((fn: (prev: LocalNotifySettings) => LocalNotifySettings) => {
		setSettings((prev) => {
			const next = fn(prev)
			saveSettings(next)
			return next
		})
	}, [])

	const updateSetting = React.useCallback(
		<K extends 'toast' | 'volume.active' | 'volume.inactive'>(
			key: K,
			value: LocalNotifySettings[K]
		) => update((prev) => ({ ...prev, [key]: value })),
		[update]
	)

	const updateCategory = React.useCallback(
		(category: LocalNotifyCategory, patch: Partial<LocalCategorySettings>) =>
			update((prev) => ({
				...prev,
				categories: {
					...prev.categories,
					[category]: { ...prev.categories[category], ...patch }
				}
			})),
		[update]
	)

	return { settings, updateSetting, updateCategory }
}

// vim: ts=4
