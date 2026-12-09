// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient, ReauthRequest } from '@cloudillo/core'
import { startRegistration } from '@simplewebauthn/browser'

// Register a new WebAuthn passkey for the authenticated user. Shared by the
// Security settings screen and the onboarding Extras step. Callers handle a
// thrown `NotAllowedError` (user cancelled the OS prompt) as a non-fatal skip.
// The server refuses the challenge (403) without `reauth`, except during onboarding
// (cloudillo-rs `webauthn.rs` `in_onboarding`).
export async function registerPasskey(
	api: ApiClient,
	description?: string,
	reauth?: ReauthRequest
): Promise<void> {
	// Get registration challenge
	const challengeData = await api.auth.getWebAuthnRegChallenge(reauth)

	// Start browser registration
	// Note: options come from webauthn-rs which may have slightly different types
	const response = await startRegistration({
		optionsJSON: challengeData.options as Parameters<typeof startRegistration>[0]['optionsJSON']
	})

	// Complete registration with backend
	await api.auth.registerWebAuthnCredential({
		token: challengeData.token,
		response,
		description: description || undefined
	})
}

// vim: ts=4
