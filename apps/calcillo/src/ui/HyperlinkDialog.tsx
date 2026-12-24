// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Hyperlink editor for one cell (Ctrl+K, cell menu *Hyperlink…*). Pure UI: the owner writes
// through `setHyperlink`/`removeHyperlink`. Any URL may be stored; only http/https/mailto are
// ever navigated (`safeLinkUrl`), so a warning shows for the rest.

import { ActionBar, Button, Dialog, Field, Input } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { safeLinkUrl } from '../layout/cells'
import type { Hyperlink } from '../model/records'

export interface HyperlinkDialogProps {
	/** The cell's current link, from `readLink` */
	link?: Hyperlink
	/** `null` removes the link */
	onSave(link: Hyperlink | null): void
	onClose(): void
}

/** `example.com:8080/x`, `localhost:3000`: the part before the colon is a host, not a scheme */
const HOST_PORT = /^(?:[^:/?#]*\.[^:/?#]*|localhost):\d+(?:[/?#]|$)/i

/** `example.com` → `https://example.com`; a value with a scheme stays as typed */
export const withScheme = (url: string) =>
	/^[a-z][a-z0-9+.-]*:/i.test(url) && !HOST_PORT.test(url) ? url : `https://${url}`

export function HyperlinkDialog({ link, onSave, onClose }: HyperlinkDialogProps) {
	const { t } = useTranslation()
	const [url, setUrl] = React.useState(link?.url ?? '')
	const [tooltip, setTooltip] = React.useState(link?.tooltip ?? '')
	const warningId = React.useId()
	const full = url.trim() ? withScheme(url.trim()) : ''
	const unsafe = !!full && !safeLinkUrl(full)

	return (
		<Dialog
			open
			title={t('Hyperlink')}
			size="sm"
			onClose={onClose}
			onSubmit={() => {
				if (!full) return onSave(null)
				onSave(tooltip.trim() ? { url: full, tooltip: tooltip.trim() } : { url: full })
			}}
			footer={
				<ActionBar
					start={
						link && (
							<Button color="error" onClick={() => onSave(null)}>
								{t('Remove link')}
							</Button>
						)
					}
				>
					<Button onClick={onClose}>{t('Cancel')}</Button>
					<Button type="submit" color="primary" disabled={!full}>
						{t('Save')}
					</Button>
				</ActionBar>
			}
		>
			<div className="c-vbox g-2">
				<div>
					<Field label={t('Address')}>
						<Input
							autoFocus
							aria-describedby={unsafe ? warningId : undefined}
							placeholder={t('https://example.com')}
							value={url}
							onChange={(e) => setUrl(e.target.value)}
						/>
					</Field>
					{/* always mounted: screen readers announce only a change of its text */}
					<small id={warningId} role="status" className="text-warning">
						{unsafe && t('Only http, https and mailto links can be opened.')}
					</small>
				</div>
				<Field label={t('Tooltip')}>
					<Input
						placeholder={t('Tooltip (optional)')}
						value={tooltip}
						onChange={(e) => setTooltip(e.target.value)}
					/>
				</Field>
			</div>
		</Dialog>
	)
}

// vim: ts=4
