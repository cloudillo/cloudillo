// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { closeCodeError } from '@cloudillo/core'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { IcError } from '../../icons.js'
import { Button } from '../Button/Button.js'
import { EmptyState } from '../EmptyState/index.js'

export interface CloseCodeErrorProps {
	/** Close code the CRDT connection stopped on */
	code?: number
	icon?: React.ReactNode
}

/** Full-page error for a stopped CRDT connection, with Retry when a reload can help. */
export function CloseCodeError({ code, icon }: CloseCodeErrorProps) {
	const { t } = useTranslation()
	const e = closeCodeError(code)
	return (
		<EmptyState
			fill
			color="error"
			icon={icon ?? <IcError />}
			title={t(e.title)}
			actions={e.retry && <Button onClick={() => location.reload()}>{t('Retry')}</Button>}
		/>
	)
}

// vim: ts=4
