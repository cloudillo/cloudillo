// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// A toolbar that is always one row: the groups that do not fit move to a panel behind a More button.

import { Button, IcMore, Toolbar, ToolbarDivider } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

export function OverflowToolbar({ groups }: { groups: React.ReactNode[] }) {
	const { t } = useTranslation()
	const panelId = React.useId()
	const stripRef = React.useRef<HTMLDivElement>(null)
	const moreRef = React.useRef<HTMLButtonElement>(null)
	const count = groups.length
	const [fit, setFit] = React.useState(count)
	const [open, setOpen] = React.useState(false)

	// The strip wraps but shows only its first line, so a group fits if it is on that line.
	// More takes room too, so it goes away about 36px later than it came
	React.useLayoutEffect(() => {
		const strip = stripRef.current
		if (!strip) return
		const items = Array.from(strip.children) as HTMLElement[]
		const measure = () => {
			const n = items.filter((el) => el.offsetTop === items[0]?.offsetTop).length
			setFit(n)
			if (n === count) setOpen(false)
		}
		measure()
		const ro = new ResizeObserver(measure)
		for (const el of [strip, ...items]) ro.observe(el)
		return () => ro.disconnect()
	}, [count])

	React.useEffect(() => {
		if (!open) return
		const onDown = (e: PointerEvent) => {
			const el = e.target as Element
			// the menus of the panel's own controls are portaled to #popper-container
			if (stripRef.current?.parentElement?.contains(el)) return
			if (!el.closest('#popper-container')) setOpen(false)
		}
		document.addEventListener('pointerdown', onDown)
		return () => document.removeEventListener('pointerdown', onDown)
	}, [open])

	const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
		if (e.key !== 'Escape' || !open) return
		const el = e.target as Element
		// React also bubbles keys out of portaled menus; and an open font list closes alone
		if (!e.currentTarget.contains(el)) return
		if (el !== moreRef.current && el.getAttribute('aria-expanded') === 'true') return
		setOpen(false)
		moreRef.current?.focus()
	}

	return (
		<Toolbar className="calcillo-toolbar" onKeyDown={onKeyDown}>
			<div ref={stripRef} className="calcillo-tool-strip">
				{groups.map((group, i) => (
					// inert: the clipped copies must not take focus or be read out
					<div key={i} className="calcillo-tool-group" inert={i >= fit}>
						{i > 0 && <ToolbarDivider />}
						{group}
					</div>
				))}
			</div>
			{fit < count && (
				<>
					<Button
						ref={moreRef}
						variant="ghost"
						size="sm"
						immediate
						icon={<IcMore />}
						aria-label={t('More')}
						aria-expanded={open}
						aria-controls={panelId}
						onClick={() => setOpen((v) => !v)}
					/>
					{/* Not a library Popover/Menu: those are in the top layer, above the font list and
					    the touch menus (#popper-container) that open from here.
					    Hidden, not unmounted: ColorInput commits up to 1s after the last pick */}
					<div
						id={panelId}
						className="calcillo-tool-more"
						role="group"
						aria-label={t('More')}
						hidden={!open}
					>
						{groups.slice(fit).map((group, i) => (
							<div key={fit + i} className="calcillo-tool-group">
								{group}
							</div>
						))}
					</div>
				</>
			)}
		</Toolbar>
	)
}

// vim: ts=4
