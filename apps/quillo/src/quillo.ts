// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

const _APP_NAME = 'quillo'

// Only call after `bus.init` has applied the shell's language — never at module top level.
const t = (key: string, o?: Record<string, string>): string => (o ? i18n.t(key, o) : i18n.t(key))

import * as Y from 'yjs'

//import { IndexeddbPersistence } from 'y-indexeddb'

import BlotFormatter from '@enzedonline/quill-blot-formatter2'
import Quill from 'quill'
//import QuillCursors from 'quill-cursors'
import QuillCursors from 'quill-cursors'
import Delta from 'quill-delta'
import { QuillBinding } from 'y-quill'
import '@enzedonline/quill-blot-formatter2/dist/css/quill-blot-formatter2.css'

import QuillTableBetter from 'quill-table-better'
import 'quill-table-better/dist/quill-table-better.css'

import { ClDocumentBlot, refreshDocumentEmbeds } from './blots/ClDocumentBlot.js'
import { ClImageBlot, type ClImageValue } from './blots/ClImageBlot.js'
import { ClImageSpec } from './blots/ClImageSpec.js'
import { registerSafeTableBlots } from './blots/SafeTableBlots.js'

import './quillo.css'

import '@symbion/opalui'
//import '@symbion/opalui/themes/opaque.css'
import '@symbion/opalui/themes/glass.css'
// The DocBar's stylesheet — after the theme, before Quill's, so Quill keeps
// winning on the editor chrome it owns.
import '@cloudillo/react/components.css'

import 'quill/dist/quill.core.css'
import 'quill/dist/quill.snow.css'

//import 'quill/dist/quill.bubble.css'

import {
	decodeImportText,
	readImportFile,
	docBaseName,
	docRef,
	downloadBlob,
	type EmbedViewReportPayload,
	getAppBus,
	getFileUrl,
	idAccent,
	parseNav,
	refuseImport,
	sanitizeFilename
} from '@cloudillo/core'
import { finishMigrate, initPresence, openYDoc } from '@cloudillo/crdt'
import {
	FONTS,
	type FontCategory,
	getFontsByCategory,
	getSuggestedBodyFonts,
	getSuggestedHeadingFonts
} from '@cloudillo/fonts'
import type { Awareness } from 'y-protocols/awareness'

import {
	BID_ATTRIBUTE,
	BID_FORMAT,
	registerBlockIdNormalizer,
	registerBlockIdPasteMatcher
} from './block-ids.js'
import { mountDocBar } from './docbar.js'
import type { DocxImage } from './export/docx.js'
import { exportHtml } from './export/html.js'
import i18n from './i18n.js'
import { importMarkdown } from './import-markdown.js'
import { registerTablePasteNormalizer } from './normalize-table-paste.js'
import { connectSchemaGate, mayEdit, type SchemaGate } from './schema-gate.js'
import {
	applySectionVisibility,
	currentSectionBid,
	findSection,
	type Section
} from './section-view.js'
import '@cloudillo/fonts/fonts.css'

// ============================================
// Color Palette System
// ============================================

const PALETTE = {
	neutrals: ['n0', 'n1', 'n2', 'n3', 'n4', 'n5'],
	normal: ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'pink'],
	pastel: ['red-p', 'orange-p', 'yellow-p', 'green-p', 'cyan-p', 'blue-p', 'purple-p', 'pink-p']
}

function paletteKeyToCss(key: string): string {
	if (key === 'clear' || key === 'none') return ''
	return `var(--palette-${key})`
}

// Swatch tooltip for a palette key (`n0`, `red`, `red-p`); the key stays the stored value.
// Keys built here are not scanner-visible: they are hand-added to the hu JSON.
function swatchName(key: string): string {
	const n = /^n(\d)$/.exec(key)
	if (n) return t('Neutral {{n}}', { n: String(Number(n[1]) + 1) })
	const base = key.replace(/-p$/, '')
	return t(base === key ? base[0].toUpperCase() + base.slice(1) : `Pastel ${base}`)
}

function createColorPicker(
	type: 'color' | 'background',
	onSelect: (color: string) => void
): HTMLElement {
	const picker = document.createElement('div')
	picker.className = 'quillo-color-picker hidden'
	// Cancel mousedown so picking a color keeps editor focus; swatches act on click.
	picker.addEventListener('mousedown', (e) => {
		e.preventDefault()
	})
	picker.id = `${type}-picker`

	// Clear option row
	const clearRow = document.createElement('div')
	clearRow.className = 'quillo-color-row'
	const clearBtn = document.createElement('button')
	clearBtn.className = 'quillo-color-swatch clear'
	clearBtn.title = t('Clear')
	clearBtn.dataset.color = 'clear'
	clearBtn.addEventListener('click', () => {
		onSelect('')
		picker.classList.add('hidden')
	})
	clearRow.appendChild(clearBtn)
	picker.appendChild(clearRow)

	// Neutrals row
	const neutralRow = document.createElement('div')
	neutralRow.className = 'quillo-color-row'
	for (const key of PALETTE.neutrals) {
		const swatch = document.createElement('button')
		swatch.className = 'quillo-color-swatch'
		swatch.style.backgroundColor = paletteKeyToCss(key)
		swatch.title = swatchName(key)
		swatch.dataset.color = key
		swatch.addEventListener('click', () => {
			onSelect(paletteKeyToCss(key))
			picker.classList.add('hidden')
		})
		neutralRow.appendChild(swatch)
	}
	picker.appendChild(neutralRow)

	// Normal colors row
	const normalRow = document.createElement('div')
	normalRow.className = 'quillo-color-row'
	for (const key of PALETTE.normal) {
		const swatch = document.createElement('button')
		swatch.className = 'quillo-color-swatch'
		swatch.style.backgroundColor = paletteKeyToCss(key)
		swatch.title = swatchName(key)
		swatch.dataset.color = key
		swatch.addEventListener('click', () => {
			onSelect(paletteKeyToCss(key))
			picker.classList.add('hidden')
		})
		normalRow.appendChild(swatch)
	}
	picker.appendChild(normalRow)

	// Pastel colors row
	const pastelRow = document.createElement('div')
	pastelRow.className = 'quillo-color-row'
	for (const key of PALETTE.pastel) {
		const swatch = document.createElement('button')
		swatch.className = 'quillo-color-swatch'
		swatch.style.backgroundColor = paletteKeyToCss(key)
		swatch.title = swatchName(key)
		swatch.dataset.color = key
		swatch.addEventListener('click', () => {
			onSelect(paletteKeyToCss(key))
			picker.classList.add('hidden')
		})
		pastelRow.appendChild(swatch)
	}
	picker.appendChild(pastelRow)

	return picker
}

