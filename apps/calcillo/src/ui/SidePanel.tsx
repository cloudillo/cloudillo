// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Frame of every side panel: fixed width, header with a close button, scrolling content

import { Button, IcAdd, IcClose, Panel } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

function PanelHeader({
	title,
	addLabel,
	onAdd,
	onClose
}: {
	title: string
	addLabel: string
	/** Absent: no add button */
	onAdd?: () => void
	onClose(): void
}) {
	const { t } = useTranslation()
	return (
		<div className="c-hbox">
			<h3 className="flex-fill m-0">{title}</h3>
			{onAdd && (
				<Button
					variant="link"
					icon={<IcAdd />}
					title={addLabel}
					aria-label={addLabel}
					onClick={onAdd}
				/>
			)}
			<Button
				variant="link"
				icon={<IcClose />}
				title={t('Close')}
				aria-label={t('Close')}
				onClick={onClose}
			/>
		</div>
	)
}

export interface SidePanelProps {
	width?: string
	title: string
	/** Name of the add button; needed with `onAdd` */
	addLabel?: string
	/** Absent: no add button */
	onAdd?: () => void
	onClose(): void
	children: React.ReactNode
}

export function SidePanel({
	width = '18rem',
	title,
	addLabel = '',
	onAdd,
	onClose,
	children
}: SidePanelProps) {
	return (
		<Panel style={{ width, flexShrink: 0 }}>
			<div className="c-vbox g-2 p-2 h-100" style={{ overflowY: 'auto' }}>
				<PanelHeader title={title} addLabel={addLabel} onAdd={onAdd} onClose={onClose} />
				{children}
			</div>
		</Panel>
	)
}

// vim: ts=4
