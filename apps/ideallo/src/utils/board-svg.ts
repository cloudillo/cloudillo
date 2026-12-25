// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The svg the board is drawn in.
 *
 * Never look it up as "the first svg in the app": the DocBar's icons are svgs too and come first in
 * the DOM, so that measures a toolbar icon instead of the board.
 */
export function boardSvg(): SVGSVGElement | null {
	return document.querySelector<SVGSVGElement>('.ideallo-canvas > svg')
}

/** Client (window) coordinates relative to the board svg, which is what `translateTo` expects */
export function clientToBoard(clientX: number, clientY: number): [number, number] {
	const { left, top } = boardSvg()?.getBoundingClientRect() ?? { left: 0, top: 0 }
	return [clientX - left, clientY - top]
}

// vim: ts=4
