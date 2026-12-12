// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

import { mergeClasses } from '../utils.js'

export type FcdDetailsMode = 'overlay'

/** Built-in mobile filter toggle state, provided when `filterLabel` is set */
export interface FcdFilterContextValue {
	filterLabel: string
	filterId: string
	filterOpen: boolean
	setFilterOpen: (open: boolean) => void
}

export const FcdFilterContext = React.createContext<FcdFilterContextValue | undefined>(undefined)

/**
 * Fcd width (rem) from which details docks beside content. Mirrors `@container fcd
 * (width >= 79.75rem)` in components.css "FCD Details": update both together.
 */
export const FCD_DOCK_REM = 79.75

const FcdDockedContext = React.createContext(false)

/** Whether the enclosing `Fcd.Container` docks details beside content (false outside one) */
export function useFcdDocked(): boolean {
	return React.useContext(FcdDockedContext)
}

export interface FcdContainerProps {
	className?: string
	children?: React.ReactNode
	/**
	 * Full-width bar (e.g. a `DocBar`) rendered flush above the filter/content/details grid.
	 * Below md the filter drawer and the details sheet open under it.
	 */
	bar?: React.ReactNode
	/**
	 * Where the details panel sits relative to content.
	 * - unset (default): details docks beside content at md+ while there is room, and overlays
	 *   once content would drop below its floor width.
	 * - `'overlay'`: details is always an absolute overlay inside the container; it never docks.
	 */
	detailsMode?: FcdDetailsMode
	/** Width of the details panel where it docks or overlays (CSS length, sets `--fcd-details-width`) */
	detailsWidth?: string
	/**
	 * Renders a mobile (<md) toggle row at the top of `Fcd.Content` that opens the filter;
	 * `Fcd.Filter` then manages its own visibility (no `isVisible`/`hide` needed).
	 */
	filterLabel?: string
}

export function FcdContainer({
	className,
	children,
	bar,
	detailsMode,
	detailsWidth,
	filterLabel
}: FcdContainerProps) {
	const filterId = React.useId()
	const [filterOpen, setFilterOpen] = React.useState(false)
	const ctx = React.useMemo(
		() => (filterLabel ? { filterLabel, filterId, filterOpen, setFilterOpen } : undefined),
		[filterLabel, filterId, filterOpen]
	)
	const mainRef = React.useRef<HTMLElement>(null)
	const [docked, setDocked] = React.useState(false)

	// Layout effect so the first paint is right; measures the content box, like the container query
	React.useLayoutEffect(() => {
		const el = mainRef.current
		if (!el || detailsMode === 'overlay') {
			setDocked(false)
			return
		}
		const check = (width: number) =>
			setDocked(
				width >=
					FCD_DOCK_REM * parseFloat(getComputedStyle(document.documentElement).fontSize)
			)
		const cs = getComputedStyle(el)
		check(el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight))
		if (typeof ResizeObserver === 'undefined') return
		const ro = new ResizeObserver(([entry]) => {
			const box = entry?.contentBoxSize?.[0]
			check(box ? box.inlineSize : (entry?.contentRect.width ?? 0))
		})
		ro.observe(el)
		return () => ro.disconnect()
	}, [detailsMode])

	return (
		<FcdFilterContext.Provider value={ctx}>
			<FcdDockedContext.Provider value={docked}>
				<main
					ref={mainRef}
					className={mergeClasses(
						'c-fcd c-container fluid w-100 h-100',
						detailsMode === 'overlay' && 'details-overlay',
						className
					)}
					style={
						detailsWidth
							? ({ '--fcd-details-width': detailsWidth } as React.CSSProperties)
							: undefined
					}
				>
					{bar && <div className="c-fcd-bar">{bar}</div>}
					<div className="row c-fcd-grid fill">{children}</div>
				</main>
			</FcdDockedContext.Provider>
		</FcdFilterContext.Provider>
	)
}

// vim: ts=4
