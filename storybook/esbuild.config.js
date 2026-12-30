#!/usr/bin/env node

import esbuild from 'esbuild'
import { cpSync, existsSync, readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

import { buildApp, buildHTML, createConfig } from '../scripts/esbuild-common.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const pkg = JSON.parse(readFileSync(join(__dirname, 'package.json'), 'utf-8'))

const config = createConfig({
	outdir: `dist/assets-${pkg.version}`,
	// Served at runtime from dist/fonts, copied below
	extra: { external: ['/fonts/*'] }
})
const fontsSource = join(__dirname, '../libs/fonts/fonts')

buildApp(esbuild, {
	config,
	projectDir: __dirname,
	// Storybook's dist isn't served by cloudillo-rs, so it keeps plain files
	brotliOnly: false,
	onBuild: () => {
		buildHTML(
			join(__dirname, 'src/index.html'),
			join(__dirname, 'dist/index.html'),
			pkg.version
		)
		if (existsSync(fontsSource)) {
			cpSync(fontsSource, join(__dirname, 'dist/fonts'), { recursive: true })
		}
	}
})

// vim: ts=4
