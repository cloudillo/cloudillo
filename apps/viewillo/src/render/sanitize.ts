// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import DOMPurify from 'dompurify'

/** Form controls never belong in a read-only preview: they are phishing surface. */
const FORBID_FORMS = ['form', 'input', 'button', 'textarea', 'select']

/**
 * Class tokens docx-preview emits: its own `docx*` names (default `className: 'docx'`) plus the
 * table conditional-formatting classes its stylesheet targets. Anything else could borrow an app
 * class (`c-button`, …) and restyle the viewer.
 */
const DOCX_CLASS = /^(docx|first-|last-|odd-|even-|[ns][ew]-cell$|no-[hv]band$)/

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
	// `nodeName`, not `tagName`: an SVG `<a>` has a lowercase one
	if (['a', 'area'].includes(node.nodeName.toLowerCase()) && node.hasAttribute('href')) {
		const href = node.getAttribute('href') ?? ''
		if (href.startsWith('#')) {
			// In-page anchors (a markdown TOC) scroll to the ids SANITIZE_NAMED_PROPS prefixed
			if (href.length > 1 && !href.startsWith('#user-content-')) {
				node.setAttribute('href', `#user-content-${href.slice(1)}`)
			}
		} else {
			// Every other link opens outside the sandboxed frame, without an opener back into it
			node.setAttribute('target', '_blank')
			node.setAttribute('rel', 'noopener noreferrer')
		}
	}
	// Positioned or transformed boxes could overlay the viewer's toolbar. The cost: absolutely
	// positioned docx text boxes fall back into the flow.
	const style = (node as HTMLElement).style
	if (style) {
		if (!['', 'static', 'relative'].includes(style.position)) style.position = ''
		if (style.zIndex) style.zIndex = ''
		if (style.transform) style.transform = ''
	}
})

/** Sanitised even inside the opaque sandbox and under the CSP: defence in depth. */
export function sanitizeMarkdownHtml(html: string): string {
	return DOMPurify.sanitize(html, {
		FORBID_TAGS: [...FORBID_FORMS, 'style'],
		FORBID_ATTR: ['class'],
		// Prefixes `id`/`name` with `user-content-`: no clobbering the app's own elements
		SANITIZE_NAMED_PROPS: true
	})
}

/**
 * In place. docx-preview writes its stylesheets to the separate style container (scoped there),
 * so a `<style>` in the body is foreign and dropped; inline `style` attributes stay.
 */
export function sanitizeDocxBody(body: HTMLElement): void {
	DOMPurify.sanitize(body, {
		IN_PLACE: true,
		FORBID_TAGS: [...FORBID_FORMS, 'style'],
		SANITIZE_NAMED_PROPS: true
	})
	for (const el of body.querySelectorAll('[class]')) {
		const keep = [...el.classList].filter((c) => DOCX_CLASS.test(c))
		if (keep.length) el.className = keep.join(' ')
		else el.removeAttribute('class')
	}
}

// vim: ts=4
