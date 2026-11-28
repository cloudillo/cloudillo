// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * DocumentPicker Component
 *
 * A modal dialog for selecting documents to embed.
 * Used by:
 * - External apps via message bus (doc:pick.req)
 * - Internal shell components via useDocumentPicker hook
 */

import { ActionBar, Button, Dialog, IcDocument, Text, useToast } from '@cloudillo/react'
import { useAtom, useSetAtom } from 'jotai'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'

import {
	closeDocPickerAtom,
	type DocPickerResult,
	docPickerAtom,
	openDocPickerAtom
} from '../../context/doc-picker-atom.js'
import { isEmbeddable } from '../../manifest-registry.js'
import {
	setDocGrantConfirm,
	setDocLinkConfirm,
	setDocOpenCallback,
	setDocPickerCallback,
	setDocPickerNotifier
} from '../../message-bus/handlers/document.js'
import { DocumentPickerBrowseTab } from './DocumentPickerBrowseTab.js'
import { DocumentPickerViewPane } from './DocumentPickerViewPane.js'

export function DocumentPicker() {
	const { t } = useTranslation()
	const { error: toastError } = useToast()
	const [state] = useAtom(docPickerAtom)
	const closeDocPicker = useSetAtom(closeDocPickerAtom)
	const navigate = useNavigate()

	// Selection state
	const [selectedFile, setSelectedFile] = useState<DocPickerResult | null>(null)
	// A non-public pick awaiting the permission disclosure
	const [pendingFile, setPendingFile] = useState<DocPickerResult | null>(null)
	// An embeddable pick awaiting "Whole document" / "Choose a view…"
	const [stepFile, setStepFile] = useState<DocPickerResult | null>(null)
	// The file shown in the "Choose a view" pane
	const [viewFile, setViewFile] = useState<DocPickerResult | null>(null)
	// The paste path (doc:link.req) asking for the same disclosure, or doc:grant.req
	// asking before an embed is made editable from the host
	const [linkConfirm, setLinkConfirm] = useState<{ fileName: string; host?: string } | null>(null)
	// Its resolver: a superseded or unmounted confirm answers `false` rather than leaking
	const linkResolveRef = useRef<((ok: boolean) => void) | null>(null)

	// Get the atom setter for external app requests
	const openPicker = useSetAtom(openDocPickerAtom)

	// Register callback for external app requests
	useEffect(() => {
		setDocPickerCallback((options, onResult) => {
			openPicker({
				options,
				onResult
			})
		})

		return () => {
			setDocPickerCallback(null)
		}
	}, [openPicker])

	// The share grant that follows a pick runs after the dialog has closed, so
	// the handler needs a way back to the user for its failures.
	useEffect(() => {
		const messages = {
			'share-denied': t(
				'You do not have permission to share this file, so the embed may not be readable by others.'
			),
			'share-failed': t(
				'The embed was inserted, but access could not be granted — it may not be readable by others.'
			),
			'link-foreign': t('Only documents from this context can be embedded.'),
			'link-failed': t('The linked document could not be embedded.'),
			'link-not-embeddable': t("This kind of document can't be embedded."),
			'link-read-only': t("You can't add embeds to this document.")
		}
		setDocPickerNotifier((notice) => toastError(messages[notice]))
		return () => {
			setDocPickerNotifier(null)
		}
	}, [toastError, t])

	useEffect(() => {
		// `host` set: a grant (doc:grant.req) naming the document it is made editable from
		const ask = (fileName: string, host?: string) =>
			new Promise<boolean>((resolve) => {
				linkResolveRef.current?.(false)
				linkResolveRef.current = resolve
				setLinkConfirm({ fileName, host })
			})
		setDocLinkConfirm((fileName) => ask(fileName))
		setDocGrantConfirm((fileName, hostName) => ask(fileName, hostName))
		return () => {
			setDocLinkConfirm(null)
			setDocGrantConfirm(null)
			linkResolveRef.current?.(false)
			linkResolveRef.current = null
		}
	}, [])

	// An app's "Open source" (doc:open.push) navigates the shell
	useEffect(() => {
		setDocOpenCallback((path) => navigate(path))
		return () => {
			setDocOpenCallback(null)
		}
	}, [navigate])

	// Reset state on open and on close, so a reopen never renders a stale step for a frame
	// isOpen is the trigger. A layout effect: it must run before the browse tab's passive
	// effects, or it would wipe the folder a folder-only picker reports on mount.
	React.useLayoutEffect(() => {
		setSelectedFile(null)
		setPendingFile(null)
		setStepFile(null)
		setViewFile(null)
	}, [state.isOpen])

	// Change view (doc:pick.req with a `fileId`): straight into the pane, no browse list,
	// no disclosure — the file is already linked to the host. Derived, not state, so the
	// browse list never mounts for a frame first.
	const options = state.options
	const presetFile = useMemo<DocPickerResult | null>(
		() =>
			options?.fileId
				? {
						fileId: options.fileId,
						fileName: options.fileName ?? options.fileId,
						contentType: options.contentType ?? '',
						srcIdTag: options.idTag
					}
				: null,
		[options]
	)

	const handleCancel = useCallback(() => {
		closeDocPicker(null)
	}, [closeDocPicker])

	// Embedding grants the host document's readers access to the WHOLE file — say so
	// before a non-public one is handed back.
	const disclose = useCallback(
		(file: DocPickerResult) => {
			if (state.options?.sourceFileId && file.visibility !== 'public') {
				setPendingFile(file)
			} else {
				closeDocPicker(file)
			}
		},
		[state.options?.sourceFileId, closeDocPicker]
	)

	// Only app embed requests get the view step: internal callers (site mounts, feed
	// compose) take a whole file and have nowhere to store a view.
	const choose = useCallback(
		(file: DocPickerResult) => {
			if (state.options?.isExternalContext && isEmbeddable(file.contentType)) {
				setStepFile(file)
			} else {
				disclose(file)
			}
		},
		[state.options?.isExternalContext, disclose]
	)

	const handleSelect = useCallback(() => {
		if (!selectedFile) return
		// A folder is never embedded, so it skips the view step and the disclosure
		if (state.options?.folderOnly) closeDocPicker(selectedFile)
		else choose(selectedFile)
	}, [selectedFile, choose, state.options?.folderOnly, closeDocPicker])

	const handleFileSelected = useCallback((file: DocPickerResult) => {
		setSelectedFile(file)
	}, [])

	const answerLink = (ok: boolean) => {
		linkResolveRef.current?.(ok)
		linkResolveRef.current = null
		setLinkConfirm(null)
	}

	const disclosure = (fileName: string) =>
		t(
			'People who can see this document will be able to open all of "{{name}}", not only the part you embed.',
			{ name: fileName }
		)

	if (linkConfirm) {
		const action = linkConfirm.host !== undefined ? t('Allow editing') : t('Embed')
		return (
			<Dialog
				open
				onClose={() => answerLink(false)}
				size="sm"
				icon={<IcDocument />}
				title={action}
				footer={
					<ActionBar>
						<Button onClick={() => answerLink(false)}>{t('Cancel')}</Button>
						<Button onClick={() => answerLink(true)}>{action}</Button>
					</ActionBar>
				}
			>
				<Text as="p">
					{linkConfirm.host !== undefined
						? t('Allow editing “{{name}}” from “{{host}}”?', {
								name: linkConfirm.fileName,
								host: linkConfirm.host
							})
						: disclosure(linkConfirm.fileName)}
				</Text>
			</Dialog>
		)
	}

	if (!state.isOpen) return null

	const title = state.options?.title || t('Select document')

	if (pendingFile) {
		return (
			<Dialog
				open
				onClose={handleCancel}
				size="lg"
				icon={<IcDocument />}
				title={title}
				footer={
					<ActionBar>
						<Button onClick={() => setPendingFile(null)}>{t('Cancel')}</Button>
						<Button onClick={() => closeDocPicker(pendingFile)}>{t('Embed')}</Button>
					</ActionBar>
				}
			>
				<Text as="p">{disclosure(pendingFile.fileName)}</Text>
			</Dialog>
		)
	}

	if (presetFile) {
		return (
			<DocumentPickerViewPane
				file={presetFile}
				nav={options?.nav}
				title={options?.title || t('Change view')}
				backLabel={t('Cancel')}
				onBack={handleCancel}
				onWholeDocument={() => closeDocPicker(presetFile)}
				onConfirm={(nav) => closeDocPicker({ ...presetFile, nav })}
				onClose={handleCancel}
			/>
		)
	}

	if (viewFile) {
		return (
			<DocumentPickerViewPane
				file={viewFile}
				title={title}
				backLabel={t('Back')}
				onBack={() => setViewFile(null)}
				onWholeDocument={() => disclose(viewFile)}
				onConfirm={(nav) => disclose({ ...viewFile, nav })}
				onClose={handleCancel}
			/>
		)
	}

	if (stepFile) {
		return (
			<Dialog
				open
				onClose={handleCancel}
				size="sm"
				icon={<IcDocument />}
				title={title}
				footer={
					<ActionBar>
						<Button onClick={() => setStepFile(null)}>{t('Back')}</Button>
						<Button onClick={() => disclose(stepFile)}>{t('Whole document')}</Button>
						<Button color="primary" onClick={() => setViewFile(stepFile)}>
							{t('Choose a view…')}
						</Button>
					</ActionBar>
				}
			>
				<Text as="p">
					{t('Embed all of "{{name}}", or only a part of it?', {
						name: stepFile.fileName
					})}
				</Text>
			</Dialog>
		)
	}

	return (
		<Dialog
			open
			onClose={handleCancel}
			size="lg"
			icon={<IcDocument />}
			title={title}
			footer={
				<ActionBar>
					<Button onClick={handleCancel}>{t('Cancel')}</Button>
					<Button color="primary" disabled={!selectedFile} onClick={handleSelect}>
						{state.options?.folderOnly ? t('Select folder') : t('Select')}
					</Button>
				</ActionBar>
			}
		>
			<DocumentPickerBrowseTab
				fileType={state.options?.fileType}
				contentType={state.options?.contentType}
				sourceFileId={state.options?.sourceFileId}
				requirePublic={state.options?.requirePublic}
				embeddableOnly={state.options?.embeddableOnly}
				folderOnly={state.options?.folderOnly}
				idTag={state.options?.idTag}
				selectedFile={selectedFile}
				onSelect={handleFileSelected}
				onDoubleClick={choose}
			/>
		</Dialog>
	)
}

// vim: ts=4
