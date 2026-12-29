// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * @cloudillo/canvas-text - Rich text display, editing, and SVG export
 *
 * Public API for canvas apps (prezillo, ideallo) to render and edit
 * rich text with collaborative editing via Yjs.
 */

export type { RichTextDisplayProps } from './components/RichTextDisplay'
// Components
export { RichTextDisplay } from './components/RichTextDisplay'
export type { CaretPoint, RichTextEditorProps } from './components/RichTextEditor'
export { RichTextEditor } from './components/RichTextEditor'
// Delta parsing
export { deltaToLines } from './delta-parser'
// Measurement
export { measureTextWidth } from './measure'
export type { MeasureTextOptions } from './measure-height'
export {
	clearTextMeasurements,
	measureRichTextHeight,
	useTextMeasureRev
} from './measure-height'
// SVG export
export { createRichTextSVGElement } from './svg-export'
// Types
export type {
	BaseTextStyle,
	ContainerStyle,
	DeltaOp,
	PositionedLine,
	PositionedRun,
	RichTextLayout,
	RichTextRunStyle,
	TextBounds,
	TextLine,
	TextRun
} from './types'

// vim: ts=4
