// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import { compressAll, deleteCompressedFiles } from './esbuild-common.js'

function makeDist() {
	const dir = mkdtempSync(join(tmpdir(), 'cl-dist-'))
	const files = {
		'index.html': 2048,
		'assets-1/a.js': 2048,
		'assets-1/small.js': 100,
		'fonts/f.ttf': 2048,
		'x/assets-foo.json': 2048
	}
	for (const [rel, size] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, rel)), { recursive: true })
		writeFileSync(join(dir, rel), 'x'.repeat(size))
	}
	return dir
}

// Which of plain / .gz / .br exist for a file
function copies(dir, rel) {
	const p = join(dir, rel)
	return [p, `${p}.gz`, `${p}.br`].map((f) => existsSync(f))
}

test('compressAll: brotli-only under assets-*/ and fonts/', () => {
	const dir = makeDist()
	compressAll(dir)
	assert.deepEqual(copies(dir, 'index.html'), [true, true, true])
	assert.deepEqual(copies(dir, 'assets-1/a.js'), [false, false, true])
	assert.deepEqual(copies(dir, 'fonts/f.ttf'), [false, false, true])
	assert.deepEqual(copies(dir, 'assets-1/small.js'), [true, false, false])
	// A file named assets-* is not a brotli-only dir
	assert.deepEqual(copies(dir, 'x/assets-foo.json'), [true, true, true])

	// Sibling rule: compressed copies of a rewritten plain file go, `.br`-only files stay
	writeFileSync(join(dir, 'index.html'), 'fresh')
	deleteCompressedFiles(dir)
	assert.deepEqual(copies(dir, 'index.html'), [true, false, false])
	assert.deepEqual(copies(dir, 'assets-1/a.js'), [false, false, true])
})

test('compressAll brotliOnly: false keeps plain files', () => {
	const dir = makeDist()
	compressAll(dir, { brotliOnly: false })
	assert.deepEqual(copies(dir, 'assets-1/a.js'), [true, true, true])
	assert.deepEqual(copies(dir, 'fonts/f.ttf'), [true, true, true])
})
