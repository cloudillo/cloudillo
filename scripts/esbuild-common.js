// Shared esbuild configuration and build utilities
// Usage: import { createConfig, buildApp } from '../../scripts/esbuild-common.js'

import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	unlinkSync,
	writeFileSync
} from 'fs'
import { dirname, extname, join } from 'path'
import { brotliCompressSync, constants, gzipSync } from 'zlib'

// Environment
export const isProd = process.env.NODE_ENV === 'production'
export const isWatch = process.argv.includes('--watch') || process.argv.includes('-w')
export const shouldCompress = process.env.COMPRESS === 'true' && !isWatch

// Compression settings
const COMPRESSIBLE_EXTENSIONS = ['.js', '.css', '.html', '.json', '.svg', '.xml', '.ttf'] // `.ttf` yields `fonts/*.ttf.br`: keep it
const MIN_SIZE = 1024

function shouldCompressFile(filename) {
	return COMPRESSIBLE_EXTENSIONS.includes(extname(filename))
}

// Hashed `assets-*` dirs and `fonts/` ship `.br`-only; see compressFile
function isBrotliOnlyDir(name) {
	return name === 'fonts' || name.startsWith('assets-')
}

function compressFile(filePath, brotliOnly) {
	const content = readFileSync(filePath)
	if (content.length < MIN_SIZE) return

	if (!brotliOnly) {
		const gzipped = gzipSync(content, { level: 9 })
		writeFileSync(`${filePath}.gz`, gzipped)
	}

	const brotlied = brotliCompressSync(content, {
		params: {
			[constants.BROTLI_PARAM_QUALITY]: 11,
			[constants.BROTLI_PARAM_SIZE_HINT]: content.length
		}
	})
	writeFileSync(`${filePath}.br`, brotlied)
	// Plain file and `.gz` are dropped (files under MIN_SIZE stay plain): cloudillo-rs
	// `serve_dist` decodes `.br` for clients without brotli
	if (brotliOnly) unlinkSync(filePath)
}

function compressDirectory(dirPath, allowBrotliOnly, brotliOnly = false) {
	if (!existsSync(dirPath)) return 0
	const entries = readdirSync(dirPath)
	let count = 0

	for (const entry of entries) {
		const fullPath = join(dirPath, entry)
		// lstat: `shell/dist/apps/<app>` links to each app's dist, which its own build compresses
		const stat = lstatSync(fullPath)

		if (stat.isDirectory()) {
			count += compressDirectory(
				fullPath,
				allowBrotliOnly,
				brotliOnly || (allowBrotliOnly && isBrotliOnlyDir(entry))
			)
		} else if (stat.isFile() && shouldCompressFile(entry)) {
			compressFile(fullPath, brotliOnly)
			count++
		}
	}

	return count
}

// `brotliOnly: false` keeps plain files everywhere, for a dist not served by cloudillo-rs
export function compressAll(distDir, { brotliOnly = true } = {}) {
	console.log('Compressing files...')
	const count = compressDirectory(distDir, brotliOnly)
	console.log(`Compressed ${count} files`)
}

// Delete `.gz`/`.br` that would shadow a fresh plain sibling. A `.br` without one is
// brotli-only (e.g. an older `assets-<ver>`): it is the only copy, so it stays.
export function deleteCompressedFiles(dirPath) {
	if (!existsSync(dirPath)) return 0
	const entries = readdirSync(dirPath)
	let count = 0

	for (const entry of entries) {
		const fullPath = join(dirPath, entry)
		const stat = lstatSync(fullPath)

		if (stat.isDirectory()) {
			count += deleteCompressedFiles(fullPath)
		} else if (
			stat.isFile() &&
			(entry.endsWith('.gz') || entry.endsWith('.br')) &&
			existsSync(fullPath.slice(0, -3))
		) {
			unlinkSync(fullPath)
			count++
		}
	}

	return count
}

