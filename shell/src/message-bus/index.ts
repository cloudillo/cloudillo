// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Shell Message Bus Module
 *
 * Provides the shell-side message bus for handling app communications.
 *
 * @example Usage in shell
 * ```typescript
 * import { initShellBus, getShellBus } from './message-bus'
 *
 * // Initialize in shell entry point
 * initShellBus({
 *   getAccessToken: async (resId, access) => {
 *     const fileId = resId.split(':').pop()
 *     return api.auth.getAccessToken({ scope: `file:${fileId}:${access === 'read' ? 'R' : 'W'}` })
 *   },
 *   getAuthState: () => authState,
 *   getThemeState: () => ({
 *     theme: document.body.classList.contains('theme-glass') ? 'glass' : 'opaque',
 *     darkMode: document.body.classList.contains('dark'),
 *     neutral: getComputedStyle(document.body).getPropertyValue('--color-neutral').trim()
 *   })
 * })
 *
 * // In MicrofrontendContainer
 * const bus = getShellBus()
 * if (bus) {
 *   bus.registerApp({ window: iframe.contentWindow, resId, idTag, access })
 *   bus.sendTokenUpdate(iframe.contentWindow, newToken)
 *   bus.unregisterApp(iframe.contentWindow) // on unmount
 * }
 * ```
 */

// App tracker
export {
	type AppConnection,
	AppTracker,
	getAccessSuffix,
	getAppTracker,
	type RegisterAppOptions,
	resetAppTracker
} from './app-tracker.js'
// Document info handlers
export {
	clearDocInfoResolver,
	type DocInfoResolver,
	setDocInfoResolver
} from './handlers/docinfo.js'
// Lifecycle handlers
export {
	type AppErrorCallback,
	type AppReadyCallback,
	type AppTitleCallback,
	offAppError,
	offAppReady,
	offAppTitle,
	onAppError,
	onAppReady,
	onAppTitle
} from './handlers/lifecycle.js'
// Shell bus
export {
	type AuthState,
	getShellBus,
	initShellBus,
	resetShellBus,
	ShellMessageBus,
	type ShellMessageBusConfig,
	type ThemeState,
	type TokenResult
} from './shell-bus.js'

// vim: ts=4
