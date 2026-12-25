// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The CSS of displayed text. RichTextDisplay draws with it and measureRichTextHeight measures with
 * it, so the two cannot disagree about a height.
 */

import type * as React from 'react'

import type { ResolvedRunStyle } from './measure'
import type { BaseTextStyle, TextLine, TextRun } from './types'

/** Convert resolved run style to CSS properties */
export function resolvedToCSS(resolved: ResolvedRunStyle): React.CSSProperties {
	const style: React.CSSProperties = {
		fontFamily: resolved.fontFamily,
		fontSize: `${resolved.fontSize}px`,
		fontWeight: resolved.fontWeight,
		fontStyle: resolved.fontItalic ? 'italic' : 'normal',
		color: resolved.color
	}

	const decorations: string[] = []
	if (resolved.underline) decorations.push('underline')
	if (resolved.strikethrough) decorations.push('line-through')
	if (decorations.length > 0) {
		style.textDecoration = decorations.join(' ')
	}

	if (resolved.letterSpacing && resolved.letterSpacing !== 0) {
		style.letterSpacing = `${resolved.letterSpacing}px`
	}

	return style
}

/** The element of one line. List markers come from the classes, styled in the apps' CSS. */
export function lineAttrs(
	line: TextLine,
	baseStyle: BaseTextStyle
): { className?: string; style: React.CSSProperties; 'data-index'?: number } {
	const style = { minHeight: `${baseStyle.fontSize * baseStyle.lineHeight}px` }
	if (line.listType === 'bullet') return { className: 'rt-list-bullet', style }
	if (line.listType === 'ordered' && line.listIndex !== undefined) {
		return { className: 'rt-list-ordered', style, 'data-index': line.listIndex }
	}
	return { style }
}

/** An empty run still has to take up a line */
export function runText(run: TextRun): string {
	return run.text || '\u00A0'
}

const TEXT_ALIGN_CSS: Record<string, React.CSSProperties['textAlign']> = {
	left: 'left',
	center: 'center',
	right: 'right',
	justify: 'justify'
}

/** The block all lines are laid out in */
export function textBlockCSS(baseStyle: BaseTextStyle): React.CSSProperties {
	return {
		width: '100%',
		fontFamily: baseStyle.fontFamily,
		fontSize: `${baseStyle.fontSize}px`,
		fontWeight: baseStyle.fontWeight,
		fontStyle: baseStyle.fontItalic ? 'italic' : 'normal',
		color: baseStyle.fill,
		lineHeight: baseStyle.lineHeight,
		letterSpacing: `${baseStyle.letterSpacing}px`,
		textAlign: TEXT_ALIGN_CSS[baseStyle.textAlign],
		wordWrap: 'break-word',
		whiteSpace: 'pre-wrap',
		overflowWrap: 'break-word'
	}
}

// vim: ts=4
