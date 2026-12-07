// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { IcCancel, IcCheck, IcShare, MenuDivider, MenuItem, SplitButton } from '@cloudillo/react'
import * as React from 'react'

import { Story, Variant } from './storybook.js'

function Items() {
	return (
		<>
			<MenuItem icon={<IcShare />} label="Request connection" onClick={() => {}} />
			<MenuDivider />
			<MenuItem icon={<IcCancel />} label="Decline" onClick={() => {}} />
		</>
	)
}

export function SplitButtonStory() {
	return (
		<Story
			name="SplitButton"
			description="A primary action joined with a caret that opens a menu of alternatives. Each half is its own focus target; on touch the menu opens as an action sheet."
			props={[
				{ name: 'label', type: 'string', descr: 'Primary label (omit for icon-only)' },
				{ name: 'aria-label', type: 'string', descr: 'Required when icon-only' },
				{ name: 'icon', type: 'React.ReactNode', descr: 'Primary icon' },
				{ name: 'onClick', type: '(evt) => void', descr: 'Primary action' },
				{
					name: 'color / variant / size',
					type: 'as Button',
					descr: 'Shared by both halves'
				},
				{ name: 'loading', type: 'boolean', descr: 'Spinner on primary, caret disabled' },
				{ name: 'disabled', type: 'boolean', descr: 'Disables both halves' },
				{ name: 'disabledReason', type: 'string', descr: 'Tooltip on both halves' },
				{ name: 'immediate', type: 'boolean', descr: 'Synchronous primary onClick' },
				{ name: 'menuLabel', type: 'string', descr: 'Caret accessible name (required)' },
				{ name: 'menuPlacement', type: 'AnchorPlacement', descr: 'Default bottom-end' },
				{ name: 'onMenuOpenChange', type: '(open) => void', descr: 'Menu open state' },
				{
					name: 'children',
					type: 'React.ReactNode',
					descr: 'MenuItem / MenuDivider / MenuHeader'
				}
			]}
		>
			<Variant name="Neutral">
				<SplitButton label="Follow" menuLabel="More options">
					<Items />
				</SplitButton>
			</Variant>
			<Variant name="Primary">
				<SplitButton
					color="primary"
					icon={<IcCheck />}
					label="Accept"
					menuLabel="More options"
				>
					<Items />
				</SplitButton>
			</Variant>
			<Variant name="Ghost">
				<SplitButton variant="ghost" label="Follow" menuLabel="More options">
					<Items />
				</SplitButton>
			</Variant>
			<Variant name="Icon-only">
				<SplitButton icon={<IcShare />} aria-label="Share" menuLabel="Share options">
					<Items />
				</SplitButton>
			</Variant>
			<Variant name="Loading">
				<SplitButton color="primary" label="Accept" loading menuLabel="More options">
					<Items />
				</SplitButton>
			</Variant>
			<Variant name="Disabled">
				<SplitButton label="Follow" disabled menuLabel="More options">
					<Items />
				</SplitButton>
			</Variant>
			<Variant name="Long label">
				<SplitButton label="Kapcsolódás kérése" menuLabel="További lehetőségek">
					<Items />
				</SplitButton>
			</Variant>
			<Variant name="Small">
				<SplitButton size="sm" label="Follow" menuLabel="More options">
					<Items />
				</SplitButton>
			</Variant>
		</Story>
	)
}

// vim: ts=4
