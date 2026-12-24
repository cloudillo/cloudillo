// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The panels beside the grid.

import * as React from 'react'

import type { SheetRange } from '../grid/sheet-range'
import type { SheetId } from '../model/ids'
import type { SheetSession } from '../session/session'
import { CondFormatPanel } from './CondFormatPanel'
import { FindReplace } from './FindReplace'
import { NamedRangesPanel } from './NamedRangesPanel'
import { ValidationPanel } from './ValidationPanel'

export type SidePanel = 'names' | 'condFormat' | 'validation' | 'find'

export interface SidePanelsProps {
	open: Record<SidePanel, boolean>
	session: SheetSession
	sheetId: SheetId
	readOnly: boolean
	getSelection(): SheetRange | null
	onJump(r: SheetRange): void
	/** `onJump` of the names panel */
	onJumpName(r: SheetRange): void
	/** Absent without a document to link to */
	onCopyLink?(nav: string): void
	onClose(panel: SidePanel): void
}

export function SidePanels(props: SidePanelsProps) {
	const { open, session, sheetId, readOnly, getSelection, onJump, onClose } = props
	const common = { session, sheetId, readOnly, getSelection }
	return (
		<>
			{open.names && (
				<NamedRangesPanel
					{...common}
					onCopyLink={props.onCopyLink}
					onJump={props.onJumpName}
					onClose={() => onClose('names')}
				/>
			)}
			{open.condFormat && (
				<CondFormatPanel
					{...common}
					onJump={onJump}
					onClose={() => onClose('condFormat')}
				/>
			)}
			{open.validation && (
				<ValidationPanel
					{...common}
					onJump={onJump}
					onClose={() => onClose('validation')}
				/>
			)}
			{open.find && (
				<FindReplace {...common} onJump={onJump} onClose={() => onClose('find')} />
			)}
		</>
	)
}

// vim: ts=4
