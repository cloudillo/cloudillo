// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Import worker (module Worker, `dist/assets-<v>/xlsx-worker.js`): parses one xlsx file, so that
 * a hostile one can be stopped by terminating the worker. Started by `xlsx-import.ts`.
 */

import { type ParsedXlsx, parseXlsx } from './xlsx-parse'

export interface XlsxRequest {
	data: ArrayBuffer
}

/** `error` is an English message, a translatable key where the import made it */
export type XlsxResponse = { ok: true; result: ParsedXlsx } | { ok: false; error: string }

function post(msg: XlsxResponse): void {
	self.postMessage(msg)
}

self.onmessage = async (e: MessageEvent<XlsxRequest>) => {
	try {
		post({ ok: true, result: await parseXlsx(e.data.data) })
	} catch (err) {
		post({ ok: false, error: err instanceof Error ? err.message : String(err) })
	}
}

// vim: ts=4
