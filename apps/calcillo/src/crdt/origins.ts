// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Transaction origins. Remote updates carry the provider as origin (implicit, never ours).
// Only USER_ORIGIN is tracked by the undo manager.

/** A local user edit — undoable */
export const USER_ORIGIN = 'calcillo:user'
/** Delete-only repair (`healOnLoad`) — not undoable */
export const REPAIR_ORIGIN = 'calcillo:repair'
/** Old document converted into a new one, or xlsx import into an empty one — not undoable */
export const IMPORT_ORIGIN = 'calcillo:import'
/** First-sheet creation (`ensureWorkbook`) — not undoable */
export const INIT_ORIGIN = 'calcillo:init'

// vim: ts=4
