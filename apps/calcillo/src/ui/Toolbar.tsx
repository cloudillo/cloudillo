// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Formatting toolbar. Reflects the active cell's resolved style; every action applies
// to all ranges of the selection. Extension point: `extra` renders after the built-in groups.

import {
	Button,
	ColorInput,
	FontPicker,
	IcAlignBottom,
	IcAlignCenter,
	IcAlignLeft,
	IcAlignMiddle,
	IcAlignRight,
	IcAlignTop,
	IcBold,
	IcClose,
	IcEraser,
	IcItalic,
	IcRedo,
	IcStrikethrough,
	IcText,
	IcUnderline,
	IcUndo,
	Menu,
	MenuDivider,
	MenuItem,
	N_,
	NumberInput,
	useDialog
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { applyStyle, clearStyle, unmerge } from '../crdt/mutations'
import { editRanges, mergeSelection, patchSelection } from '../grid/edit-ranges'
import { IS_MAC } from '../grid/keyboard'
import type { Selection } from '../grid/selection'
import { IcFillColor, IcMerge, IcUnmerge, IcWrapText } from '../icons'
import { DEFAULT_FONT_SIZE } from '../layout/cells'
import type { SheetId } from '../model/ids'
import { MAX_FONT_SIZE, MIN_FONT_SIZE, type Style, type StylePatch } from '../model/style'
import type { SheetSession } from '../session/session'
import { BorderMenu, borderPatches } from './BorderMenu'
import {
	FORMAT_PRESETS,
	type FormatPreset,
	isValidPattern,
	presetOf,
	presetPattern
} from './formats'
import { OverflowToolbar } from './OverflowToolbar'

/** The active cell's resolved style ({} on a virtual-tail cell) */
export function activeStyle(session: SheetSession, sheetId: SheetId, sel?: Selection): Style {
	const axis = session.axis(sheetId)
	const row = sel && axis?.rows.idAt(sel.active.r)
	const col = sel && axis?.cols.idAt(sel.active.c)
	return row && col ? session.display(sheetId, row, col).style : {}
}

/** Bold/italic/underline/strike: off if the active cell has it, else on */
export function toggleFormat(
	session: SheetSession,
	sheetId: SheetId,
	sel: Selection,
	key: 'bold' | 'italic' | 'underline' | 'strike'
) {
	const on = activeStyle(session, sheetId, sel)[key]
	patchSelection(session, sheetId, sel, { [key]: on ? null : true })
}

const PRESET_LABELS: Record<FormatPreset, string> = {
	general: N_('General'),
	number: N_('Number'),
	currency: N_('Currency'),
	percent: N_('Percent'),
	date: N_('Date'),
	time: N_('Time'),
	text: N_('Text')
}

const H_ALIGNS = [
	['left', IcAlignLeft, N_('Align left')],
	['center', IcAlignCenter, N_('Align center')],
	['right', IcAlignRight, N_('Align right')]
] as const

const V_ALIGNS = [
	['top', IcAlignTop, N_('Align top')],
	['middle', IcAlignMiddle, N_('Align middle')],
	['bottom', IcAlignBottom, N_('Align bottom')]
] as const

/** Platform shortcut label: ⌘⇧X on Apple, Ctrl+Shift+X elsewhere */
const shortcut = (key: string, shift = false) =>
	IS_MAC ? `⌘${shift ? '⇧' : ''}${key}` : `Ctrl+${shift ? 'Shift+' : ''}${key}`

const TOGGLES = [
	['bold', IcBold, N_('Bold'), shortcut('B')],
	['italic', IcItalic, N_('Italic'), shortcut('I')],
	['underline', IcUnderline, N_('Underline'), shortcut('U')],
	['strike', IcStrikethrough, N_('Strikethrough'), shortcut('X', true)]
] as const

/** Colour swatch with an automatic state: unset shows a slashed swatch (the cell follows the
 * theme), set shows a reset button. The reset slot keeps its space so the toolbar never shifts */
function StyleColor({
	label,
	resetLabel,
	value,
	fallback,
	disabled,
	onChange
}: {
	label: string
	resetLabel: string
	value?: string
	/** What the native picker opens on while unset */
	fallback: string
	disabled: boolean
	onChange(color: string | null): void
}) {
	const auto = value === undefined
	return (
		<>
			<ColorInput
				size="sm"
				showHex={false}
				className={auto ? 'calcillo-color-auto' : undefined}
				aria-label={auto ? `${label}: ${resetLabel}` : label}
				value={value ?? fallback}
				disabled={disabled}
				onChange={onChange}
			/>
			<Button
				variant="ghost"
				size="sm"
				className="calcillo-color-reset"
				icon={<IcClose />}
				aria-label={resetLabel}
				disabled={disabled}
				style={auto ? { visibility: 'hidden' } : undefined}
				onClick={() => onChange(null)}
			/>
		</>
	)
}

function useUndoState(session: SheetSession) {
	const [, bump] = React.useReducer((n: number) => n + 1, 0)
	React.useEffect(() => session.undo.onStackChange(bump), [session])
	return { canUndo: session.undo.canUndo(), canRedo: session.undo.canRedo() }
}

export interface ToolbarProps {
	session: SheetSession
	sheetId: SheetId
	/** The selection on this sheet (undefined disables the formatting controls) */
	sel?: Selection
	readOnly?: boolean
	/** Undo/redo handlers (the grid's, which restore the selection); default: bare session undo */
	onUndo?(): void
	onRedo?(): void
	/** Extra controls appended at the end */
	extra?: React.ReactNode
}

export function Toolbar({ session, sheetId, sel, readOnly, onUndo, onRedo, extra }: ToolbarProps) {
	const { t } = useTranslation()
	const dialog = useDialog()
	const { canUndo, canRedo } = useUndoState(session)
	const style = activeStyle(session, sheetId, sel)
	const locale = session.locale()
	const off = !sel
	const patch = (p: StylePatch) => sel && patchSelection(session, sheetId, sel, p)
	const preset = presetOf(style.numFmt, locale)
	const formatName = preset ? t(PRESET_LABELS[preset]) : t('Custom')

	const undo = onUndo ?? (() => session.undo.undo())
	const redo = onRedo ?? (() => session.undo.redo())

	// a peer may insert lines, or the access or sheet change, while the prompt is open
	const latest = React.useRef({ sel, sheetId, readOnly })
	latest.current = { sel, sheetId, readOnly }
	const customFormat = async () => {
		const text = await dialog.askText(t('Custom number format'), t('Format code'), {
			defaultValue: style.numFmt ?? 'General'
		})
		if (text === undefined) return
		if (!isValidPattern(text)) {
			await dialog.tell(t('Invalid number format'), text)
			return
		}
		const now = latest.current
		if (now.readOnly || !now.sel || now.sheetId !== sheetId) return
		patchSelection(session, sheetId, now.sel, { numFmt: text === 'General' ? null : text })
	}

	// Viewers get the extras only: a row of greyed-out format controls says nothing useful
	const extras = extra === undefined ? [] : [extra]
	if (readOnly) return <OverflowToolbar groups={extras} />

	return (
		<OverflowToolbar
			groups={[
				<React.Fragment key="history">
					<Button
						variant="ghost"
						size="sm"
						icon={<IcUndo />}
						aria-label={t('Undo')}
						disabled={!canUndo}
						onClick={undo}
					/>
					<Button
						variant="ghost"
						size="sm"
						icon={<IcRedo />}
						aria-label={t('Redo')}
						disabled={!canRedo}
						onClick={redo}
					/>
				</React.Fragment>,
				<React.Fragment key="font">
					<FontPicker
						size="sm"
						aria-label={t('Font')}
						value={style.fontFamily ?? ''}
						disabled={off}
						onChange={(fontFamily) => patch({ fontFamily })}
					/>
					<NumberInput
						size="sm"
						className="calcillo-font-size"
						aria-label={t('Font size')}
						min={MIN_FONT_SIZE}
						max={MAX_FONT_SIZE}
						value={style.fontSize ?? DEFAULT_FONT_SIZE}
						disabled={off}
						onChange={(fontSize) =>
							patch({ fontSize: fontSize === DEFAULT_FONT_SIZE ? null : fontSize })
						}
					/>
				</React.Fragment>,
				<React.Fragment key="format">
					{TOGGLES.map(([key, Icon, label, kbd]) => (
						<Button
							key={key}
							variant="ghost"
							size="sm"
							icon={<Icon />}
							aria-label={`${t(label)} (${kbd})`}
							pressed={!!style[key]}
							disabled={off}
							onClick={() => sel && toggleFormat(session, sheetId, sel, key)}
						/>
					))}
				</React.Fragment>,
				<React.Fragment key="colour">
					<IcText aria-hidden="true" />
					<StyleColor
						label={t('Text colour')}
						resetLabel={t('Automatic text colour')}
						value={style.color}
						fallback="#000000"
						disabled={off}
						onChange={(color) => patch({ color })}
					/>
					<IcFillColor aria-hidden="true" />
					<StyleColor
						label={t('Fill colour')}
						resetLabel={t('No fill')}
						value={style.fill}
						fallback="#ffffff"
						disabled={off}
						onChange={(fill) => patch({ fill })}
					/>
					<BorderMenu
						disabled={off}
						onApply={(mode, border) =>
							sel &&
							editRanges(
								session,
								sheetId,
								sel,
								(g) => {
									for (const [r, p] of borderPatches(g, mode, border)) {
										applyStyle(session.yDoc, sheetId, r, p)
									}
								},
								true
							)
						}
					/>
				</React.Fragment>,
				<React.Fragment key="align">
					{H_ALIGNS.map(([a, Icon, label]) => (
						<Button
							key={a}
							variant="ghost"
							size="sm"
							icon={<Icon />}
							aria-label={t(label)}
							pressed={style.hAlign === a}
							disabled={off}
							onClick={() => patch({ hAlign: style.hAlign === a ? null : a })}
						/>
					))}
					{V_ALIGNS.map(([a, Icon, label]) => (
						<Button
							key={a}
							variant="ghost"
							size="sm"
							icon={<Icon />}
							aria-label={t(label)}
							pressed={style.vAlign === a}
							disabled={off}
							onClick={() => patch({ vAlign: style.vAlign === a ? null : a })}
						/>
					))}
					<Button
						variant="ghost"
						size="sm"
						icon={<IcWrapText />}
						aria-label={t('Wrap text')}
						pressed={!!style.wrap}
						disabled={off}
						onClick={() => patch({ wrap: style.wrap ? null : true })}
					/>
				</React.Fragment>,
				<React.Fragment key="number">
					<Menu
						trigger={
							<Button
								variant="ghost"
								size="sm"
								aria-label={`${t('Number format')}: ${formatName}`}
								disabled={off}
							>
								{formatName}
							</Button>
						}
					>
						{FORMAT_PRESETS.map((p) => (
							<MenuItem
								key={p}
								label={t(PRESET_LABELS[p])}
								selected={p === preset}
								onClick={() =>
									patch({
										numFmt: p === 'general' ? null : presetPattern(p, locale)
									})
								}
							/>
						))}
						<MenuDivider />
						<MenuItem label={t('Custom format…')} onClick={customFormat} />
					</Menu>
				</React.Fragment>,
				<React.Fragment key="merge">
					<Button
						variant="ghost"
						size="sm"
						icon={<IcMerge />}
						aria-label={t('Merge cells')}
						disabled={off}
						onClick={() => sel && mergeSelection(session, sheetId, sel)}
					/>
					<Button
						variant="ghost"
						size="sm"
						icon={<IcUnmerge />}
						aria-label={t('Unmerge cells')}
						disabled={off}
						onClick={() =>
							sel &&
							editRanges(session, sheetId, sel, (g) =>
								unmerge(session.yDoc, sheetId, g)
							)
						}
					/>
					<Button
						variant="ghost"
						size="sm"
						icon={<IcEraser />}
						aria-label={t('Clear formatting')}
						disabled={off}
						onClick={() =>
							sel &&
							editRanges(session, sheetId, sel, (g) =>
								clearStyle(session.yDoc, sheetId, g)
							)
						}
					/>
				</React.Fragment>,
				...extras
			]}
		/>
	)
}

// vim: ts=4
