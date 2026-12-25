// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The guarded `prezillo.edit` for the panels and the toolbar, which would otherwise pass it down
 * through every section.
 */

import type { EditFn } from '@cloudillo/crdt'
import * as React from 'react'

const EditContext = React.createContext<EditFn | null>(null)

export const EditProvider = EditContext.Provider

export function useEdit(): EditFn {
	const edit = React.useContext(EditContext)
	if (!edit) throw new Error('useEdit needs an EditProvider')
	return edit
}

// vim: ts=4
