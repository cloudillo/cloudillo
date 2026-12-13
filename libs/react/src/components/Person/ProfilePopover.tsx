// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getAppBus } from '@cloudillo/core'
import * as React from 'react'
import { createPortal } from 'react-dom'

import { useFullProfile } from '../../full-profile.js'
import { useLibTranslation } from '../../i18n.js'
import { profileNode, useProfile } from '../../profile-cache.js'
import { ActionSheet, ActionSheetItem } from '../ActionSheet/index.js'
import { Button } from '../Button/index.js'
import { useCanHover } from '../hooks.js'
import { overlayContainer, useAnchoredPosition } from '../Popover/Popover.js'
import { composeTriggerProps, mergeRefs, type TooltipTriggerProps } from '../Tooltip/Tooltip.js'
import { PersonActionsContext } from './PersonActionsContext.js'
import { PersonCard } from './PersonCard.js'

function stopPropagation(evt: React.SyntheticEvent) {
	evt.stopPropagation()
}

/**
 * Inside an open `<dialog>` that does not hold the trigger: a modal launched from the card
 * (a confirm, say). Its clicks and Escape are its own. An enclosing dialog does not count.
 */
function inForeignDialog(target: EventTarget | null, trigger: HTMLElement | null): boolean {
	const dialog = target instanceof Element ? target.closest('dialog[open]') : null
	return !!dialog && !(trigger && dialog.contains(trigger))
}

type TriggerHandler = (evt: React.SyntheticEvent<HTMLElement>) => void

export interface ProfilePopoverProps {
	idTag: string
	/** Context lines on the card, e.g. a community role or a file permission. */
	extra?: React.ReactNode
	disabled?: boolean
	/** One element that accepts a ref and click/key handlers. */
	children: React.ReactElement
}

/**
 * A profile card on an avatar or name. A plain click, tap or Enter/Space opens it (never
 * navigates); modifier and middle clicks pass through to the child. Hover-capable devices
 * get an anchored card, touch devices a sheet. Actions and the profile node come from
 * `PersonActionsContext`.
 */
