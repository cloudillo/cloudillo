// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * App Lifecycle Message Handlers for Shell
 *
 * Handles app lifecycle messages:
 * - app:ready.notify - App notifies it has reached a loading stage
 */

import type { AppErrorNotify, AppReadyNotify, AppTitlePush } from '@cloudillo/core'

import type { ShellMessageBus } from '../shell-bus.js'
import { deliverPendingImport } from './import.js'

/**
 * Callback for app ready notifications
 */
export type AppReadyCallback = (appWindow: Window, stage: 'auth' | 'synced' | 'ready') => void

/**
 * Callback for app error notifications. `relayed`: the error is that of an embed inside the app,
 * which shows it itself
 */
export type AppErrorCallback = (
	appWindow: Window,
	code: number,
	message: string,
	relayed: boolean
) => void

/**
 * Callback for app title notifications
 */
export type AppTitleCallback = (appWindow: Window, title?: string, dirty?: boolean) => void

// Registry of ready callbacks per window
// Using WeakMap to allow garbage collection when iframe windows are destroyed
const readyCallbacks = new WeakMap<Window, AppReadyCallback>()

// Registry of error callbacks per window
const errorCallbacks = new WeakMap<Window, AppErrorCallback>()

// Registry of title callbacks per window
const titleCallbacks = new WeakMap<Window, AppTitleCallback>()

// Store pending notifications that arrived before subscription
// Using WeakMap to allow garbage collection when iframe windows are destroyed
const pendingNotifications = new WeakMap<Window, 'auth' | 'synced' | 'ready'>()

// Stage priority for keeping the "best" pending notification
// Higher number = further along in loading = preferred
const stagePriority: Record<string, number> = {
	auth: 1,
	synced: 2,
	ready: 3
}

/**
 * Register a callback for when an app sends a ready notification
 *
 * If a notification was already received before subscribing,
 * the callback is invoked immediately.
 *
 * @param appWindow - The app window to listen for
 * @param callback - Function to call when ready notification received
 * @returns Cleanup function to unregister the callback
 */
export function onAppReady(appWindow: Window, callback: AppReadyCallback): () => void {
	console.log('[Lifecycle] Subscribing to app ready notifications')
	readyCallbacks.set(appWindow, callback)

	// Check if notification arrived before subscription
	const pendingStage = pendingNotifications.get(appWindow)
	if (pendingStage) {
		console.log('[Lifecycle] Delivering pending notification:', pendingStage)
		pendingNotifications.delete(appWindow)
		callback(appWindow, pendingStage)
	} else {
		console.log('[Lifecycle] No pending notifications, waiting for app')
	}

	return () => {
		console.log('[Lifecycle] Unsubscribing from app ready notifications')
		readyCallbacks.delete(appWindow)
		pendingNotifications.delete(appWindow)
	}
}

/**
 * Unregister a ready callback for an app window
 */
export function offAppReady(appWindow: Window): void {
	readyCallbacks.delete(appWindow)
	pendingNotifications.delete(appWindow)
}

/**
 * Register a callback for when an app sends an error notification
 *
 * @param appWindow - The app window to listen for
 * @param callback - Function to call when error notification received
 */
export function onAppError(appWindow: Window, callback: AppErrorCallback): void {
	errorCallbacks.set(appWindow, callback)
}

/**
 * Unregister an error callback for an app window
 */
export function offAppError(appWindow: Window): void {
	errorCallbacks.delete(appWindow)
}

/**
 * Register a callback for when an app pushes a title update
 *
 * @param appWindow - The app window to listen for
 * @param callback - Function to call when a title notification is received
 */
export function onAppTitle(appWindow: Window, callback: AppTitleCallback): void {
	titleCallbacks.set(appWindow, callback)
}

/**
 * Unregister a title callback for an app window
 */
export function offAppTitle(appWindow: Window): void {
	titleCallbacks.delete(appWindow)
}

/**
 * Initialize app lifecycle message handlers on the shell bus
 */
export function initLifecycleHandlers(bus: ShellMessageBus): void {
	// Handle ready notification from apps
	bus.on('app:ready.notify', (msg: AppReadyNotify, source) => {
		const appWindow = source as Window
		if (!appWindow) {
			console.error('[Lifecycle] Ready notification with no source window')
			return
		}

		const stage = msg.payload.stage || 'ready'
		console.log('[Lifecycle] App ready:', stage)

		// Deliver pending import data when app reaches 'synced' stage
		if (stage === 'synced') {
			const conn = bus.getAppTracker().getApp(appWindow)
			// Never to an embed: it holds the document's resId only so tokens mint correctly,
			// and consuming the import here would take it from the editor that queued it.
			// Nor to an app that cannot write: it refuses the import, and delivering consumes it.
			// It stays parked, so reopening for writing ("Switch to editing") still gets it.
			if (conn?.resId && !conn.embed && conn.access === 'write') {
				deliverPendingImport(bus, appWindow, conn.resId)
			}
		}

		// Call registered callback if any
		const callback = readyCallbacks.get(appWindow)
		if (callback) {
			console.log('[Lifecycle] Invoking callback for stage:', stage)
			callback(appWindow, stage)
		} else {
			// Store for later - subscription might not be set up yet
			// Keep the highest priority stage (synced > auth > ready)
			const existingStage = pendingNotifications.get(appWindow)
			const existingPriority = existingStage ? (stagePriority[existingStage] ?? 0) : 0
			const newPriority = stagePriority[stage] ?? 0

			if (newPriority >= existingPriority) {
				console.log(
					'[Lifecycle] Storing pending notification:',
					stage,
					existingStage ? `(replacing ${existingStage})` : ''
				)
				pendingNotifications.set(appWindow, stage)
			} else {
				console.log(
					'[Lifecycle] Ignoring lower priority notification:',
					stage,
					'keeping:',
					existingStage
				)
			}
		}
	})

	// Handle error notification from apps
	bus.on('app:error.notify', (msg: AppErrorNotify, source) => {
		const appWindow = source as Window
		if (!appWindow) {
			console.error('[Lifecycle] Error notification with no source window')
			return
		}

		// A nested embed's error comes relayed through the host. The callback must not act on the
		// host app for it (a 4410 would reload it), only report edits the embed lost.
		const relayed = !!msg.relayed
		console.log(
			relayed ? '[Lifecycle] Embed error:' : '[Lifecycle] App error:',
			msg.payload.code,
			msg.payload.message
		)

		const callback = errorCallbacks.get(appWindow)
		if (callback) {
			callback(appWindow, msg.payload.code, msg.payload.message, relayed)
		}
	})

	// Handle title notification from apps
	bus.on('app:title.push', (msg: AppTitlePush, source) => {
		const appWindow = source as Window
		if (!appWindow) {
			console.error('[Lifecycle] Title notification with no source window')
			return
		}

		titleCallbacks.get(appWindow)?.(appWindow, msg.payload.title, msg.payload.dirty)
	})
}

// vim: ts=4
