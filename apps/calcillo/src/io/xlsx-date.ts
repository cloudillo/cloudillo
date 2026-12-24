// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Serial ↔ the `Date` ExcelJS holds. They mirror its own mapping, which counts from 1899-12-30, so
// serials round-trip; below serial 60 that differs from the calendar of `engine/value.ts`.

/** Serial of 1970-01-01 */
const UNIX_EPOCH = 25569
const DAY_MS = 86_400_000

export function excelJsToSerial(d: Date): number {
	return UNIX_EPOCH + d.getTime() / DAY_MS
}

export function serialToExcelJs(serial: number): Date {
	return new Date(Math.round((serial - UNIX_EPOCH) * DAY_MS))
}

// vim: ts=4
