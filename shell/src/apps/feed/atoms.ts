// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { atomWithStorage } from 'jotai/utils'

export type FeedViewMode = 'full' | 'compact'

/** The feed's card density (the View toggle in `FeedFilterBar`) */
export const feedViewModeAtom = atomWithStorage<FeedViewMode>('cloudillo:feed-view-mode', 'full')

// vim: ts=4
