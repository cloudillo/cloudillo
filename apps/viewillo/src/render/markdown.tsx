// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { CodeBlock, Segmented, SegmentedItem } from '@cloudillo/react'
import { marked } from 'marked'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { sanitizeMarkdownHtml } from './sanitize.js'

export function MarkdownView({ text }: { text: string }) {
	const { t } = useTranslation()
	const [mode, setMode] = React.useState('rendered')
	const html = React.useMemo(
		() => sanitizeMarkdownHtml(marked.parse(text, { async: false }) as string),
		[text]
	)

	return (
		<div className="viewillo-scroll flex-fill">
			<div className="viewillo-toolbar">
				<Segmented size="sm" aria-label={t('View mode')} value={mode} onChange={setMode}>
					<SegmentedItem value="rendered">{t('Rendered')}</SegmentedItem>
					<SegmentedItem value="source">{t('Source')}</SegmentedItem>
				</Segmented>
			</div>
			{mode === 'source' ? (
				<div className="viewillo-reading">
					<CodeBlock copyable>{text}</CodeBlock>
				</div>
			) : (
				<article
					className="viewillo-reading viewillo-markdown"
					dangerouslySetInnerHTML={{ __html: html }}
				/>
			)}
		</div>
	)
}

// vim: ts=4
