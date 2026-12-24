// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Shared by the manifest and the document code. Keep it free of imports: the manifest is
// bundled in-process at build time.

export const APP_NAME = 'calcillo'

/** Document schema this build writes (stamped into `m.schema`); a higher one is read-only */
export const CALCILLO_SCHEMA = 2

/** Oldest schema this build can upgrade (`io/legacy-v1.ts`); a document below it is read-only */
export const CALCILLO_MIN_SCHEMA = 0

/** First schema with the new layout: an older document is converted by swap, never in place */
export const CALCILLO_SWAP_BELOW = 2

// vim: ts=4