// ============================================
// Font Utilities
// ============================================

const CATEGORY_LABELS: Record<FontCategory, string> = {
	'sans-serif': 'Sans Serif',
	serif: 'Serif',
	display: 'Display',
	monospace: 'Monospace'
}

function sanitizeFontName(family: string): string {
	return family.toLowerCase().replace(/\s+/g, '-')
}

// ============================================
// Settings Dialog System
// ============================================

function createSettingsDialog(
	settingsMap: Y.Map<string>,
	applyDocumentFonts: () => void
): HTMLDialogElement {
	const dialog = document.createElement('dialog')
	dialog.className = 'quillo-settings-dialog'
	dialog.id = 'settings-dialog'

	// Dialog container with OpalUI styling
	const container = document.createElement('div')
	container.className = 'c-dialog c-panel emph p-0'

	// Header
	const header = document.createElement('div')
	header.className = 'c-hbox g-2 p-3 border-bottom'
	const title = document.createElement('h3')
	title.className = 'm-0'
	title.textContent = t('Document Settings')
	header.appendChild(title)
	container.appendChild(header)

	// Content
	const content = document.createElement('div')
	content.className = 'c-vbox g-3 p-3'

	// Section title
	const sectionTitle = document.createElement('div')
	sectionTitle.className = 'text-secondary text-uppercase small'
	sectionTitle.style.letterSpacing = '0.05em'
	sectionTitle.textContent = t('Typography')
	content.appendChild(sectionTitle)

	// Heading font picker
	const headingField = document.createElement('div')
	headingField.className = 'c-vbox g-1'
	const headingLabel = document.createElement('label')
	headingLabel.className = 'small'
	headingLabel.textContent = t('Heading Font')
	headingField.appendChild(headingLabel)

	const headingSelect = createDocFontSelect('heading', () => bodySelect.value)
	headingSelect.value = settingsMap.get('headingFont') || ''
	headingField.appendChild(headingSelect)
	content.appendChild(headingField)

	// Body font picker
	const bodyField = document.createElement('div')
	bodyField.className = 'c-vbox g-1'
	const bodyLabel = document.createElement('label')
	bodyLabel.className = 'small'
	bodyLabel.textContent = t('Body Font')
	bodyField.appendChild(bodyLabel)

	const bodySelect = createDocFontSelect('body', () => headingSelect.value)
	bodySelect.value = settingsMap.get('bodyFont') || ''
	bodyField.appendChild(bodySelect)
	content.appendChild(bodyField)

	// Update pairing suggestions when either changes
	headingSelect.addEventListener('change', () => {
		updatePairingBadges(bodySelect, 'body', headingSelect.value)
	})
	bodySelect.addEventListener('change', () => {
		updatePairingBadges(headingSelect, 'heading', bodySelect.value)
	})

	// Initial pairing badge update
	setTimeout(() => {
		updatePairingBadges(bodySelect, 'body', headingSelect.value)
		updatePairingBadges(headingSelect, 'heading', bodySelect.value)
	}, 0)

	container.appendChild(content)

	// Footer with actions
	const footer = document.createElement('div')
	footer.className = 'c-hbox g-2 p-3 border-top jc-end'

	const cancelBtn = document.createElement('button')
	cancelBtn.type = 'button'
	cancelBtn.className = 'c-button secondary'
	cancelBtn.textContent = t('Cancel')
	cancelBtn.addEventListener('click', () => {
		// Reset to current values
		headingSelect.value = settingsMap.get('headingFont') || ''
		bodySelect.value = settingsMap.get('bodyFont') || ''
		dialog.close()
	})
	footer.appendChild(cancelBtn)

	const applyBtn = document.createElement('button')
	applyBtn.type = 'button'
	applyBtn.className = 'c-button primary'
	applyBtn.textContent = t('Apply')
	applyBtn.addEventListener('click', () => {
		settingsMap.set('headingFont', headingSelect.value)
		settingsMap.set('bodyFont', bodySelect.value)
		applyDocumentFonts()
		dialog.close()
	})
	footer.appendChild(applyBtn)

	container.appendChild(footer)
	dialog.appendChild(container)
	return dialog
}

// ============================================
// Image Alt Text Dialog
// ============================================

/**
 * Builds the alt-text dialog (appended to `document.body`) and returns its opener.
 * Saving replaces the `cl-image` embed value in one `'user'` delta, so y-quill syncs it,
 * undo covers it, and the DOCX exporter keeps reading `alt` from the insert value.
 */
