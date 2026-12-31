// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { withLibHu } from '@cloudillo/react'
import i18n from 'i18next'
import LanguageDetector from 'i18next-browser-languagedetector'
import { initReactI18next } from 'react-i18next'

import hu from './i18n/hu/translation.json'

const resources = {
	en: {
		translation: {
			'Uploaded {{count}} file_one': 'Uploaded {{count}} file',
			'Uploaded {{count}} file_other': 'Uploaded {{count}} files',
			'{{count}} partnership requests_one': '{{count}} partnership request',
			'{{count}} partnership requests_other': '{{count}} partnership requests',
			'Too many attempts. Please try again in about {{count}} minute_one':
				'Too many attempts. Please try again in about {{count}} minute',
			'Too many attempts. Please try again in about {{count}} minute_other':
				'Too many attempts. Please try again in about {{count}} minutes',
			'Profiles were re-synced recently. Please try again in {{count}} minute_one':
				'Profiles were re-synced recently. Please try again in {{count}} minute',
			'Profiles were re-synced recently. Please try again in {{count}} minute_other':
				'Profiles were re-synced recently. Please try again in {{count}} minutes',
			'Joined · {{count}} members_one': 'Joined · {{count}} member',
			'Joined · {{count}} members_other': 'Joined · {{count}} members',
			'{{count}} members_one': '{{count}} member',
			'{{count}} members_other': '{{count}} members',
			'{{count}} documents use an old format_one': '{{count}} document uses an old format',
			'{{count}} documents use an old format_other': '{{count}} documents use an old format',
			'More than {{count}} documents use an old format_one':
				'More than {{count}} document uses an old format',
			'More than {{count}} documents use an old format_other':
				'More than {{count}} documents use an old format',
			'{{count}} unsynced documents_one': '{{count}} unsynced document',
			'{{count}} unsynced documents_other': '{{count}} unsynced documents'
		}
	},
	hu: {
		translation: withLibHu(hu)
	}
}

i18n.use(initReactI18next)
	.use(LanguageDetector)
	.init({
		resources,
		fallbackLng: 'en',
		keySeparator: '@',
		nsSeparator: '$',
		returnNull: false,
		// An untranslated key must fall back to its English text, not blank out the UI.
		returnEmptyString: false,
		react: {
			transSupportBasicHtmlNodes: true,
			transKeepBasicHtmlNodesFor: ['br', 'b', 'i', 'p']
		},
		// debug: true,
		// React escapes interpolated output on render, so i18next escaping it again
		// only turns a `/` in a path into a literal `&#x2F;` on screen.
		interpolation: {
			escapeValue: false
		}
	})
	.catch()

// Keep <html lang> on the UI language (screen readers, hyphenation, spellcheck).
document.documentElement.lang = i18n.resolvedLanguage || i18n.language || 'en'
i18n.on('languageChanged', (lng) => {
	document.documentElement.lang = lng
})

i18n.services.formatter?.add('uppercase', (value: string) => value.toUpperCase())
i18n.services.formatter?.add('number', (value: unknown, lng?: string) =>
	typeof value == 'number' ? Intl.NumberFormat(lng).format(value) : '-'
)
i18n.services.formatter?.add('price', (value: unknown, lng?: string) =>
	typeof value == 'number' ? Intl.NumberFormat(lng).format(value) + '-' : '-'
)

export default i18n

// vim: ts=4
