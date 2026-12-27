// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

interface Point {
	x: number
	y: number
}

/** Canvas coordinates to the ones stored: relative to the template frame or the page */
export function toStoredPosition(
	{ x, y }: Point,
	{
		prototypeTemplateOffset: template,
		pageOffset: page
	}: { prototypeTemplateOffset?: Point; pageOffset?: Point }
): Point {
	return {
		x: x - (template?.x ?? 0) - (page?.x ?? 0),
		y: y - (template?.y ?? 0) - (page?.y ?? 0)
	}
}

// vim: ts=4
