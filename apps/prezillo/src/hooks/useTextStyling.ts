// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Hook for text styling operations (alignment, font size, bold, italic, underline)
 */

import * as React from 'react'

import type { ObjectId } from '../crdt'
import { type resolveTextStyle, updateObjectTextStyle } from '../crdt'
import type { UsePrezilloDocumentResult } from './usePrezilloDocument'

export interface UseTextStylingOptions {
	prezillo: UsePrezilloDocumentResult
	selectedTextObject: { id: string; obj: unknown } | null
	selectedTextStyle: ReturnType<typeof resolveTextStyle> | null
}

export interface UseTextStylingResult {
	handleTextAlignChange: (align: 'left' | 'center' | 'right' | 'justify') => void
	handleVerticalAlignChange: (align: 'top' | 'middle' | 'bottom') => void
	handleFontSizeChange: (size: number) => void
	handleBoldToggle: () => void
	handleItalicToggle: () => void
	handleUnderlineToggle: () => void
}

export function useTextStyling({
	prezillo,
	selectedTextObject,
	selectedTextStyle
}: UseTextStylingOptions): UseTextStylingResult {
	const setStyle = React.useCallback(
		(style: Parameters<typeof updateObjectTextStyle>[3]) => {
			if (!selectedTextObject) return
			const id = selectedTextObject.id as ObjectId
			prezillo.edit(() => updateObjectTextStyle(prezillo.yDoc, prezillo.doc, id, style))
		},
		[prezillo.edit, prezillo.yDoc, prezillo.doc, selectedTextObject]
	)

	// Handle text alignment change
	const handleTextAlignChange = React.useCallback(
		(align: 'left' | 'center' | 'right' | 'justify') => {
			const taMap = { left: 'l', center: 'c', right: 'r', justify: 'j' } as const
			setStyle({ ta: taMap[align] })
		},
		[setStyle]
	)

	// Handle vertical alignment change
	const handleVerticalAlignChange = React.useCallback(
		(align: 'top' | 'middle' | 'bottom') => {
			const vaMap = { top: 't', middle: 'm', bottom: 'b' } as const
			setStyle({ va: vaMap[align] })
		},
		[setStyle]
	)

	// Handle font size change
	const handleFontSizeChange = React.useCallback(
		(size: number) => {
			setStyle({ fs: size })
		},
		[setStyle]
	)

	// Handle bold toggle
	const handleBoldToggle = React.useCallback(() => {
		if (!selectedTextStyle) return
		// Toggle bold: if currently bold, remove it (null to reset to default); otherwise set bold
		const newWeight = selectedTextStyle.fontWeight === 'bold' ? null : 'bold'
		setStyle({ fw: newWeight })
	}, [setStyle, selectedTextStyle])

	// Handle italic toggle
	const handleItalicToggle = React.useCallback(() => {
		if (!selectedTextStyle) return
		// Toggle italic: if currently italic, remove it (null); otherwise set true
		const newItalic = selectedTextStyle.fontItalic ? null : true
		setStyle({ fi: newItalic })
	}, [setStyle, selectedTextStyle])

	// Handle underline toggle
	const handleUnderlineToggle = React.useCallback(() => {
		if (!selectedTextStyle) return
		const currentDecoration = selectedTextStyle.textDecoration
		// Toggle underline: if currently underline, remove it (null); otherwise set underline
		const newDecoration = currentDecoration === 'underline' ? null : 'u'
		setStyle({ td: newDecoration })
	}, [setStyle, selectedTextStyle])

	return {
		handleTextAlignChange,
		handleVerticalAlignChange,
		handleFontSizeChange,
		handleBoldToggle,
		handleItalicToggle,
		handleUnderlineToggle
	}
}

// vim: ts=4