function createAltTextDialog(editor: Quill): (img: HTMLImageElement) => void {
	const dialog = document.createElement('dialog')
	dialog.className = 'quillo-alt-dialog'

	const form = document.createElement('form')
	form.className = 'c-dialog c-panel emph p-0'

	const header = document.createElement('div')
	header.className = 'c-hbox g-2 p-3 border-bottom'
	const title = document.createElement('h3')
	title.className = 'm-0'
	title.id = 'alt-dialog-title'
	title.textContent = t('Alt text')
	header.appendChild(title)
	form.appendChild(header)
	dialog.setAttribute('aria-labelledby', title.id)

	const content = document.createElement('div')
	content.className = 'c-vbox g-3 p-3'

	const input = document.createElement('input')
	input.type = 'text'
	input.className = 'c-input'
	input.placeholder = t('Describe the image')
	input.setAttribute('aria-labelledby', title.id)
	content.appendChild(input)

	const decoLabel = document.createElement('label')
	decoLabel.className = 'c-choice'
	const decoText = document.createElement('span')
	decoText.className = 'c-choice-text'
	const decoTextLabel = document.createElement('span')
	decoTextLabel.className = 'c-choice-label'
	decoTextLabel.textContent = t('Decorative')
	decoText.appendChild(decoTextLabel)
	const deco = document.createElement('input')
	deco.type = 'checkbox'
	deco.className = 'c-toggle'
	deco.addEventListener('change', () => {
		input.disabled = deco.checked
	})
	decoLabel.append(deco, decoText)
	content.appendChild(decoLabel)
	form.appendChild(content)

	const footer = document.createElement('div')
	footer.className = 'c-hbox g-2 p-3 border-top jc-end'
	const cancelBtn = document.createElement('button')
	cancelBtn.type = 'button'
	cancelBtn.className = 'c-button secondary'
	cancelBtn.textContent = t('Cancel')
	cancelBtn.addEventListener('click', () => dialog.close())
	const saveBtn = document.createElement('button')
	saveBtn.type = 'submit'
	saveBtn.className = 'c-button primary'
	saveBtn.textContent = t('Save')
	footer.append(cancelBtn, saveBtn)
	form.appendChild(footer)
	dialog.appendChild(form)
	document.body.appendChild(dialog)

	let target: HTMLImageElement | null = null

	form.addEventListener('submit', (e) => {
		e.preventDefault()
		dialog.close()
		// The node is gone if a peer deleted or replaced the image meanwhile
		const blot = target && Quill.find(target)
		if (!target || !blot || blot instanceof Quill) return
		const index = editor.getIndex(blot)
		const value: ClImageValue = {
			...ClImageBlot.value(target),
			alt: deco.checked ? '' : input.value.trim(),
			deco: deco.checked || undefined
		}
		editor.updateContents(
			new Delta()
				.retain(index)
				.delete(1)
				.insert({ 'cl-image': value }, ClImageBlot.formats(target)),
			'user'
		)
	})

	dialog.addEventListener('keydown', (e) => {
		if (e.key === 'Escape') {
			// Consumed here, so an embedding host doesn't also leave interact mode
			e.preventDefault()
			dialog.close()
		}
	})
	dialog.addEventListener('close', () => {
		target = null
	})

	return (img) => {
		target = img
		const value = ClImageBlot.value(img)
		deco.checked = !!value.deco
		input.value = value.alt ?? ''
		input.disabled = deco.checked
		dialog.showModal()
		input.focus()
	}
}

function createDocFontSelect(
	type: 'heading' | 'body',
	_getOtherFont: () => string
): HTMLSelectElement {
	const select = document.createElement('select')
	select.className = 'c-select'
	select.id = `settings-${type}-font`

	// Default option (inherit)
	const defaultOpt = document.createElement('option')
	defaultOpt.value = ''
	defaultOpt.textContent = type === 'heading' ? t('Default heading font') : t('Default body font')
	select.appendChild(defaultOpt)

	// Group fonts by category
	for (const category of ['sans-serif', 'serif', 'display', 'monospace'] as FontCategory[]) {
		const fonts = getFontsByCategory(category)
		if (fonts.length === 0) continue

		const optgroup = document.createElement('optgroup')
		optgroup.label = t(CATEGORY_LABELS[category])

		for (const font of fonts) {
			const option = document.createElement('option')
			option.value = font.family
			option.textContent = font.displayName
			option.style.fontFamily = `'${font.family}', sans-serif`
			optgroup.appendChild(option)
		}

		select.appendChild(optgroup)
	}

	return select
}

function updatePairingBadges(
	select: HTMLSelectElement,
	type: 'heading' | 'body',
	otherFontFamily: string
): void {
	// Get suggested fonts based on the other picker's selection
	const suggestedFamilies = otherFontFamily
		? type === 'body'
			? getSuggestedBodyFonts(otherFontFamily)
			: getSuggestedHeadingFonts(otherFontFamily)
		: []

	// Update option labels with "Pair" badge
	for (const option of select.querySelectorAll('option')) {
		const fontFamily = option.value
		if (!fontFamily) continue

		const font = FONTS.find((f) => f.family === fontFamily)
		if (!font) continue

		const isPair = suggestedFamilies.includes(fontFamily)
		option.textContent = isPair ? `${font.displayName} ★` : font.displayName
	}
}

