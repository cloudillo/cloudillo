// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { IcLink } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

export interface InheritMarkerProps {
	/** Nothing is shown for a plain object */
	isInstance: boolean
	/** Whether the value is inherited from the template */
	isLocked: boolean
	/** Geometry needs a click to unlock; editing an appearance property overrides it by itself */
	kind: 'geometry' | 'appearance'
	/** Geometry only */
	onUnlock?: () => void
	onReset: () => void
}

/** Right end of a property row: a link = inherited from the template, a dot = overridden */
export function InheritMarker({
	isInstance,
	isLocked,
	kind,
	onUnlock,
	onReset
}: InheritMarkerProps) {
	const { t } = useTranslation()
	if (!isInstance) return null

	if (isLocked && kind === 'appearance') {
		const label = t('Inherited from the template. Editing overrides it.')
		return (
			<span className="c-inherit-marker" role="img" aria-label={label} title={label}>
				<IcLink />
			</span>
		)
	}

	const label = isLocked ? t('Click to unlock and edit') : t('Reset to template value')
	return (
		<button
			type="button"
			className={`c-property-lock__btn c-property-lock__btn--${isLocked ? 'locked' : 'reset'}`}
			onClick={isLocked ? onUnlock : onReset}
			aria-label={label}
			title={label}
		>
			{isLocked ? <IcLink /> : <span aria-hidden>●</span>}
		</button>
	)
}

// vim: ts=4
