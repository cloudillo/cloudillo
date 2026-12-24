#!/usr/bin/env node

import esbuild from 'esbuild'
import { dirname } from 'path'
import { fileURLToPath } from 'url'

import { buildAppEntry } from '../../scripts/esbuild-common.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

buildAppEntry(esbuild, {
	projectDir: __dirname,
	extra: {
		// Two entries side by side in dist/assets-<version>/: index.js and xlsx-worker.js
		entryPoints: ['src/index.tsx', 'src/io/xlsx-worker.ts'],
		entryNames: '[name]',
		// Mark font paths as external - they're served at runtime from shell's /fonts/
		external: ['/fonts/*']
	}
})

// vim: ts=4
