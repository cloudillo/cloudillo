// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { mergeClasses } from '@cloudillo/react'
import * as React from 'react'
import type { Bounds } from 'react-svg-canvas'

import { useFloatingBarPosition } from '../hooks/useFloatingBarPosition.js'

export interface FloatingPropertyBarProps {
	/** Screen-space bounds of the selection; null hides the bar */
	screenBounds: Bounds | null
	/** Rotation of the selection in degrees */
	rotation?: number
	/** Height at the top of the window the bar must not cover */
	topReserved?: number
	className?: string
	/** 'group' for a bar whose buttons are not direct children: it has no arrow-key focus */
	role?: 'toolbar' | 'group'
	'aria-label': string
	/** Triggers. Only buttons that are direct children of the bar take part in arrow-key focus. */
	children?: React.ReactNode
}

function barButtons(bar: HTMLElement | null): HTMLButtonElement[] {
	return bar
		? Array.from(bar.querySelectorAll<HTMLButtonElement>(':scope > button:not(:disabled)'))
		: []
}

/** The frame of a floating property bar: placement next to the selection and toolbar keyboard use. */
export function FloatingPropertyBar({
	screenBounds,
	rotation = 0,
	topReserved,
	className,
	role = 'toolbar',
	'aria-label': ariaLabel,
	children
}: FloatingPropertyBarProps) {
	const barRef = React.useRef<HTMLDivElement | null>(null)
	const activeRef = React.useRef<HTMLButtonElement | null>(null)
	const { position, measured } = useFloatingBarPosition(
		barRef,
		screenBounds,
		rotation,
		topReserved
	)

	function setActive(buttons: HTMLButtonElement[], active: HTMLButtonElement) {
		activeRef.current = active
		for (const button of buttons) button.tabIndex = button === active ? 0 : -1
	}

	// No dependency array: the buttons follow the selection. Keeps exactly one Tab stop.
	React.useLayoutEffect(() => {
		const buttons = barButtons(barRef.current)
		if (!buttons.length) return
		setActive(buttons, buttons.find((b) => b === activeRef.current) ?? buttons[0])
	})

	// React events also bubble here from popovers portaled out of the bar, so both handlers act
	// only when the event target is one of the bar's own buttons.
	function handleFocus(evt: React.FocusEvent) {
		const buttons = barButtons(barRef.current)
		const target = buttons.find((b) => b === evt.target)
		if (target) setActive(buttons, target)
	}

	function handleKeyDown(evt: React.KeyboardEvent) {
		if (evt.ctrlKey || evt.metaKey || evt.altKey || evt.shiftKey) return
		const buttons = barButtons(barRef.current)
		const index = buttons.indexOf(evt.target as HTMLButtonElement)
		if (index < 0) return

		let next: number
		if (evt.key === 'ArrowRight') next = (index + 1) % buttons.length
		else if (evt.key === 'ArrowLeft') next = (index - 1 + buttons.length) % buttons.length
		else if (evt.key === 'Home') next = 0
		else if (evt.key === 'End') next = buttons.length - 1
		else return

		evt.preventDefault()
		// The canvas apps nudge the selection with the arrow keys
		evt.stopPropagation()
		buttons[next].focus()
	}

	if (!position) return null

	return (
		<div
			ref={barRef}
			role={role}
			aria-label={ariaLabel}
			className={mergeClasses('c-floating-bar', className)}
			style={{
				// Hidden at the origin until measured: the clamp needs the real width, and a hidden
				// box near the right edge would still add scrollable overflow. Hanging off the left
				// edge does not.
				top: measured ? position.top : 0,
				left: measured ? position.left : 0,
				transform: 'translateX(-50%)',
				visibility: measured ? undefined : 'hidden'
			}}
			onFocus={handleFocus}
			onKeyDown={handleKeyDown}
		>
			{children}
		</div>
	)
}

// vim: ts=4
