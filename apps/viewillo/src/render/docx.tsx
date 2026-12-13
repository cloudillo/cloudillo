// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { EmptyState, LoadingSpinner } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { sanitizeDocxBody } from './sanitize.js'

export const SCOPE = 'viewillo-docx-body'

/**
 * File-derived CSS reduced to plain style rules, confined to the document body with native
 * `@scope`. Everything else (`@font-face`, `@import`, `@keyframes`, …) is dropped. Re-parsing
 * (not a text check) means a crafted selector cannot smuggle rules out of the scope block.
 * A constructed sheet is never applied and fetches nothing (`replaceSync` ignores `@import`).
 */
export function scopeDocxCss(css: string): string {
	const sheet = new CSSStyleSheet()
	sheet.replaceSync(css)
	const rest: string[] = []
	for (const rule of sheet.cssRules) {
		if (rule.type !== CSSRule.STYLE_RULE) continue
		// As sanitize.ts does for inline styles: nothing may overlay the viewer's toolbar
		const { style } = rule as CSSStyleRule
		if (!['', 'static', 'relative'].includes(style.position)) style.removeProperty('position')
		style.removeProperty('z-index')
		style.removeProperty('transform')
		rest.push(rule.cssText)
	}
	return rest.length ? `@scope (.${SCOPE}) {${rest.join('\n')}}` : ''
}

export function DocxView({ data }: { data: ArrayBuffer }) {
	const { t } = useTranslation()
	const bodyRef = React.useRef<HTMLDivElement>(null)
	const styleRef = React.useRef<HTMLDivElement>(null)
	const [status, setStatus] = React.useState<'loading' | 'ready' | 'error'>('loading')

	React.useEffect(() => {
		const body = bodyRef.current
		const style = styleRef.current
		if (!body || !style) return
		let cancelled = false
		setStatus('loading')
		;(async () => {
			try {
				// Lazy chunk: docx-preview + jszip load only when a docx is opened.
				const { renderAsync } = await import('docx-preview')
				if (cancelled) return
				// Rendered detached so the markup is sanitised before it is attached. Images still
				// fetch while innerHTML is parsed: the meta CSP is the barrier there.
				const tmpBody = document.createElement('div')
				const tmpStyle = document.createElement('div')
				await renderAsync(data, tmpBody, tmpStyle, {
					inWrapper: true,
					ignoreLastRenderedPageBreak: true,
					// data: URIs survive DOMPurify and the CSP's img-src
					useBase64URL: true,
					renderAltChunks: false,
					// The file's fonts must not redefine the viewer UI's families
					ignoreFonts: true
				})
				sanitizeDocxBody(tmpBody)
				if (cancelled) return
				for (const el of tmpStyle.querySelectorAll('style')) {
					el.textContent = scopeDocxCss(el.textContent ?? '')
				}
				body.replaceChildren(...tmpBody.childNodes)
				style.replaceChildren(...tmpStyle.childNodes)
				setStatus('ready')
			} catch {
				if (!cancelled) setStatus('error')
			}
		})()
		return () => {
			cancelled = true
			body.replaceChildren()
			style.replaceChildren()
		}
	}, [data])

	return (
		<div className="viewillo-scroll viewillo-docx flex-fill">
			{status === 'loading' && <LoadingSpinner fill label={t('Rendering document…')} />}
			{status === 'error' && (
				<EmptyState fill color="error" title={t('This document could not be displayed')} />
			)}
			<div ref={styleRef} />
			<div ref={bodyRef} className={SCOPE} />
		</div>
	)
}

// vim: ts=4
