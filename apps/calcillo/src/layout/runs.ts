// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Line breaking of styled text runs, shared by the canvas and SVG painters. No React, no DOM,
// no Yjs — text measuring is injected.

import type { Style } from '../model/style'

/** A piece of a cell's text in one (fully resolved) style */
export interface TextRun {
	text: string
	style: Style
}

/** One painted line; an empty line has no runs */
export interface TextLine {
	w: number
	runs: (TextRun & { w: number })[]
}

/** Split at explicit newlines, which may fall inside a run; no empty runs */
function paragraphs(runs: readonly TextRun[]): TextRun[][] {
	const out: TextRun[][] = [[]]
	for (const { text, style } of runs) {
		text.split('\n').forEach((part, i) => {
			if (i) out.push([])
			if (part) out[out.length - 1].push({ text: part, style })
		})
	}
	return out
}

/**
 * Lines of `runs`: newlines always break; with `wrap`, also greedy word wrap to `width` (a word
 * may span runs, and a word wider than `width` gets a line of its own).
 */
export function layoutLines(
	runs: readonly TextRun[],
	width: number,
	wrap: boolean | undefined,
	measure: (text: string, style: Style) => number
): TextLine[] {
	const out: TextLine[] = []
	for (const para of paragraphs(runs)) {
		const text = para.map((r) => r.text).join('')
		/** The open line, its first character, and its width before its last piece */
		let cur: TextLine = { w: 0, runs: [] }
		let start = 0
		let before = 0
		/** The run that the last piece is from, and its offset: they only advance, so a paragraph of
		 *  many runs costs no more than its length */
		let run = 0
		let at = 0
		/** Extend the open line to the character `to` */
		const extend = (to: number) => {
			// the last piece may go on: measured again as a whole
			if (cur.runs.length) {
				cur.runs.pop()
				cur.w = before
			}
			for (; run < para.length; at += para[run++].text.length) {
				const { text: full, style } = para[run]
				const part = full.slice(Math.max(0, start - at), Math.max(0, to - at))
				if (part) {
					const w = measure(part, style)
					before = cur.w
					cur.runs.push({ text: part, style, w })
					cur.w += w
				}
				if (at + full.length >= to) break
			}
		}
		if (!wrap) {
			extend(text.length)
			out.push(cur)
			continue
		}
		for (let pos = 0; pos <= text.length; ) {
			const space = text.indexOf(' ', pos)
			const end = space < 0 ? text.length : space
			const n = cur.runs.length
			if (!n) start = pos
			const was = { w: cur.w, last: cur.runs[n - 1], run, at }
			extend(end)
			if (n && cur.w > width) {
				// without the new word, which opens the next line
				cur.runs.splice(n - 1, Number.POSITIVE_INFINITY, was.last)
				cur.w = was.w
				out.push(cur)
				cur = { w: 0, runs: [] }
				start = pos
				run = was.run
				at = was.at
				extend(end)
			}
			pos = end + 1
		}
		out.push(cur)
	}
	return out
}

// vim: ts=4
