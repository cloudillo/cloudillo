// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Shared by the manifest and the document code. Keep it free of imports: the manifest is
// bundled in-process at build time.

/** Schema this build writes (meta map `m`, key `schema`); a doc stamped higher is read-only */
export const PREZILLO_SCHEMA = 2

/** Oldest schema this build can migrate; a doc below it is read-only */
export const PREZILLO_MIN_SCHEMA = 0

// vim: ts=4
