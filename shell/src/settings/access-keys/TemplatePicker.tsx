// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { Card, Grid, HBox } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { IcCalendar, IcCode, IcFolderStarred, IcInstall, IcSecurity } from '../../icons.js'
import { type KeyTemplateId, TEMPLATES } from './model.js'

const ICONS: Record<KeyTemplateId, React.ReactNode> = {
	dav: <IcCalendar />,
	folder: <IcFolderStarred />,
	apkg: <IcInstall />,
	custom: <IcCode />,
	full: <IcSecurity />
}

/** Card grid of key templates (`only`: the ids to offer); picking one only reports its id */
export function TemplatePicker({
	onPick,
	only
}: {
	onPick: (id: KeyTemplateId) => void
	only?: readonly KeyTemplateId[]
}) {
	const { t } = useTranslation()
	return (
		<Grid min="16rem" gap={2}>
			{TEMPLATES(t)
				.filter((tpl) => !only || only.includes(tpl.id))
				.map((tpl) => (
					<Card
						key={tpl.id}
						variant="outline"
						color={tpl.id === 'full' ? 'warning' : undefined}
						padding={2}
						title={
							<HBox gap={1} align="center">
								{ICONS[tpl.id]}
								{tpl.label}
							</HBox>
						}
						description={tpl.description}
						onClick={() => onPick(tpl.id)}
					/>
				))}
		</Grid>
	)
}

// vim: ts=4
