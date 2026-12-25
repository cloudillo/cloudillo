// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Engine and font banners, and the engine-failure panel. */

import { Alert, Button, EmptyState, IcError } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

const reload = () => window.location.reload()

export function Banners({
	readOnlyReason,
	fontError,
	onRetryFonts
}: {
	readOnlyReason?: 'engine'
	/** `LayoutState.fontError` */
	fontError?: string
	onRetryFonts: () => void
}) {
	const { t } = useTranslation()
	React.useEffect(() => {
		if (fontError) console.warn('[pagillo] font not loaded:', fontError)
	}, [fontError])
	return (
		<>
			{readOnlyReason === 'engine' && (
				<Alert
					color="warning"
					compact
					actions={<Button onClick={reload}>{t('Reload')}</Button>}
				>
					{t(
						'A newer version of Pagillo is in use on this publication. Reload to keep editing'
					)}
				</Alert>
			)}
			{fontError && (
				<Alert
					color="warning"
					compact
					actions={<Button onClick={onRetryFonts}>{t('Retry now')}</Button>}
				>
					{t('A font could not be loaded. New text appears once it is available')}
				</Alert>
			)}
		</>
	)
}

/** Full panel: the worker or WASM failed (`LayoutState.failed`). */
export function EngineStopped({ message, onRestart }: { message: string; onRestart: () => void }) {
	const { t } = useTranslation()
	React.useEffect(() => console.error('[pagillo] layout engine failed:', message), [message])
	return (
		<EmptyState
			fill
			color="error"
			icon={<IcError />}
			title={t('The layout engine stopped. Your work is saved.')}
			actions={
				<>
					<Button color="primary" onClick={onRestart}>
						{t('Restart layout')}
					</Button>
					<Button onClick={reload}>{t('Reload')}</Button>
				</>
			}
		/>
	)
}

// vim: ts=4
