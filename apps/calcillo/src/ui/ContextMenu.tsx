// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Renders `menus.ts` definitions as the items of any menu (Items) or as a positioned
// @cloudillo/react Menu (ContextMenu).

import { ColorDot, Menu, MenuDivider, MenuItem, SubMenuItem } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { type MenuItemDef, visibleItems } from './menus'

export interface ContextMenuProps<C> {
	items: readonly MenuItemDef<C>[]
	ctx: C
	readOnly?: boolean
	/** Viewport px */
	position: { x: number; y: number }
	onClose(): void
}

export function Items<C>({ items, ctx }: { items: readonly MenuItemDef<C>[]; ctx: C }) {
	const { t } = useTranslation()
	return items.map((d, i) => {
		const disabled = d.disabled?.(ctx)
		const reason =
			typeof d.disabledReason === 'function' ? d.disabledReason(ctx) : d.disabledReason
		return (
			<React.Fragment key={d.id}>
				{d.divider && i > 0 && <MenuDivider />}
				{d.children ? (
					<SubMenuItem label={t(d.label)} disabled={disabled}>
						<Items items={d.children} ctx={ctx} />
					</SubMenuItem>
				) : (
					<MenuItem
						label={t(d.label)}
						icon={d.color ? <ColorDot color={d.color} /> : undefined}
						color={d.danger ? 'error' : undefined}
						description={disabled && reason ? t(reason) : undefined}
						disabled={disabled}
						onClick={() => void d.run(ctx)}
					/>
				)}
			</React.Fragment>
		)
	})
}

export function ContextMenu<C>({ items, ctx, readOnly, position, onClose }: ContextMenuProps<C>) {
	const shown = visibleItems(items, !!readOnly)
	if (!shown.length) return null
	return (
		<Menu position={position} onClose={onClose}>
			<Items items={shown} ctx={ctx} />
		</Menu>
	)
}

// vim: ts=4