;(async function () {
	// Register modules
	Quill.register('modules/cursors', QuillCursors as unknown as typeof Quill)
	Quill.register('modules/blotFormatter2', BlotFormatter)

	// Register table-better module
	Quill.register({ 'modules/table-better': QuillTableBetter }, true)

	// Register Font format with whitelist (class-based for .ql-font-xxx styles)
	interface ParchmentStatic {
		ClassAttributor: new (
			name: string,
			keyName: string,
			options: { scope: number; whitelist: string[] }
		) => unknown
		Attributor: new (name: string, keyName: string, options: { scope: number }) => unknown
		Scope: { INLINE: number; BLOCK: number }
	}
	const Parchment = Quill.import('parchment') as unknown as ParchmentStatic
	const fontWhitelist = FONTS.map((f) => sanitizeFontName(f.family))
	const FontClass = new Parchment.ClassAttributor('font', 'ql-font', {
		scope: Parchment.Scope.INLINE,
		whitelist: fontWhitelist
	})
	Quill.register('formats/font', FontClass, true)

	// Register Size format with whitelist (class-based for .ql-size-xxx styles)
	const SizeClass = new Parchment.ClassAttributor('size', 'ql-size', {
		scope: Parchment.Scope.INLINE,
		whitelist: ['9pt', '12pt', '16pt', '24pt', '36pt', '48pt', '72pt']
	})
	Quill.register('formats/size', SizeClass, true)

	// Stable per-line block id (see block-ids.ts)
	const BidAttr = new Parchment.Attributor(BID_FORMAT, BID_ATTRIBUTE, {
		scope: Parchment.Scope.BLOCK
	})
	Quill.register(`formats/${BID_FORMAT}`, BidAttr, true)

	// Fix: Override table blots with null-safe versions (fixes crash on Yjs sync)
	registerSafeTableBlots()

	const docId = location.hash.slice(1)

	// Assigned once the settings dialog exists, further down; the DocBar's
	// "Document Settings" item calls through this rather than duplicating the
	// dialog in React.
	let openSettingsDialog: (() => void) | undefined

	const bus = getAppBus()
	const state = await bus.init('quillo')
	if (state.language) await i18n.changeLanguage(state.language)
	// Pick-view (the shell's view picker) is the normal scrolling read-only editor, so it
	// does not get the reflow-embed layout
	const pickView = bus.pickView
	// Headless migration (the shell's hidden iframe) behaves as a full writer, not an embed
	const migrateMode = bus.embedMode === 'migrate'
	const embedView = bus.embedded && !pickView && !bus.headless
	if (embedView) document.body.classList.add('quillo-embed')

	// Set ownerTag for image URL construction (extract from URL hash, not bus.idTag which is the user's identity)
	const [ownerTag, fileId] = docId.split(':')
	ClImageBlot.ownerTag = ownerTag
	ClImageBlot.token = state.accessToken
	ClDocumentBlot.sourceFileId = docId

	// Registered BEFORE `openYDoc` awaits: a corrective `auth:init.push` (the shell
	// sends one once auth resolves on a share-link mount) can land inside that await,
	// and quillo is the one Yjs app with no React effect to re-run.
	let awareness: Awareness | undefined
	bus.onIdentityChange(() => {
		if (awareness) initPresence(awareness, bus)
		// Embed blots read the host's edit rights at render time
		refreshDocumentEmbeds()
	})

	const yDoc = new Y.Doc()
	const doc = await openYDoc(yDoc, docId)
	if (!bus.headless) awareness = doc.provider.awareness
	// Name and idTag only — the colour is derived from the idTag by whoever is
	// LOOKING, so a peer cannot assert someone else's identity over awareness.
	// Reads live bus state, so this also covers any push missed during the await.
	if (awareness) initPresence(awareness, bus)

	// Read by the `createCursor` wrapper installed further down. Declared here
	// because `bus.onThemeChange` keeps it current for the life of the document.
	let caretsDark = bus.darkMode

	/** Fetch a `cl-image` and re-encode it as PNG, the one format `docx` takes from any source. */
	async function loadDocxImage(img: {
		fileId: string
		width?: string
	}): Promise<DocxImage | null> {
		const url = getFileUrl(
			ownerTag,
			img.fileId,
			'vis.sd',
			ClImageBlot.token ? { token: ClImageBlot.token } : undefined
		)
		if (!url) return null
		try {
			const res = await fetch(url)
			if (!res.ok) return null
			const bmp = await createImageBitmap(await res.blob())
			const canvas = new OffscreenCanvas(bmp.width, bmp.height)
			canvas.getContext('2d')?.drawImage(bmp, 0, 0)
			const data = await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()
			// Page text width is ~600px; the editor's own width wins when set
			const width = Math.min(Number.parseInt(img.width ?? '', 10) || bmp.width, 600)
			return { data, width, height: Math.round((bmp.height * width) / bmp.width) }
		} catch {
			return null // a missing image must not abort the export
		}
	}

	// Quillo's one React island. `AppDocBar` renders null in an embed anyway;
	// this second guard keeps the React root from being created at all there.
	if (!bus.embedded) {
		const docBarEl = document.getElementById('docbar')
		if (docBarEl) {
			mountDocBar(docBarEl, {
				awareness: doc.provider.awareness,
				provider: doc.provider,
				// Passed unconditionally: `QuilloDocBar` gates them on live
				// `bus.access`, so a corrective `auth:init.push` that upgrades a
				// share-link reader to a writer fills the menu in without a reload.
				actions: {
					onImportMarkdown: () => {
						const input = document.getElementById(
							'import-input'
						) as HTMLInputElement | null
						input?.click()
					},
					onOpenSettings: () => openSettingsDialog?.(),
					// `editor` is declared further down; this only runs on a click.
					getSectionLink: () => {
						const bid = currentSectionBid(editor)
						return bid ? docRef('quillo', docId, `sec:${bid}`) : null
					},
					onExportHtml: () => exportHtml(editor.getSemanticHTML()),
					onExportPdf: () => window.print(),
					// Failures are toasted by the DocBar
					onExportDocx: async () => {
						// Loaded on demand: `docx` is large and only this action needs it
						const { exportDocx } = await import('./export/docx.js')
						const blob = await exportDocx(editor.getContents().ops, loadDocxImage)
						downloadBlob(blob, `${sanitizeFilename(docBaseName() || 'document')}.docx`)
					}
				}
			})
		}
	}
	/*
	doc.provider.awareness.on('change', function (changes: any) {
		console.log('Awareness change:', changes, Array.from(doc.provider.awareness.getStates().values()))
	})
	*/

	const ytext = doc.yDoc.getText('doc')

	// Notify shell when CRDT sync is complete
	if (doc.provider.synced) {
		bus.notifyReady('synced')
	} else {
		doc.provider.once('sync', () => {
			bus.notifyReady('synced')
		})
	}

	// ============================================
	// Populate Font Select Options (BEFORE Quill init)
	// ============================================
	// Must populate before Quill transforms the select into its picker UI
	const toolbarEl = document.getElementById('toolbar')
	// index.html keeps English titles and empty picker options. Quill copies an option's text
	// into its picker item's `data-label` (quill/ui/picker.js), which quillo.css renders, so the
	// labels must be set before `new Quill`. They are matched by position in index.html.
	toolbarEl?.querySelectorAll<HTMLElement>('[title]').forEach((el) => {
		el.title = t(el.title)
	})
	const setOptionLabels = (selector: string, labels: string[]) => {
		toolbarEl?.querySelectorAll(`${selector} option`).forEach((option, i) => {
			if (labels[i]) option.textContent = labels[i]
		})
	}
	setOptionLabels('.ql-header', [t('Normal'), t('Heading 1'), t('Heading 2'), t('Heading 3')])
	setOptionLabels('.ql-font', [t('Default font')])
	setOptionLabels('.ql-size', [
		t('Default size'),
		t('9pt (Small)'),
		t('12pt (Normal)'),
		t('16pt (Medium)'),
		t('24pt (Large)'),
		t('36pt (Heading)'),
		t('48pt (Title)'),
		t('72pt (Display)')
	])
	const fontSelect = toolbarEl?.querySelector('.ql-font') as HTMLSelectElement | null
	if (fontSelect) {
		for (const font of FONTS) {
			const option = document.createElement('option')
			option.value = sanitizeFontName(font.family)
			option.textContent = font.displayName
			fontSelect.appendChild(option)
		}
	}

	const editor = new Quill('#editor', {
		modules: {
			cursors: true,
			toolbar: '#toolbar',
			blotFormatter2: {
				specs: [ClImageSpec]
			},
			history: {
				userOnly: true
			},
			table: false, // Disable Quill's built-in table module
			'table-better': {
				// One locale for every language: the English text is the i18n key.
				language: {
					name: 'cloudillo',
					content: {
						col: t('Column'),
						insColL: t('Insert column left'),
						insColR: t('Insert column right'),
						delCol: t('Delete column'),
						selCol: t('Select column'),
						row: t('Row'),
						headerRow: t('Header row'),
						insRowAbv: t('Insert row above'),
						insRowBlw: t('Insert row below'),
						delRow: t('Delete row'),
						selRow: t('Select row'),
						mCells: t('Merge cells'),
						sCell: t('Split cell'),
						tblProps: t('Table properties'),
						cellProps: t('Cell properties'),
						insParaOTbl: t('Insert paragraph outside the table'),
						insB4: t('Insert before'),
						insAft: t('Insert after'),
						copyTable: t('Copy table'),
						delTable: t('Delete table'),
						border: t('Border'),
						color: t('Color'),
						width: t('Width'),
						background: t('Background'),
						dims: t('Dimensions'),
						height: t('Height'),
						padding: t('Padding'),
						tblCellTxtAlm: t('Table cell text alignment'),
						alCellTxtL: t('Align cell text to the left'),
						alCellTxtC: t('Align cell text to the center'),
						alCellTxtR: t('Align cell text to the right'),
						jusfCellTxt: t('Justify cell text'),
						alCellTxtT: t('Align cell text to the top'),
						alCellTxtM: t('Align cell text to the middle'),
						alCellTxtB: t('Align cell text to the bottom'),
						dimsAlm: t('Dimensions and alignment'),
						alTblL: t('Align table to the left'),
						tblC: t('Center table'),
						alTblR: t('Align table to the right'),
						save: t('Save'),
						cancel: t('Cancel'),
						colorMsg: t(
							'The color is invalid. Try "#FF0000" or "rgb(255,0,0)" or "red".'
						),
						dimsMsg: t(
							'The value is invalid. Try "10px" or "2em" or "2%" or simply "2".'
						),
						colorPicker: t('Color picker'),
						removeColor: t('Remove color'),
						black: t('Black'),
						dimGrey: t('Dim grey'),
						grey: t('Grey'),
						lightGrey: t('Light grey'),
						white: t('White'),
						red: t('Red'),
						orange: t('Orange'),
						yellow: t('Yellow'),
						lightGreen: t('Light green'),
						green: t('Green'),
						aquamarine: t('Aquamarine'),
						turquoise: t('Turquoise'),
						lightBlue: t('Light blue'),
						blue: t('Blue'),
						purple: t('Purple')
					}
				},
				menus: ['column', 'row', 'merge', 'table', 'cell', 'wrap', 'delete'],
				toolbarTable: true
			},
			keyboard: {
				bindings: QuillTableBetter.keyboardBindings
			}
		},
		placeholder: t('Start collaborating...'),
		theme: 'snow' // or 'bubble'
	})

	// Snow's link tooltip draws its labels in CSS; quillo.css reads them from these attributes.
	const tooltipEl = (editor.theme as unknown as { tooltip?: { root: HTMLElement } }).tooltip?.root
	if (tooltipEl) {
		Object.assign(tooltipEl.dataset, {
			visit: t('Visit URL:'),
			link: t('Enter link:'),
			formula: t('Enter formula:'),
			video: t('Enter video:')
		})
		const action = tooltipEl.querySelector<HTMLElement>('a.ql-action')
		if (action) Object.assign(action.dataset, { edit: t('Edit'), save: t('Save') })
		tooltipEl
			.querySelector<HTMLElement>('a.ql-remove')
			?.setAttribute('data-remove', t('Remove'))
	}

	// Normalize pasted tables (e.g. from spreadsheets) to the canonical
	// uniform-column shape so they round-trip correctly through the stored
	// Delta on reopen. Registered after `new Quill` so this matcher runs after
	// quill-table-better's own table matchers and rewrites their output.
	registerTablePasteNormalizer(editor)
	// Pasted / imported lines must not clone the source's block ids.
	registerBlockIdPasteMatcher(editor)

	// Pasting a `cl:` embed link embeds it. Capture phase: runs before Quill's
	// clipboard handler; the shell creates the file-link share and shows the disclosure.
	// Cancel or failure inserts nothing; the shell toasts the reason.
	editor.root.addEventListener(
		'paste',
		(e: ClipboardEvent) => {
			if (bus.access !== 'write' || bus.embedded) return
			const p = bus.linkFromPaste(e, fileId)
			if (!p) return
			e.stopPropagation()
			// The dialog can stay open for minutes: keep the index in step with edits meanwhile
			let index = editor.getSelection(true).index
			const track = (d: Delta) => {
				index = d.transformPosition(index)
			}
			editor.on('text-change', track)
			p.then((res) => {
				if (!res) return
				editor.insertEmbed(
					index,
					'cl-document',
					{
						fileId: res.fileId,
						appId: res.appId || 'view',
						contentType: res.contentType,
						navState: res.nav
					},
					'user'
				)
				editor.setSelection(index + 1, 0, 'silent')
			}).finally(() => editor.off('text-change', track))
		},
		true
	)

	/*
	 * Give every remote caret its owner's identity colour.
	 *
	 * y-quill reads `user.color` off the awareness state and falls back to a
	 * single `#ffa500` for everyone (`y-quill/src/y-quill.js`, `updateCursor`).
	 * `initPresence` deliberately never publishes a colour — a peer must not get
	 * to assert one — so the colour is derived here, by whoever is LOOKING, from
	 * the same seed `DocBarPresence` uses: a peer's caret and their avatar in the
	 * bar come out the same colour.
	 *
	 * `updateCursor` reaches the colour through exactly one call, so wrapping that
	 * call is enough. Doing it here rather than writing into the peer's awareness
	 * state keeps the read-only property read-only, and works whatever order lib0
	 * happens to invoke the `change` handlers in.
	 */
	const cursorsModule = editor.getModule('cursors') as QuillCursors
	const createCursor = cursorsModule.createCursor.bind(cursorsModule)
	cursorsModule.createCursor = (id: string, name: string, _color: string) => {
		const state = doc.provider.awareness.getStates().get(Number(id)) as
			| { user?: { idTag?: string } }
			| undefined
		return createCursor(id, name, idAccent(state?.user?.idTag ?? id, caretsDark))
	}

	// Patch setContents during QuillBinding init: setContents drops table cells,
	// so redirect to delete + updateContents which handles tables correctly.
	// Assumption: QuillBinding calls setContents synchronously in its constructor
	// (verified with y-quill 1.x). If y-quill changes this, the patch will not apply.
	const origSetContents = editor.setContents.bind(editor)
	// biome-ignore lint/suspicious/noExplicitAny: y-quill passes plain array from type.toDelta()
	editor.setContents = ((delta: any, source: unknown) => {
		const ops = Array.isArray(delta) ? delta : (delta?.ops ?? [])
		const length = editor.getLength()
		return editor.updateContents(
			new Delta().delete(length).concat(new Delta(ops)),
			source as 'api'
		)
	}) as typeof editor.setContents
	try {
		const _binding = new QuillBinding(ytext, editor, doc.provider.awareness)
	} finally {
		editor.setContents = origSetContents
	}

	const m = doc.yDoc.getMap('m')
	let schemaGate: SchemaGate

	// The one place that enables the editor. Pick-view never edits; an embed view only while the
	// host has activated it.
	const updateEditable = () => {
		const active = embedView ? !!bus.viewLayout?.interactive : !pickView
		editor.enable(active && mayEdit(bus.access, schemaGate))
		// Shown to a writer while the schema is still unknown, so it does not pop in at the sync
		const toolbar = document.getElementById('toolbar')
		if (toolbar) toolbar.style.display = pickView || bus.access !== 'write' ? 'none' : ''
	}

	// A corrective `auth:init.push` can change the access
	bus.onIdentityChange(updateEditable)
	updateEditable()
	connectSchemaGate({
		yDoc: doc.yDoc,
		m,
		provider: doc.provider,
		offlineCached: doc.offlineCached,
		bus,
		migrateMode,
		onGate: (gate) => {
			schemaGate = gate
			updateEditable()
		},
		startNormalizer: () => registerBlockIdNormalizer(editor, () => bus.access === 'write'),
		finishMigrate: () => void finishMigrate(doc.provider, m)
	})

	// quill-cursors fixes a cursor's colour at creation, and `createCursor`
	// (wrapper and all) hands back an existing cursor untouched for an id it
	// already knows. So a theme flip drops them and lets y-quill's own awareness
	// handler rebuild them, which also restores each caret's position; recreating
	// them by hand would lose it until the peer next moved.
	bus.onThemeChange((dark) => {
		caretsDark = dark
		const aw = doc.provider.awareness
		const remote = [...aw.getStates().keys()].filter((id) => id !== aw.clientID)
		for (const id of remote) cursorsModule.removeCursor(String(id))
		aw.emit('change', [{ added: [], updated: remote, removed: [] }, 'local'])
	})

	// Report fields shared by the view and pick-view sources
	const sectionReport = (nav: string, bid: string, section: Section) => ({
		nav,
		viewId: bid,
		named: true,
		title: section.heading,
		a11yLabel: t('Section "{{heading}}" from {{doc}}', {
			heading: section.heading,
			doc: bus.docInfo?.fileName ?? t('document')
		})
	})
	const documentReport = () => {
		const docTitle = bus.docInfo?.fileName
		return docTitle
			? { title: docTitle, a11yLabel: t('Document "{{title}}"', { title: docTitle }) }
			: {}
	}

	if (pickView) {
		// Pick-view source: the section at the cursor, else the whole document (no nav).
		// Free navigation; the initial nav only scrolls to its section, once.
		const qlEditor = document.querySelector<HTMLElement>('.ql-editor')
		const report = () => {
			const bid = currentSectionBid(editor)
			const section = bid ? findSection(editor, bid) : null
			bus.reportView({
				kind: 'reflow',
				natural: { w: qlEditor?.clientWidth ?? 0, h: qlEditor?.scrollHeight ?? 0 },
				...(bid && section ? sectionReport(`sec:${bid}`, bid, section) : documentReport())
			})
		}
		const position = () => {
			const { kind, value: bid } = parseNav(state.navState ?? '')
			const section = kind === 'sec' ? findSection(editor, bid) : null
			if (section) {
				editor.setSelection(section.start, 0, 'silent')
				const [line] = editor.getLine(section.start)
				;(line?.domNode as HTMLElement | undefined)?.scrollIntoView({ block: 'start' })
			}
			report()
		}
		if (doc.provider.synced) position()
		else doc.provider.once('sync', position)
		editor.on('selection-change', (range) => {
			if (range) report()
		})
		editor.on('text-change', report)
		bus.onDocInfo(report)
	} else if (embedView) {
		// Embed view source: toolbar hidden by `body.quillo-embed` CSS; editable
		// only while the host has activated the embed, and only for writers.
		const editorEl = document.getElementById('editor')
		const applyLayout = () => {
			const layout = bus.viewLayout
			updateEditable()
			if (editorEl) {
				editorEl.style.fontSize = layout?.textScale ? `${layout.textScale * 100}%` : ''
			}
			refreshDocumentEmbeds()
		}
		applyLayout()
		bus.onViewLayout(applyLayout)

		const qlEditor = document.querySelector<HTMLElement>('.ql-editor')
		if (qlEditor) {
			let nav = state.navState
			// A section that no longer resolves keeps showing the last good one, reported missing
			let lastSection: ReturnType<typeof findSection> = null
			// What `report` last resolved; null until the first report
			let base: Omit<EmbedViewReportPayload, 'kind' | 'natural'> | null = null
			const send = () => {
				if (!base) return
				bus.reportView({
					...base,
					kind: 'reflow',
					natural: { w: qlEditor.clientWidth, h: qlEditor.scrollHeight }
				})
			}
			// One observer for the editor's lifetime; `report` only swaps what `send` reports
			new ResizeObserver(send).observe(qlEditor)
			const report = () => {
				const { kind, value: bid } = parseNav(nav ?? '')
				if (kind === 'sec') {
					// Before the first sync every bid looks missing.
					if (!doc.provider.synced) return
					const section = findSection(editor, bid)
					if (section) lastSection = section
					applySectionVisibility(editor, section ?? lastSection)
					base =
						section && nav ? sectionReport(nav, bid, section) : { nav, missing: true }
				} else {
					applySectionVisibility(editor, null)
					base = documentReport()
				}
				send()
			}
			report()
			bus.onDocInfo(report)
			bus.onViewSet((n) => {
				nav = n
				report()
			})
			if (!doc.provider.synced) doc.provider.once('sync', report)
			// Section bounds move with every edit (local or remote).
			editor.on('text-change', () => {
				if (parseNav(nav ?? '').kind === 'sec') report()
			})
		}
	}

	// Alt text: the formatter's AltTextAction (writers only) and every new image insert
	const openAltDialog = createAltTextDialog(editor)
	ClImageSpec.onEditAlt = openAltDialog

	// Register image insertion handler
	interface QuillToolbarModule {
		addHandler(name: string, handler: () => void): void
	}
	const toolbarModule = editor.getModule('toolbar') as unknown as QuillToolbarModule
	toolbarModule.addHandler('image', async () => {
		if (bus.access !== 'write') return

		try {
			const result = await bus.pickMedia({
				mediaType: 'image/*',
				documentFileId: fileId,
				title: t('Insert Image')
			})

			if (!result) return // User cancelled

			// Get current selection range
			const range = editor.getSelection(true)

			// Insert the cl-image blot at cursor
			editor.insertEmbed(range.index, 'cl-image', { fileId: result.fileId, alt: '' }, 'user')

			// Move cursor after the image
			editor.setSelection(range.index + 1, 0, 'silent')

			// Ask for alt text right away (Cancel keeps `alt: ''`)
			// The embed sits at `range.index`, or one later when a mid-line insert split the line
			const img = [range.index, range.index + 1]
				.map((i) => editor.getLeaf(i)[0]?.domNode)
				.find(
					(n): n is HTMLImageElement =>
						n instanceof HTMLImageElement && n.dataset.fileId === result.fileId
				)
			if (img) openAltDialog(img)
		} catch (error) {
			console.error('[quillo] Failed to insert image:', error)
		}
	})

	toolbarModule.addHandler('cl-document', async () => {
		if (bus.access !== 'write') return

		try {
			const result = await bus.pickDocument({
				sourceFileId: fileId,
				title: t('Embed Document')
			})

			if (!result) return // User cancelled

			const range = editor.getSelection(true)
			// One op with the format, so the new embed starts centered (absent still reads as left)
			editor.updateContents(
				new Delta().retain(range.index).insert(
					{
						'cl-document': {
							fileId: result.fileId,
							appId: result.appId || 'view',
							contentType: result.contentType,
							...(result.fileName && { name: result.fileName })
						}
					},
					{ embedAlign: 'center' }
				),
				'user'
			)
			editor.setSelection(range.index + 1, 0, 'silent')
		} catch (error) {
			console.error('[quillo] Failed to embed document:', error)
		}
	})

	// Undo/Redo handlers
	const historyModule = editor.getModule('history') as { undo(): void; redo(): void }
	document.getElementById('undo-btn')?.addEventListener('click', () => {
		historyModule.undo()
	})
	document.getElementById('redo-btn')?.addEventListener('click', () => {
		historyModule.redo()
	})

	// ============================================
	// Multi-range (discontinuous) selection guard
	// ============================================
	// Firefox lets users build a discontinuous selection (ctrl+double-click on
	// non-adjacent words). Quill 2.x only reads getRangeAt(0), so formatting
	// would silently apply to the first range only and then drop the selection.
	// Until multi-selection is supported, collapse to the newest range so the
	// limitation is obvious as soon as the user adds a second range.
	if (bus.access === 'write') {
		const selectionGuard = new AbortController()
		const collapseMultiRangeSelection = () => {
			const sel = document.getSelection()
			if (!sel || sel.rangeCount <= 1) return
			// Only act when the selection actually involves the editor.
			const root = editor.root
			let lastInEditor: Range | null = null
			for (let i = 0; i < sel.rangeCount; i++) {
				const r = sel.getRangeAt(i)
				if (root.contains(r.commonAncestorContainer)) lastInEditor = r
			}
			if (!lastInEditor) return
			// Keep only the last range (selection/document order); this visibly
			// removes the earlier selection(s), signalling multi-select isn't supported.
			sel.removeAllRanges()
			sel.addRange(lastInEditor)
		}
		document.addEventListener('selectionchange', collapseMultiRangeSelection, {
			signal: selectionGuard.signal
		})
		// Cancel toolbar mousedown so focus stays in the editor: otherwise the
		// selection highlight vanishes and Quill's stale `savedRange` can format the
		// wrong line. Controls still fire on click/change; programmatic focus unaffected.
		toolbarEl?.addEventListener('mousedown', (e) => {
			e.preventDefault()
		})
		// Tear down when the app frame goes away (single explicit cleanup point;
		// the listener would otherwise live for the whole page lifetime).
		window.addEventListener('pagehide', () => selectionGuard.abort(), { once: true })
	}

	// ============================================
	// Markdown Import
	// ============================================

	// Handle import data from shell (markdown → quillo conversion via smart upload)
	bus.onImportData(async (payload) => {
		if (refuseImport(bus, payload.sourceMimeType, t)) return
		try {
			importMarkdown(editor, decodeImportText(payload.data), 'api')
			bus.notifyImportComplete(true)
		} catch (err) {
			console.error('[quillo] Markdown import failed:', err)
			bus.notifyImportComplete(false, t('Could not import the file'))
		}
	})

	// Hidden file input, opened by the DocBar's Insert Markdown file… item
	const importInput = document.getElementById('import-input') as HTMLInputElement | null
	importInput?.addEventListener('change', async () => {
		if (bus.access !== 'write') return
		const file = importInput.files?.[0]
		if (!file) return
		try {
			importMarkdown(editor, await readImportFile(file), 'user')
		} catch (err) {
			console.error('[quillo] Markdown import failed:', err)
		} finally {
			importInput.value = ''
		}
	})

	// ============================================
	// Custom Color Picker Setup
	// ============================================

	const colorBtn = document.getElementById('color-btn')
	const backgroundBtn = document.getElementById('background-btn')
	const colorIndicator = document.getElementById('color-indicator')
	const backgroundIndicator = document.getElementById('background-indicator')

	let _currentTextColor = 'var(--palette-n0)'
	let _currentBackgroundColor = 'var(--palette-yellow-p)'

	// Create color pickers
	const colorPicker = createColorPicker('color', (color) => {
		// 'user': dropped while the editor is locked
		editor.format('color', color || false, 'user')
		if (color && colorIndicator) {
			colorIndicator.style.backgroundColor = color
			_currentTextColor = color
		}
	})

	const backgroundPicker = createColorPicker('background', (color) => {
		editor.format('background', color || false, 'user')
		if (color && backgroundIndicator) {
			backgroundIndicator.style.backgroundColor = color
			_currentBackgroundColor = color
		}
	})

	// Add pickers to body
	document.body.appendChild(colorPicker)
	document.body.appendChild(backgroundPicker)

	// Position picker above button
	function showPicker(picker: HTMLElement, button: HTMLElement) {
		const rect = button.getBoundingClientRect()

		// Temporarily show off-screen to measure height
		picker.style.visibility = 'hidden'
		picker.style.top = '0'
		picker.style.left = '0'
		picker.classList.remove('hidden')

		const pickerHeight = picker.offsetHeight
		const pickerWidth = picker.offsetWidth

		// Calculate position: above button, aligned left
		let top = rect.top - pickerHeight - 8
		let left = rect.left

		// Ensure picker stays within viewport
		if (top < 8) top = rect.bottom + 8 // flip below if no room above
		if (left + pickerWidth > window.innerWidth - 8) {
			left = window.innerWidth - pickerWidth - 8
		}

		// Apply position and show
		picker.style.top = `${top}px`
		picker.style.left = `${left}px`
		picker.style.visibility = ''
	}

	// Toggle color picker
	colorBtn?.addEventListener('click', (e) => {
		e.stopPropagation()
		backgroundPicker.classList.add('hidden')
		if (colorPicker.classList.contains('hidden')) {
			showPicker(colorPicker, colorBtn)
		} else {
			colorPicker.classList.add('hidden')
		}
	})

	// Toggle background picker
	backgroundBtn?.addEventListener('click', (e) => {
		e.stopPropagation()
		colorPicker.classList.add('hidden')
		if (backgroundPicker.classList.contains('hidden')) {
			showPicker(backgroundPicker, backgroundBtn)
		} else {
			backgroundPicker.classList.add('hidden')
		}
	})

	// ============================================
	// Document Settings (Yjs Storage)
	// ============================================

	const settingsMap = doc.yDoc.getMap<string>('settings')

	// Apply document fonts as CSS custom properties
	function applyDocumentFonts() {
		const headingFont = settingsMap.get('headingFont') || ''
		const bodyFont = settingsMap.get('bodyFont') || ''

		const editorEl = document.querySelector('.ql-editor') as HTMLElement | null
		if (editorEl) {
			editorEl.style.setProperty(
				'--doc-heading-font',
				headingFont ? `'${headingFont}', sans-serif` : 'inherit'
			)
			editorEl.style.setProperty(
				'--doc-body-font',
				bodyFont ? `'${bodyFont}', sans-serif` : 'inherit'
			)
		}
	}

	// Apply initial fonts and observe changes
	applyDocumentFonts()
	settingsMap.observe(applyDocumentFonts)

	// Create settings dialog
	const settingsDialog = createSettingsDialog(settingsMap, applyDocumentFonts)
	document.body.appendChild(settingsDialog)

	// Named, because the DocBar's Document Settings item opens the same dialog —
	// the dialog itself stays imperative, the React side only asks for it.
	openSettingsDialog = () => {
		// Refresh select values from Yjs before showing dialog
		const headingSelect = document.getElementById(
			'settings-heading-font'
		) as HTMLSelectElement | null
		const bodySelect = document.getElementById('settings-body-font') as HTMLSelectElement | null
		if (headingSelect) headingSelect.value = settingsMap.get('headingFont') || ''
		if (bodySelect) bodySelect.value = settingsMap.get('bodyFont') || ''
		settingsDialog.showModal()
	}

	// Close dialog on Escape
	settingsDialog.addEventListener('keydown', (e) => {
		if (e.key === 'Escape') {
			// Consumed here, so an embedding host doesn't also leave interact mode
			e.preventDefault()
			settingsDialog.close()
		}
	})

	// ============================================
	// Close Pickers on Outside Click / Escape
	// ============================================

	document.addEventListener('click', (e) => {
		const target = e.target as HTMLElement
		if (!colorPicker.contains(target) && target !== colorBtn) {
			colorPicker.classList.add('hidden')
		}
		if (!backgroundPicker.contains(target) && target !== backgroundBtn) {
			backgroundPicker.classList.add('hidden')
		}
	})

	document.addEventListener('keydown', (e) => {
		if (e.key !== 'Escape') return
		const open = [colorPicker, backgroundPicker].filter((p) => !p.classList.contains('hidden'))
		if (!open.length) return
		// Consumed here, so an embedding host doesn't also leave interact mode
		e.preventDefault()
		for (const p of open) p.classList.add('hidden')
	})
})().catch((err) => {
	// Same guard as `useCloudilloEditor` (libs/react/src/hooks.tsx) - see there for why an
	// unhandled init rejection parks the editor on its loading screen, and why code 0.
	console.error('[Quillo] Failed to initialise:', err)
	getAppBus().notifyError(0, (err as Error).message)
})

// vim: ts=4
