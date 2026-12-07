// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

import { IcDropdown } from '../../icons.js'
import { Button, type ButtonVariant } from '../Button/index.js'
import { Menu } from '../Menu/index.js'
import type { AnchorPlacement } from '../Popover/index.js'
import type { ColorVariant, Size } from '../types.js'
import { createComponent, mergeClasses } from '../utils.js'

interface SplitButtonBaseProps {
	icon?: React.ReactNode
	onClick?: (evt: React.MouseEvent<HTMLButtonElement>) => void
	color?: ColorVariant
	variant?: ButtonVariant
	size?: Size
	/** Spinner on the primary half; the caret is disabled meanwhile */
	loading?: boolean
	/** Disables both halves */
	disabled?: boolean
	/** Disables only the primary half; the menu stays reachable */
	primaryDisabled?: boolean
	disabledReason?: string
	/** Fire the primary `onClick` synchronously (user-activation window) */
	immediate?: boolean
	/** Accessible name of the caret, also its tooltip */
	menuLabel: string
	/** Defaults to `bottom-end` */
	menuPlacement?: AnchorPlacement
	onMenuOpenChange?: (open: boolean) => void
	className?: string
	/** `MenuItem` / `MenuDivider` / `MenuHeader` */
	children: React.ReactNode
}

/** Primary label; omit for an icon-only primary, then `aria-label` is required (it also names
 * the group) */
export type SplitButtonProps = SplitButtonBaseProps &
	({ label: string; 'aria-label'?: string } | { label?: undefined; 'aria-label': string })

/** A primary action joined with a caret that opens a menu of alternatives. */
export const SplitButton = createComponent<HTMLDivElement, SplitButtonProps>(
	'SplitButton',
	(
		{
			label,
			'aria-label': ariaLabel,
			icon,
			onClick,
			color,
			variant,
			size,
			loading,
			disabled,
			primaryDisabled,
			disabledReason,
			immediate,
			menuLabel,
			menuPlacement = 'bottom-end',
			onMenuOpenChange,
			className,
			children
		},
		ref
	) => {
		const shared = { color, variant, size, disabled }
		return (
			<div
				ref={ref}
				role="group"
				aria-label={label ?? ariaLabel}
				className={mergeClasses('c-split-button', className)}
			>
				<Button
					{...shared}
					disabled={disabled || primaryDisabled}
					disabledReason={disabled || primaryDisabled ? disabledReason : undefined}
					icon={icon}
					loading={loading}
					immediate={immediate}
					onClick={onClick}
					aria-label={label ? undefined : ariaLabel}
				>
					{label}
				</Button>
				<Menu
					placement={menuPlacement}
					onOpenChange={onMenuOpenChange}
					trigger={
						<Button
							{...shared}
							icon={<IcDropdown />}
							aria-label={menuLabel}
							disabled={disabled || loading}
							disabledReason={disabled ? disabledReason : undefined}
						/>
					}
				>
					{children}
				</Menu>
			</div>
		)
	}
)

// vim: ts=4
