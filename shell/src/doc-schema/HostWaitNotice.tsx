// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { Button, EmptyState, IcOffline, LoadingSpinner, Text } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

export interface HostWaitNoticeProps {
	/** idTag of the node the document lives on */
	host: string
	/** Still waiting for an answer, or the request failed */
	state: 'slow' | 'failed'
	onRetry: () => void
	onOpenReadOnly: () => void
	onBack: () => void
}

/**
 * Shown in place of the app while the app version of the document's host is not known.
 *
 * Like `HostVersionDialog` it deliberately offers no editing: that could write our format into a
 * host on another version.
 */
export function HostWaitNotice({
	host,
	state,
	onRetry,
	onOpenReadOnly,
	onBack
}: HostWaitNoticeProps) {
	const { t } = useTranslation()
	const readOnlyRef = React.useRef<HTMLButtonElement>(null)
	const failed = state === 'failed'

	function retry() {
		// The Retry button goes away while waiting; do not drop the keyboard focus with it
		readOnlyRef.current?.focus()
		onRetry()
	}

	return (
		<EmptyState
			fill
			color={failed ? 'warning' : undefined}
			icon={failed ? <IcOffline /> : <LoadingSpinner />}
			title={
				// Keyed, so a state change mounts a fresh live region: a role swapped on a mounted
				// node may go unannounced. The buttons are not remounted and keep the focus.
				<Text key={state} role={failed ? 'alert' : 'status'}>
					{failed
						? t("{{host}} couldn't be reached", { host })
						: t('Waiting for {{host}}…', { host })}
				</Text>
			}
			description={
				failed
					? t(
							'You can try to open the document read-only. Editing becomes available once the server answers.'
						)
					: t(
							'Its server is slow to answer. You can read the document now and edit it once the server answers.'
						)
			}
			actions={
				<>
					{failed && (
						<Button color="primary" onClick={retry}>
							{t('Retry')}
						</Button>
					)}
					<Button
						ref={readOnlyRef}
						color={failed ? undefined : 'primary'}
						onClick={onOpenReadOnly}
					>
						{t('Open read-only')}
					</Button>
					<Button onClick={onBack}>{t('Back')}</Button>
				</>
			}
		/>
	)
}

// vim: ts=4