export function ProfilePopover({ idTag, extra, disabled, children }: ProfilePopoverProps) {
	const { t } = useLibTranslation()
	// Destructured once: the app default's handlers are getters
	const { node, openProfile, message, more, isSelf, primaryAction } =
		React.useContext(PersonActionsContext)
	const canHover = useCanHover()
	const [trigger, setTrigger] = React.useState<HTMLElement | null>(null)
	const [surface, setSurface] = React.useState<HTMLElement | null>(null)
	const [mode, setMode] = React.useState<'closed' | 'card' | 'sheet'>('closed')
	// Fetch on first interest, not for every avatar on the page
	const [wanted, setWanted] = React.useState(false)
	const profile = useProfile(wanted ? idTag : undefined, node)
	const full = useFullProfile(wanted ? idTag : undefined)
	const { style, attributes, update } = useAnchoredPosition(
		mode === 'card' ? trigger : null,
		surface,
		{ placement: 'bottom-start', offset: 6 }
	)

	/** Focus goes back to the trigger only on Escape or a non-navigating in-card action. */
	const close = React.useCallback(
		(returnFocus = false) => {
			setMode('closed')
			if (returnFocus) trigger?.focus()
		},
		[trigger]
	)

	// The About/partner rows change the card's height
	React.useEffect(() => {
		update?.()
	}, [full, update])

	// Non-modal: focus the card itself, no trap
	React.useEffect(() => {
		surface?.focus({ preventScroll: true })
	}, [surface])

	// The sheet handles its own Escape and outside taps
	React.useEffect(() => {
		if (mode !== 'card') return
		function onKeyDown(evt: KeyboardEvent) {
			if (evt.key !== 'Escape' || inForeignDialog(evt.target, trigger)) return
			// Claimed before an enclosing dialog (or an embedded app) sees it
			evt.preventDefault()
			evt.stopPropagation()
			close(true)
		}
		function onPointerDown(evt: PointerEvent) {
			const target = evt.target as Node | null
			if (target && (trigger?.contains(target) || surface?.contains(target))) return
			if (inForeignDialog(evt.target, trigger)) return
			close()
		}
		function onRoute() {
			close()
		}
		document.addEventListener('keydown', onKeyDown, true)
		document.addEventListener('pointerdown', onPointerDown, true)
		window.addEventListener('popstate', onRoute)
		return () => {
			document.removeEventListener('keydown', onKeyDown, true)
			document.removeEventListener('pointerdown', onPointerDown, true)
			window.removeEventListener('popstate', onRoute)
		}
	}, [mode, trigger, surface, close])

	if (disabled) return children

	function blurOut(evt: React.FocusEvent<HTMLElement>) {
		const to = evt.relatedTarget as Node | null
		if (to && (trigger?.contains(to) || surface?.contains(to))) return
		// A modal opened from the card takes focus; the card stays under it
		if (inForeignDialog(to, trigger)) return
		close()
	}

	// Tab past either end of the card goes back to the trigger, not on into the portal's
	// neighbours (blurOut would close the card with focus lost somewhere at the page end)
	function tabOut(evt: React.KeyboardEvent<HTMLElement>) {
		if (evt.key !== 'Tab' || !surface) return
		const tabbables = surface.querySelectorAll<HTMLElement>(
			'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
		)
		const active = document.activeElement
		const leaving = evt.shiftKey
			? active === surface || active === tabbables[0]
			: active === surface
				? !tabbables.length
				: active === tabbables[tabbables.length - 1]
		if (!leaving) return
		evt.preventDefault()
		close(true)
	}

	function toggle() {
		if (mode !== 'closed') return close()
		setWanted(true)
		setMode(canHover ? 'card' : 'sheet')
	}

	const child = children as React.ReactElement<Record<string, unknown>>
	const childRef = child.props.ref as React.Ref<HTMLElement> | undefined
	const person = profile ?? { idTag }
	const srcTag = (node ?? profileNode(getAppBus())).tag
	const own = isSelf
		? isSelf(idTag)
		: idTag.toLowerCase() === (node ? node.tag : getAppBus().idTag)?.toLowerCase()

	// Read off the mounted element (the first render has none yet)
	const button = !!trigger?.matches('button')
	const link = !!trigger?.matches('a[href]')
	const native = button || link
	const needsRole = !!trigger && !native && child.props.role == null
	const needsTabIndex = !!trigger && !native && child.props.tabIndex == null
	// Text triggers (`@alice`) keep their visible text as the name (WCAG 2.5.3)
	const needsLabel =
		!!trigger && !trigger.textContent?.trim() && child.props['aria-label'] == null

	const triggerProps: TooltipTriggerProps & {
		onClickCapture: TriggerHandler
		onKeyDown?: TriggerHandler
	} = {
		onClickCapture: (evt) => {
			const e = evt as React.MouseEvent<HTMLElement>
			// New-tab and other modified clicks stay the child's
			if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return
			// Before the child's own click (a Link would navigate)
			e.preventDefault()
			e.stopPropagation()
			toggle()
		},
		// Buttons turn Enter/Space into a click, links only Enter: a link's Space would scroll
		...(!button && {
			onKeyDown: (evt: React.SyntheticEvent<HTMLElement>) => {
				const e = evt as React.KeyboardEvent<HTMLElement>
				if (e.key !== ' ' && (link || e.key !== 'Enter')) return
				e.preventDefault()
				toggle()
			}
		})
	}

	const primary =
		mode === 'closed'
			? undefined
			: primaryAction?.(idTag, full === undefined ? undefined : (full ?? person), () =>
					close()
				)
	// The shell's primary slot covers messaging; apps (no slot) keep the footer button
	const showMessage = primaryAction ? undefined : message
	// Nothing to block or report on your own card
	const showMore = own ? undefined : more
	const onPartnerClick = openProfile
		? (partner: string) => {
				close()
				openProfile(partner)
			}
		: undefined
	const run = (fn: (idTag: string) => void) => () => {
		close()
		fn(idTag)
	}
	// The trigger stays in the DOM after the card closes, so `more` anchors to it
	const runMore = (evt: React.MouseEvent<HTMLElement>) => {
		const anchor = trigger ?? evt.currentTarget
		close()
		showMore?.(idTag, anchor)
	}

	return (
		<>
			{React.cloneElement(child, {
				...composeTriggerProps(child.props, triggerProps),
				...(needsRole && { role: 'button' }),
				...(needsTabIndex && { tabIndex: 0 }),
				...(needsLabel && { 'aria-label': person.name ?? idTag }),
				'aria-haspopup': 'dialog',
				'aria-expanded': mode !== 'closed',
				ref: mergeRefs(childRef, setTrigger)
			})}
			{mode === 'card' &&
				createPortal(
					<div
						ref={setSurface}
						className="c-popper"
						role="dialog"
						tabIndex={-1}
						aria-label={person.name ?? idTag}
						style={style}
						{...attributes}
						onBlur={blurOut}
						onKeyDown={tabOut}
						// Portaled, but React still bubbles to our ancestors (a roster row, say)
						onClick={stopPropagation}
					>
						<PersonCard
							profile={person}
							full={full}
							primary={primary}
							onPartnerClick={onPartnerClick}
							extra={extra}
							srcTag={srcTag}
							actions={
								(openProfile || showMessage || showMore) && (
									<>
										{openProfile && (
											<Button size="sm" immediate onClick={run(openProfile)}>
												{t('Open profile')}
											</Button>
										)}
										{showMessage && (
											<Button size="sm" immediate onClick={run(showMessage)}>
												{t('Message')}
											</Button>
										)}
										{showMore && (
											<Button
												size="sm"
												variant="ghost"
												immediate
												aria-label={t('More')}
												onClick={runMore}
											>
												⋯
											</Button>
										)}
									</>
								)
							}
						/>
					</div>,
					overlayContainer(trigger)
				)}
			{!canHover && (
				<ActionSheet
					isOpen={mode === 'sheet'}
					onClose={() => close()}
					aria-label={person.name ?? idTag}
					onClick={stopPropagation}
				>
					<PersonCard
						profile={person}
						full={full}
						primary={primary}
						onPartnerClick={onPartnerClick}
						extra={extra}
						srcTag={srcTag}
					/>
					{openProfile && (
						<ActionSheetItem label={t('Open profile')} onClick={run(openProfile)} />
					)}
					{showMessage && (
						<ActionSheetItem label={t('Message')} onClick={run(showMessage)} />
					)}
					{showMore && <ActionSheetItem label={t('More')} onClick={runMore} />}
				</ActionSheet>
			)}
		</>
	)
}

// vim: ts=4
