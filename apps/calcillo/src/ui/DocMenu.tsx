// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The DocBar's menu: whole-workbook actions (DOC_MENU in menus.ts) and the app version. Owns the
// file input of *Import xlsx…*.

import { DocBarMenu, MenuDivider, MenuHeader, useDialog } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { importXlsx } from '../io/xlsx-import'
import type { SheetSession } from '../session/session'
import { Items } from './ContextMenu'
import { type ImportMessage, importFailure, importWarnings } from './import-message'
import { DOC_MENU, visibleItems } from './menus'

declare const __APP_VERSION__: string

export interface DocMenuProps {
	session: SheetSession
	readOnly: boolean
	/** Whether the document has the server's state now; the parent renders again when it changes */
	isSynced(): boolean
	/** An import starts or ends. The parent may unmount this menu while it runs */
	onImporting?(importing: boolean): void
}

export function DocMenu({ session, readOnly, isSynced, onImporting }: DocMenuProps) {
	const { t } = useTranslation()
	const dialog = useDialog()
	const xlsxInput = React.useRef<HTMLInputElement>(null)
	const [, rerender] = React.useReducer((n: number) => n + 1, 0)
	// what is disabled depends on the content
	React.useEffect(() => session.subscribe(rerender), [session])

	const importFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
		const file = e.target.files?.[0]
		e.target.value = ''
		if (!file) return
		let message: ImportMessage | undefined
		onImporting?.(true)
		try {
			const { warnings } = await importXlsx(session.yDoc, await file.arrayBuffer(), {
				locale: session.locale(),
				isSynced,
				canWrite: session.canWrite
			})
			message = importWarnings(t, warnings)
		} catch (err) {
			console.error('[Import] xlsx import failed:', err)
			message = importFailure(t, err)
		} finally {
			// before the dialog: the busy state may have replaced its container
			onImporting?.(false)
		}
		if (message) await dialog.tell(...message)
	}

	return (
		<>
			<DocBarMenu>
				<Items
					items={visibleItems(DOC_MENU, readOnly)}
					ctx={{
						session,
						online: isSynced(),
						importXlsx: () => xlsxInput.current?.click()
					}}
				/>
				<MenuDivider />
				<MenuHeader>Calcillo v{__APP_VERSION__}</MenuHeader>
			</DocBarMenu>
			<input
				ref={xlsxInput}
				type="file"
				accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
				hidden
				onChange={(e) => void importFile(e)}
			/>
		</>
	)
}

// vim: ts=4
