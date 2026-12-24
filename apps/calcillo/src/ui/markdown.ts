// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Literal text for a dialog, whose body is Markdown */
export const escapeMarkdown = (s: string) => s.replace(/[!-/:-@[-`{-~]/g, '\\$&')

// vim: ts=4
