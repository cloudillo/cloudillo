// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * RichTextDisplay - renders rich text content in SVG via foreignObject.
 *
 * Observes Y.Text changes and re-renders. Each line is a div; each run
 * is a <span> with inline styles merged from Delta attributes + baseStyle.
 *
 * This is the sole display component for all text objects in canvas apps
 * (prezillo text boxes, ideallo text labels and sticky notes).
 */

import * as React from 'react'
import type * as Y from 'yjs'

import { deltaToLines } from '../delta-parser'
import { resolveRunStyle } from '../measure'
import { lineAttrs, resolvedToCSS, runText, textBlockCSS } from '../text-css'
import type { BaseTextStyle, ContainerStyle, DeltaOp, TextLine, TextRun } from '../types'

export interface RichTextDisplayProps {
	x: number
	y: number
	width: number
	height: number
	yText: Y.Text
	baseStyle: BaseTextStyle
	containerStyle?: ContainerStyle
	/** CSS url(...) value for custom bullet icon, set as --bullet-icon CSS variable */
	bulletIconUrl?: string
	/** Allow clicking links (e.g., in presentation play mode) */
	linksClickable?: boolean
	/** Show as placeholder text (italic, gray) */
	isPlaceholder?: boolean
	/** Show only the first lines; the later ones keep their space */
	visibleLines?: number
	/** Goes to the `foreignObject`, for hosts that animate it */
	'data-anim-shape'?: string
}

const VERTICAL_ALIGN_CSS: Record<string, string> = {
	top: 'flex-start',
	middle: 'center',
	bottom: 'flex-end'
}

export function RichTextDisplay({
	x,
	y,
	width,
	height,
	yText,
	baseStyle,
	containerStyle,
	bulletIconUrl,
	linksClickable = false,
	isPlaceholder = false,
	visibleLines,
	'data-anim-shape': animShape
}: RichTextDisplayProps) {
	const [lines, setLines] = React.useState<TextLine[]>(() => {
		const delta = yText.toDelta() as DeltaOp[]
		return deltaToLines(delta)
	})

	// Observe Y.Text changes
	React.useEffect(() => {
		const handler = () => {
			const delta = yText.toDelta() as DeltaOp[]
			setLines(deltaToLines(delta))
		}

		yText.observe(handler)
		// Re-parse on mount in case yText changed between initial state and effect
		handler()

		return () => {
			yText.unobserve(handler)
		}
	}, [yText])

	const renderRun = (run: TextRun, index: number) => {
		const resolved = resolveRunStyle(run.style, baseStyle)
		if (isPlaceholder) {
			resolved.fontItalic = true
			resolved.color = '#999999'
		}
		const css = resolvedToCSS(resolved)
		// Inherited where it is the same, so that animating the colour of the block is seen
		if (resolved.color === baseStyle.fill && !containerStyle?.color) css.color = 'inherit'

		if (run.style.link && linksClickable) {
			return (
				<a
					key={index}
					href={run.style.link}
					target="_blank"
					rel="noopener noreferrer"
					style={{
						...css,
						textDecoration: 'underline'
					}}
				>
					{runText(run)}
				</a>
			)
		}

		if (run.style.link) {
			// In non-clickable mode, still show link styling but no click
			return (
				<span
					key={index}
					style={{
						...css,
						textDecoration: 'underline',
						pointerEvents: 'none'
					}}
				>
					{runText(run)}
				</span>
			)
		}

		return (
			<span key={index} style={css}>
				{runText(run)}
			</span>
		)
	}

	const renderLine = (line: TextLine, index: number) => {
		const attrs = lineAttrs(line, baseStyle)
		if (visibleLines !== undefined && index >= visibleLines) {
			attrs.style = { ...attrs.style, visibility: 'hidden' }
		}
		return (
			<div key={index} {...attrs}>
				{line.runs.map((run, i) => renderRun(run, i))}
			</div>
		)
	}

	const containerCSS: React.CSSProperties = {
		width: '100%',
		height: '100%',
		display: 'flex',
		alignItems: VERTICAL_ALIGN_CSS[baseStyle.verticalAlign] || 'flex-start',
		overflow: 'visible',
		pointerEvents: 'none'
	}

	const innerCSS: React.CSSProperties & Record<string, string | number | undefined> = {
		...textBlockCSS(baseStyle),
		...(isPlaceholder && { color: '#999999' })
	}

	// Set custom bullet icon CSS variable if provided
	if (bulletIconUrl) {
		innerCSS['--bullet-icon'] = bulletIconUrl
	}

	// Apply container style overrides
	if (containerStyle) {
		if (containerStyle.background) innerCSS.background = containerStyle.background
		if (containerStyle.padding !== undefined) innerCSS.padding = `${containerStyle.padding}px`
		if (containerStyle.borderRadius !== undefined)
			innerCSS.borderRadius = `${containerStyle.borderRadius}px`
		if (containerStyle.color) innerCSS.color = containerStyle.color
	}

	return (
		<foreignObject
			x={x}
			y={y}
			width={width}
			height={height}
			style={{ overflow: 'visible' }}
			data-anim-shape={animShape}
		>
			<div style={containerCSS} className={containerStyle?.className}>
				<div style={innerCSS} className={bulletIconUrl ? 'custom-bullet' : undefined}>
					{lines.map((line, i) => renderLine(line, i))}
				</div>
			</div>
		</foreignObject>
	)
}

// vim: ts=4
