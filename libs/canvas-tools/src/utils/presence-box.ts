// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Objects of one remote gesture that are sent, and drawn; the rest of a longer list is dropped */
export const MAX_PRESENCE_BOXES = 500

/** Where a remote user is taking an object */
export interface PresenceBox {
	id: string
	x: number
	y: number
	width: number
	height: number
	rotation?: number
}

export const isSize = (n: unknown): n is number => Number.isFinite(n) && (n as number) >= 0

/**
 * Whether an object box from awareness can be drawn: awareness is peer-controlled and never
 * runtime-validated. A zero size is fine, as a straight horizontal or vertical line has a flat box.
 */
export function isPresenceBox(value: unknown): value is PresenceBox {
	if (!value || typeof value !== 'object') return false
	const box = value as Record<string, unknown>
	return (
		typeof box.id === 'string' &&
		Number.isFinite(box.x) &&
		Number.isFinite(box.y) &&
		isSize(box.width) &&
		isSize(box.height) &&
		(box.rotation === undefined || Number.isFinite(box.rotation))
	)
}

// vim: ts=4
