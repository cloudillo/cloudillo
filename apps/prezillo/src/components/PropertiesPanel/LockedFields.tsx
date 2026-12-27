// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { Button } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

export interface LockedFieldsProps {
	locked: boolean
	/** Shows an unlock button; without it, a hint to use the lock toggle of the `ObjectHeader` */
	onUnlock?: () => void
	unlockLabel?: string
	children: React.ReactNode
}

/** Property sections of one object; all of them are out of reach while the object is locked */
export function LockedFields({ locked, onUnlock, unlockLabel, children }: LockedFieldsProps) {
	const { t } = useTranslation()
	return (
		<>
			{locked &&
				(onUnlock ? (
					<div className="c-hbox align-items-center g-2 mb-2">
						<span className="flex-fill">{t('Locked')}</span>
						<Button size="sm" onClick={onUnlock}>
							{unlockLabel ?? t('Unlock')}
						</Button>
					</div>
				) : (
					<div className="c-empty-message">
						{t(
							'Locked. Unlock it with the lock button above, or its layer in the Layers tab.'
						)}
					</div>
				))}
			<div
				className={`c-vbox g-2${locked ? ' c-property-editor--locked' : ''}`}
				inert={locked}
			>
				{children}
			</div>
		</>
	)
}

// vim: ts=4
