// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { scopeDocxCss } from '../render/docx.js'

// jsdom has no replaceSync: parse through a live <style> instead. Only the filtering is under test.
beforeAll(() => {
	CSSStyleSheet.prototype.replaceSync = function (this: CSSStyleSheet, css: string) {
		const s = document.createElement('style')
		s.textContent = css
		document.head.append(s)
		const rules = s.sheet?.cssRules
		s.remove()
		Object.defineProperty(this, 'cssRules', { value: rules })
	}
})

describe('scopeDocxCss', () => {
	it('drops @font-face', () => {
		const out = scopeDocxCss('@font-face{font-family:x;src:url(a)} p{color:red}')
		expect(out).not.toContain('font-face')
	})

	it('wraps style rules in the body scope', () => {
		expect(scopeDocxCss('p{color:red}')).toMatch(
			/^@scope \(\.viewillo-docx-body\) \{p \{\s*color: red;\s*\}\}$/
		)
	})

	it('leaves nothing outside the scope block on an escape attempt', () => {
		// (A stray `}` in a selector is the browser parser's to recover from; jsdom's rejects it.)
		const out = scopeDocxCss(
			'@import url(x.css); @media all { body{display:none} } p{color:red}'
		)
		expect(out.startsWith('@scope')).toBe(true)
		expect(out).not.toContain('@import')
		expect(out).not.toContain('@media')
		expect(out.endsWith('}')).toBe(true)
	})

	it('strips overlay properties but keeps relative positioning', () => {
		const out = scopeDocxCss(
			'p{position:fixed;z-index:9;transform:scale(2);color:red} q{position:relative}'
		)
		expect(out).not.toContain('fixed')
		expect(out).not.toContain('z-index')
		expect(out).not.toContain('transform')
		expect(out).toContain('color: red')
		expect(out).toContain('position: relative')
	})

	it('returns empty for empty input', () => {
		expect(scopeDocxCss('')).toBe('')
	})
})

// vim: ts=4
