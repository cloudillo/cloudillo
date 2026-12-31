// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

import { useLibTranslation } from '../../i18n.js'
import { IcOffline, IcReconnecting, IcSynced, IcSyncing, IcUnsynced } from '../../icons.js'
import { Button } from '../Button/Button.js'
import { Popover } from '../Popover/Popover.js'
import { VisuallyHidden } from '../Text/index.js'
import { mergeClasses } from '../utils.js'

export type SyncIndicatorState = 'synced' | 'saving' | 'reconnecting' | 'offline' | 'unsynced'

export interface SyncIndicatorProps {
	state: SyncIndicatorState
	/** Shown beside the icon on trouble only; also names it. Announced, except for `saving`. */
	text?: string
	/** Edits may be lost: `text` stays visible on narrow bars too */
	atRisk?: boolean
	/** Details, shown in a popover */
	children?: React.ReactNode
}

const ICONS = {
	synced: IcSynced,
	saving: IcSyncing,
	reconnecting: IcReconnecting,
	offline: IcOffline,
	unsynced: IcUnsynced
}

/** How long the end of a trouble stays in the live region */
const ANNOUNCE_MS = 2000

/** Whether everything is saved on the server: one quiet icon for `DocBar`'s `status` slot. */
export function SyncIndicator({ state, text, atRisk, children }: SyncIndicatorProps) {
	const { t } = useLibTranslation()
	const labels: Record<SyncIndicatorState, string> = {
		synced: t('All changes saved'),
		saving: t('Saving…'),
		reconnecting: t('Reconnecting…'),
		offline: t('Offline'),
		unsynced: t('Unsynced changes')
	}
	const label = text ?? labels[state]
	const Icon = ICONS[state]

	// The end of a trouble only empties the text, which no screen reader announces
	const inTrouble = !!text && state !== 'saving'
	const hadTrouble = React.useRef(false)
	const [recovered, setRecovered] = React.useState(false)
	React.useEffect(() => {
		if (inTrouble) hadTrouble.current = true
		if (inTrouble || state !== 'synced' || !hadTrouble.current) return
		hadTrouble.current = false
		setRecovered(true)
		const timer = setTimeout(() => setRecovered(false), ANNOUNCE_MS)
		return () => {
			clearTimeout(timer)
			setRecovered(false)
		}
	}, [state, inTrouble])

	return (
		<div className={mergeClasses('c-docbar-sync', atRisk && 'at-risk')}>
			<Popover
				trigger={<Button variant="ghost" size="sm" icon={<Icon />} aria-label={label} />}
				width="sm"
				aria-label={t('Sync status')}
			>
				<div className="p-2">{children ?? label}</div>
			</Popover>
			{/* Always mounted: a live region announces only changes to what it already holds */}
			<span role="status" className="c-docbar-sync-text">
				{state === 'saving' && text ? <span aria-hidden="true">{text}</span> : text}
				{recovered && <VisuallyHidden>{t('All changes saved')}</VisuallyHidden>}
			</span>
		</div>
	)
}

// vim: ts=4