// After every (re)build: drop `.gz`/`.br` that would shadow a freshly written plain file
export function cleanCompressedPlugin(distDir) {
	return {
		name: 'clean-compressed',
		setup(build) {
			build.onEnd(() => {
				const deleted = deleteCompressedFiles(distDir)
				if (deleted > 0) console.log(`Deleted ${deleted} stale compressed files`)
			})
		}
	}
}

// HTML processing
export function buildHTML(srcPath, distPath, version) {
	const sourceHtml = readFileSync(srcPath, 'utf-8')
	const processedHtml = sourceHtml.replace(/@VERSION@/g, version)
	mkdirSync(dirname(distPath), { recursive: true })
	writeFileSync(distPath, processedHtml)
	console.log('HTML processed')
}

/**
 * Serialize an app manifest into the dist bundle, so the backend can read it at
 * startup instead of waiting for a running app to register itself.
 *
 * A bundled app's content-type declarations (`storeTp`, `navParam`,
 * `formatVersion`, `search`) are a property of the build, not of a tenant, so the
 * build ships them rather than having the app PUT /api/doc-formats on start: the
 * backend loads `dist/apps/<id>/cloudillo.json` and `dist/shell-apps.json` once
 * and uses them as the global default under each tenant's `doc_formats` rows.
 *
 * `cloudillo.json` rather than `manifest.json`: the latter is the PWA manifest at
 * the dist root and would read as the same file one level down, and
 * `cloudillo.json` is already the name an APKG package carries, so a bundled app
 * and a packaged one describe themselves identically.
 *
 * The manifest is TypeScript, so it is bundled in-process and imported through a
 * `data:` URL rather than a temp file. Manifest modules must therefore stay
 * leaves — types (erased) and `package.json` only, no UI or icon imports.
 *
 * @param {Object} esbuild - esbuild module
 * @param {Object} options
 * @param {string} options.projectDir - Project root (__dirname)
 * @param {string} options.entry - Manifest module, relative to projectDir
 * @param {string} options.out - Output file, relative to projectDir
 * @param {string} options.exportName - Named export holding the manifest
 */
export async function emitCloudilloManifest(esbuild, options) {
	const {
		projectDir,
		entry = 'src/manifest.ts',
		out = 'dist/cloudillo.json',
		exportName = 'manifest'
	} = options

	const result = await esbuild.build({
		entryPoints: [join(projectDir, entry)],
		bundle: true,
		platform: 'node',
		format: 'esm',
		target: ['node20'],
		write: false,
		logLevel: 'warning'
	})
	const [output] = result.outputFiles
	if (!output) throw new Error(`No output produced for ${entry}`)

	const encoded = Buffer.from(output.text).toString('base64')
	const mod = await import(`data:text/javascript;base64,${encoded}`)
	const manifest = mod[exportName]
	if (manifest === undefined) throw new Error(`${entry} has no export \`${exportName}\``)

	const outPath = join(projectDir, out)
	mkdirSync(dirname(outPath), { recursive: true })
	writeFileSync(outPath, `${JSON.stringify(manifest, null, '\t')}\n`)
	console.log(`Manifest written to ${out}`)
}

// Default loaders for assets
const defaultLoaders = {
	'.css': 'css',
	'.svg': 'file',
	'.png': 'file',
	'.jpg': 'file',
	'.jpeg': 'file',
	'.gif': 'file',
	'.woff': 'file',
	'.ttf': 'file',
	'.eot': 'file'
}

/**
 * Create esbuild config with sensible defaults
 * @param {Object} options
 * @param {string} options.entryPoint - Entry point file (default: 'src/index.tsx')
 * @param {string} options.outdir - Output directory
 * @param {Object} options.define - Additional define values
 * @param {Object} options.loader - Additional/override loaders
 * @param {Object} options.alias - Module aliases
 * @param {string[]} options.nodePaths - Additional node paths
 * @param {Object} options.extra - Any additional esbuild options
 */
export function createConfig(options = {}) {
	const {
		entryPoint = 'src/index.tsx',
		outdir,
		define = {},
		loader = {},
		alias,
		nodePaths,
		extra = {}
	} = options

	const config = {
		entryPoints: [entryPoint],
		bundle: true,
		outdir,
		format: 'esm',
		platform: 'browser',
		target: ['es2021'],
		sourcemap: !isProd,
		minify: isProd,
		loader: { ...defaultLoaders, ...loader },
		assetNames: '[name]-bundle',
		entryNames: 'index',
		chunkNames: '[name]-[hash]',
		splitting: true,
		define: {
			'process.env.NODE_ENV': JSON.stringify(isProd ? 'production' : 'development'),
			...define
		},
		logLevel: 'info',
		logOverride: {
			'direct-eval': 'silent'
		},
		treeShaking: true,
		metafile: isProd,
		...extra
	}

	if (alias) config.alias = alias
	if (nodePaths) config.nodePaths = nodePaths

	return config
}

/**
 * One-shot build entry for the *illo apps: reads the app's package.json,
 * creates the config (with `__APP_VERSION__` from the package version) and runs
 * the standard pipeline (HTML stamping + manifest emission).
 *
 * @param {Object} esbuild - esbuild module
 * @param {Object} options
 * @param {string} options.projectDir - Project root directory (__dirname)
 * @param {Object} options.define - Additional define values
 * @param {Object} options.extra - Additional esbuild options (external, inject, ...)
 * @param {string} options.entryPoint - Entry point (default 'src/index.tsx')
 * @param {Function} options.onBuild - Optional extra pre-build step, runs after HTML stamping
 */
export async function buildAppEntry(esbuild, options) {
	const { projectDir, define = {}, extra, entryPoint, onBuild } = options
	const pkg = JSON.parse(readFileSync(join(projectDir, 'package.json'), 'utf-8'))

	const config = createConfig({
		entryPoint,
		outdir: `dist/assets-${pkg.version}`,
		define: {
			__APP_VERSION__: JSON.stringify(pkg.version),
			...define
		},
		extra
	})

	await buildApp(esbuild, {
		config,
		projectDir,
		onBuild: async () => {
			buildHTML(
				join(projectDir, 'src/index.html'),
				join(projectDir, 'dist/index.html'),
				pkg.version
			)
			if (onBuild) await onBuild(pkg, config)
			// Ships this app's content-type declarations to the backend; see
			// `emitCloudilloManifest`.
			await emitCloudilloManifest(esbuild, { projectDir })
		}
	})
}

/**
 * Build the app with watch mode support, compression, and cleanup
 * @param {Object} esbuild - esbuild module (passed in to avoid module resolution issues)
 * @param {Object} options
 * @param {Object} options.config - esbuild config from createConfig()
 * @param {string} options.projectDir - Project root directory (__dirname)
 * @param {Function} options.onBuild - Optional callback before build (e.g., for HTML processing)
 * @param {boolean} options.brotliOnly - Passed to compressAll (default true)
 */
export async function buildApp(esbuild, options) {
	const { config, projectDir, onBuild, brotliOnly = true } = options
	const distDir = join(projectDir, 'dist')
	config.plugins = [...(config.plugins ?? []), cleanCompressedPlugin(distDir)]

	try {
		// Run pre-build hook (typically HTML processing). Awaited: the manifest
		// emitter runs an esbuild pass of its own.
		if (onBuild) await onBuild()

		if (isWatch) {
			const context = await esbuild.context(config)
			await context.watch()
			console.log('Watching for changes...')
		} else {
			const result = await esbuild.build(config)

			if (isProd && result.metafile) {
				const analysis = await esbuild.analyzeMetafile(result.metafile, {
					verbose: false
				})
				console.log('\nBundle analysis:')
				console.log(analysis)
			}

			console.log('Build complete!')

			if (shouldCompress) {
				compressAll(distDir, { brotliOnly })
			}
		}
	} catch (error) {
		console.error('Build failed:', error)
		process.exit(1)
	}
}

// vim: ts=4
