// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { createApiClient, DEFAULT_UPLOAD_PROFILE, type FileView, getFileUrl } from '@cloudillo/core'
import { getJwtTimes } from '@cloudillo/core/jwt'
import {
	Button,
	DropZone,
	EmptyState,
	FileButton,
	FileTile,
	Grid,
	HBox,
	IcBack,
	IcDelete,
	IcDownload,
	IcFileError,
	IcFolder,
	IcUpload,
	LoadingSpinner,
	Progress,
	Text,
	useDialog,
	useToast,
	VBox
} from '@cloudillo/react'
import { useAtom } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'

import { GuestNameDialog } from '../../components/GuestNameDialog.js'
import { exchangeRefToken } from '../../context/index.js'
import { getStoredGuestName } from '../../utils/random-name.js'
import type { AppConfigState } from '../../utils.js'
import { Breadcrumbs } from '../files/components/Breadcrumbs.js'
import type { BreadcrumbItem } from '../files/hooks/useFileNavigation.js'
import { triggerDownload } from '../viewer/MediaViewer.js'
import { folderGuestNameAtom, sharedCacheRefIdAtom, sharedFolderCacheAtom } from './atoms.js'
import { BlobViewer, renderSharedApp } from './shared-app.js'
import { useInstalledToken } from './useInstalledToken.js'

interface UploadProgress {
	done: number
	total: number
}

interface SharedFolderViewProps {
	/** The shared folder (the share root). */
	rootFile: FileView
	/** Scoped guest token (folder-scope). */
	token: string
	/** Owner identity tag. */
	idTag: string
	/** Access level granted by the share. */
	accessLevel: 'read' | 'comment' | 'write'
	/** Share link ref ID (for guest token refresh on opened documents). */
	refId?: string
	appConfig: AppConfigState | undefined
	guestName?: string
}

/**
 * SharedFolderView — a dedicated guest browser for a shared directory.
 *
 * Lists the folder's children (navigating subfolders, opening files in the
 * viewer or microfrontend app), all using the folder-scoped guest token. When
 * the share grants write access, guests can upload files directly into the
 * current folder.
 *
 * The backend extends the folder-scope token to every descendant (read) and,
 * for write shares, authorizes uploads into the subtree, so the same token
 * works for listing, opening, downloading, and uploading.
 */
export function SharedFolderView({
	rootFile,
	token,
	idTag,
	accessLevel,
	refId,
	appConfig,
	guestName
}: SharedFolderViewProps) {
	const { t } = useTranslation()
	const dialog = useDialog()
	const toast = useToast()

	// Refreshable copy of the share token (proactively renewed before expiry).
	const [scopedToken, setScopedToken] = React.useState(token)
	React.useEffect(() => {
		setScopedToken(token)
	}, [token])

	// Unscoped client only for the unauthenticated ref refresh endpoint.
	const refApi = React.useMemo(() => createApiClient({ idTag }), [idTag])

	// Scoped client follows the refreshable token.
	const scopedApi = React.useMemo(
		() => createApiClient({ idTag, authToken: scopedToken }),
		[idTag, scopedToken]
	)

	// Proactively refresh the scoped token at ~80% of its lifetime.
	React.useEffect(
		function refreshScopedToken() {
			if (!refId) return
			const exp = getJwtTimes(scopedToken)?.exp ?? null
			if (!exp) return
			const remaining = exp - Date.now()
			if (remaining <= 0) return
			// Refresh at ~80% of remaining lifetime, clamped to the max safe
			// setTimeout delay (delays > 2^31-1 ms overflow and fire immediately,
			// looping refreshes). For a token longer than ~31 days this refreshes
			// after ~24.8 days then reschedules — correct, no tight loop.
			const MAX_TIMEOUT = 2_147_483_647
			const delay = Math.min(remaining * 0.8, MAX_TIMEOUT)
			const id = setTimeout(async () => {
				try {
					const res = await exchangeRefToken(refApi, refId)
					setScopedToken(res.token)
				} catch (err) {
					console.error('[SharedFolderView] token refresh failed:', err)
				}
			}, delay)
			return () => clearTimeout(id)
		},
		[refId, scopedToken, refApi]
	)

	// Install the scoped token into the ServiceWorker so it attaches it as an
	// Authorization header on header-less media requests (img/video/anchor) to
	// the owner's node — keeping the token out of URLs (?token=). `tokenReady`
	// gates token-less thumbnail rendering until the SW holds the token, so an
	// <img> never fires before the install resolves (first-paint race).
	const { ready: tokenReady, useUrlToken } = useInstalledToken(scopedToken)
	// When the SW install fails the SW can't inject the Authorization header, so
	// fall back to embedding the token in media URLs (?token=) instead of 401-ing.
	const thumbTokenParam = useUrlToken ? scopedToken : undefined

	// Read the scoped client through a ref so token refresh doesn't retrigger
	// the data effects (which would wipe the grid to a spinner).
	const scopedApiRef = React.useRef(scopedApi)
	React.useEffect(() => {
		scopedApiRef.current = scopedApi
	}, [scopedApi])

	// Folder + opened-file navigation lives in the URL (mirrors the Files app),
	// so browser back/forward and deep links work. The refId only identifies the
	// share; ?parentId= is the current folder, ?file= an opened child.
	const [searchParams, setSearchParams] = useSearchParams()
	const currentFolderId = searchParams.get('parentId') || rootFile.id
	const openFileId = searchParams.get('file')

	const [children, setChildren] = React.useState<FileView[]>([])
	const [breadcrumbs, setBreadcrumbs] = React.useState<BreadcrumbItem[]>([])
	const [loading, setLoading] = React.useState(true)
	const [error, setError] = React.useState(false)
	const [uploadProgress, setUploadProgress] = React.useState<UploadProgress | null>(null)
	const [refreshKey, setRefreshKey] = React.useState(0)
	// Metadata for a deep-linked ?file= that isn't in the current children
	// (stale link, or parentId omitted) — fetched directly so it still opens.
	const [fetchedOpenFile, setFetchedOpenFile] = React.useState<FileView | null>(null)

	// Guests browsing a folder share never hit the top-level name prompt, so
	// seed from the prop / stored name and prompt lazily when they open a
	// collaborative doc (see handleOpen + pendingAppFile dialog below). Held in
	// a global atom so it survives remounts.
	const [folderGuestName, setFolderGuestName] = useAtom(folderGuestNameAtom)
	const [pendingAppFile, setPendingAppFile] = React.useState<FileView | null>(null)

	// Per-folder listing cache (global atom) keyed by `${refId}:${folderId}`, so
	// already-seen folders show cached content instantly instead of a spinner.
	const [cache, setCache] = useAtom(sharedFolderCacheAtom)
	const [cacheRefId, setCacheRefId] = useAtom(sharedCacheRefIdAtom)
	const cacheKey = `${refId ?? ''}:${currentFolderId}`

	// Read cache through a ref so cache writes never retrigger the data effects.
	const cacheRef = React.useRef(cache)
	React.useEffect(() => {
		cacheRef.current = cache
	}, [cache])

	// Seed the guest name once when empty (atoms have no per-mount lazy init).
	React.useEffect(() => {
		if (folderGuestName === undefined) {
			const seed = guestName ?? getStoredGuestName() ?? undefined
			if (seed) setFolderGuestName(seed)
		}
	}, [folderGuestName, guestName, setFolderGuestName])

	// Wipe the cache when a different share is opened, so the first folder of the
	// new share shows a spinner and never another share's data.
	React.useEffect(
		function resetCacheOnShareSwitch() {
			if (cacheRefId !== (refId ?? null)) {
				setCache({})
				setCacheRefId(refId ?? null)
			}
		},
		[refId, cacheRefId, setCache, setCacheRefId]
	)

	const canWrite = accessLevel === 'write'
	const uploading = uploadProgress !== null

	// Load the current folder's children: show cached content immediately (no
	// spinner) when seen before, then always revalidate and rewrite the cache.
	React.useEffect(
		function loadChildren() {
			let cancelled = false
			const seeded = cacheRef.current[cacheKey]
			if (seeded) {
				setChildren(seeded.children)
				setLoading(false)
				setError(false)
			} else {
				setLoading(true)
				setError(false)
			}

			;(async function () {
				try {
					const files = await scopedApiRef.current.files.list({
						parentId: currentFolderId,
						sort: 'name',
						sortDir: 'asc'
					})
					if (cancelled) return
					// Folder-first: the server sorts by name only, so re-order
					// here to match the Files app (folders before files).
					const sorted = [...files].sort((a, b) => {
						const aFolder = (a.fileType || 'BLOB') === 'FLDR'
						const bFolder = (b.fileType || 'BLOB') === 'FLDR'
						if (aFolder !== bFolder) return aFolder ? -1 : 1
						return a.fileName.localeCompare(b.fileName)
					})
					setChildren(sorted)
					setCache((c) => ({
						...c,
						[cacheKey]: {
							children: sorted,
							breadcrumbs: c[cacheKey]?.breadcrumbs ?? []
						}
					}))
				} catch (err) {
					if (cancelled) return
					console.error('[SharedFolderView] Failed to list folder:', err)
					// Keep stale cached content if we have any; only error on first visit.
					if (!cacheRef.current[cacheKey]) setError(true)
				} finally {
					if (!cancelled) setLoading(false)
				}
			})()

			return () => {
				cancelled = true
			}
		},
		[currentFolderId, refreshKey]
	)

	// Build breadcrumbs from the share root to the current folder in one request.
	React.useEffect(
		function buildBreadcrumbs() {
			let cancelled = false
			setBreadcrumbs(cacheRef.current[cacheKey]?.breadcrumbs ?? [])

			;(async function () {
				try {
					const result = await scopedApiRef.current.files.list({
						contentId: currentFolderId,
						include: ['path']
					})
					if (cancelled) return
					const current = result[0]
					if (!current) {
						setBreadcrumbs([])
						return
					}
					const chain: BreadcrumbItem[] = [
						...(current.path ?? []).map((p) => ({ id: p.id, name: p.name })),
						{ id: current.id, name: current.fileName }
					]
					// Trim to the share root so ancestors above it are never shown.
					const rootIdx = chain.findIndex((c) => c.id === rootFile.id)
					const trimmed = rootIdx >= 0 ? chain.slice(rootIdx) : chain
					if (cancelled) return
					setBreadcrumbs(trimmed)
					setCache((c) => ({
						...c,
						[cacheKey]: {
							children: c[cacheKey]?.children ?? [],
							breadcrumbs: trimmed
						}
					}))
				} catch {
					if (!cancelled) setBreadcrumbs([])
				}
			})()

			return () => {
				cancelled = true
			}
		},
		[currentFolderId, rootFile.id]
	)

	// Deep-link fallback: when ?file= points at a file not in the current
	// children (e.g. it lives in a different folder than ?parentId), fetch its
	// metadata directly so it still opens instead of silently showing the list.
	// Depend on a boolean membership rather than the `children` array (whose
	// identity changes on every revalidation) so an out-of-folder ?file= isn't
	// re-fetched on every background refresh.
	const openInChildren = !!openFileId && children.some((f) => f.id === openFileId)

	React.useEffect(
		function fetchDeepLinkedFile() {
			let cancelled = false
			if (!openFileId || openInChildren) {
				setFetchedOpenFile(null)
				return
			}
			;(async function () {
				try {
					const result = await scopedApiRef.current.files.list({ contentId: openFileId })
					if (cancelled) return
					setFetchedOpenFile(result[0] ?? null)
				} catch (err) {
					if (cancelled) return
					console.error('[SharedFolderView] Failed to load deep-linked file:', err)
				}
			})()
			return () => {
				cancelled = true
			}
		},
		[openFileId, openInChildren]
	)

	// URL navigation helpers (react-router-dom 7 functional updater preserves
	// unrelated params).
	const navigateToFolder = React.useCallback(
		(folderId: string | null) => {
			setSearchParams((prev) => {
				const p = new URLSearchParams(prev)
				p.delete('file')
				if (folderId && folderId !== rootFile.id) p.set('parentId', folderId)
				else p.delete('parentId')
				return p
			})
		},
		[setSearchParams, rootFile.id]
	)

	const openFileInUrl = React.useCallback(
		(entryId: string) => {
			setSearchParams((prev) => {
				const p = new URLSearchParams(prev)
				p.set('file', entryId)
				return p
			})
		},
		[setSearchParams]
	)

	const closeFileInUrl = React.useCallback(() => {
		setSearchParams((prev) => {
			const p = new URLSearchParams(prev)
			p.delete('file')
			return p
		})
	}, [setSearchParams])

	async function handleUpload(files: File[]) {
		if (!canWrite || files.length === 0) return
		setUploadProgress({ done: 0, total: files.length })
		const failed: string[] = []
		try {
			for (let i = 0; i < files.length; i++) {
				const file = files[i]
				try {
					await scopedApi.files.uploadBlob(
						DEFAULT_UPLOAD_PROFILE,
						file.name,
						file,
						file.type,
						{
							parentId: currentFolderId
						}
					)
				} catch (err) {
					failed.push(file.name)
					console.error('[SharedFolderView] Upload failed:', err)
				}
				setUploadProgress({ done: i + 1, total: files.length })
			}
		} finally {
			setRefreshKey((k) => k + 1)
			setUploadProgress(null)
		}
		const succeeded = files.length - failed.length
		if (succeeded > 0) {
			toast.success(t('Uploaded {{count}} file', { count: succeeded }))
		}
		if (failed.length > 0) {
			toast.error(t('Failed to upload {{names}}', { names: failed.join(', ') }))
		}
	}

	function handleDownload(file: FileView) {
		// No ?token= — the SW injects the installed scoped token as an
		// Authorization header on this header-less anchor-download GET.
		const url = getFileUrl(idTag, file.contentId)
		if (!url) {
			toast.error(t('Download failed. Please try again.'))
			return
		}
		triggerDownload(url, file.fileName)
	}

	async function handleDelete(file: FileView) {
		if (!canWrite) return
		const isFolder = (file.fileType || 'BLOB') === 'FLDR'
		const ok = await dialog.confirm(
			isFolder ? t('Move folder to trash') : t('Move to trash'),
			isFolder
				? t('Are you sure you want to move this folder and its contents to trash?')
				: t('Are you sure you want to move "{{name}}" to trash?', { name: file.fileName }),
			{ color: 'error', confirmLabel: t('Move to trash') }
		)
		if (!ok) return
		try {
			await scopedApi.files.delete(file.id)
			setRefreshKey((k) => k + 1)
		} catch (err) {
			console.error('[SharedFolderView] Delete failed:', err)
			toast.error(t('Failed to delete "{{name}}"', { name: file.fileName }))
		}
	}

	function handleOpen(file: FileView) {
		const fileType = file.fileType || 'BLOB'
		if (fileType === 'FLDR') {
			navigateToFolder(file.id)
			return
		}
		// Collaborative docs need a guest name for awareness; prompt lazily if
		// we don't have one yet (folder shares skip the top-level prompt).
		if ((fileType === 'CRDT' || fileType === 'RTDB') && !folderGuestName) {
			setPendingAppFile(file)
			return
		}
		openFileInUrl(file.id)
	}

	// A collaborative doc was opened before we had a guest name — prompt, then
	// open it once a name is confirmed.
	if (pendingAppFile) {
		return (
			<GuestNameDialog
				open
				onConfirm={(name) => {
					setFolderGuestName(name)
					openFileInUrl(pendingAppFile.id)
					setPendingAppFile(null)
				}}
				onCancel={() => setPendingAppFile(null)}
			/>
		)
	}

	// The opened child file is derived from the URL once children are loaded.
	const openFile = openFileId
		? (children.find((f) => f.id === openFileId) ?? fetchedOpenFile)
		: null

	// Opened a child file: render the viewer / app with a back action to the listing.
	if (openFile) {
		const fileType = openFile.fileType || 'BLOB'
		const isAppDoc = fileType === 'CRDT' || fileType === 'RTDB'
		// A doc opens in its app at the share's level. A BLOB stays in the inline viewer: the
		// folder-wide token must not reach the untrusted viewer app, and the backend refuses to
		// narrow a scoped token to one file (`post_access_token`, bare-session branch).
		if (isAppDoc) {
			const appEl = renderSharedApp(openFile, {
				token: scopedToken,
				idTag,
				// The server refuses anything but reading a kept original
				access: openFile.keptFor ? 'read' : accessLevel,
				refId,
				appConfig,
				guestName: folderGuestName
			})
			return (
				<VBox fill className="h-100">
					<HBox gap={2} padding={2} align="center" autoBg>
						<Button
							onClick={() => closeFileInUrl()}
							aria-label={t('Back')}
							icon={<IcBack />}
						/>
						<Text emphasis="muted">{openFile.fileName}</Text>
					</HBox>
					<VBox fill>
						{appEl ?? (
							<EmptyState
								fill
								className="auto-bg"
								color="warning"
								icon={<IcFileError />}
								title={t('Unsupported file type')}
								description={openFile.contentType}
							/>
						)}
					</VBox>
				</VBox>
			)
		}
		// BLOB: inline viewer (image/video/PDF/download), back returns to listing
		return (
			<BlobViewer
				file={openFile}
				token={scopedToken}
				idTag={idTag}
				onBack={() => closeFileInUrl()}
			/>
		)
	}

	// Map the share-root→current chain to the Files app's Breadcrumbs shape,
	// marking the first crumb as the share root so the guest sees the share
	// icon, owner attribution, and access badge.
	const ownerName = rootFile.owner?.name || idTag
	const crumbItems: BreadcrumbItem[] = breadcrumbs.map((crumb, idx) => ({
		id: crumb.id,
		name: crumb.name,
		isShareRoot: idx === 0,
		ownerName: idx === 0 ? ownerName : undefined
	}))

	return (
		<DropZone
			className="c-panel flex-fill c-vbox g-2 p-2 h-100"
			onFilesDropped={handleUpload}
			disabled={!canWrite || uploading}
			overlay
		>
			{/* Breadcrumbs + actions */}
			<HBox gap={1} align="center">
				<Breadcrumbs
					className="flex-fill"
					items={crumbItems}
					onNavigate={(id) => navigateToFolder(id)}
					isRemoteBrowsing
					accessLevel={canWrite ? 'write' : 'read'}
				/>
				{canWrite && (
					<UploadButton onFiles={handleUpload} disabled={uploading} label={t('Upload')} />
				)}
			</HBox>

			{uploadProgress && (
				<VBox gap={1}>
					<Text emphasis="muted">
						{t('Uploading {{completed}} of {{total}}', {
							completed: uploadProgress.done,
							total: uploadProgress.total
						})}
					</Text>
					<Progress
						color="primary"
						value={
							uploadProgress.total
								? (uploadProgress.done / uploadProgress.total) * 100
								: 0
						}
					/>
				</VBox>
			)}

			{error ? (
				<EmptyState
					fill
					color="error"
					icon={<IcFileError />}
					title={t('Could not load this folder')}
					description={t('Failed to load folder contents')}
					actions={
						<Button color="primary" onClick={() => setRefreshKey((k) => k + 1)}>
							{t('Retry')}
						</Button>
					}
				/>
			) : loading ? (
				<LoadingSpinner fill size="lg" label={t('Loading folder…')} />
			) : children.length === 0 ? (
				<EmptyState
					fill
					icon={<IcFolder />}
					title={t('This folder is empty')}
					description={
						canWrite ? t('Drop files here or click Upload to add them') : undefined
					}
					actions={
						canWrite ? (
							<UploadButton
								onFiles={handleUpload}
								disabled={uploading}
								label={t('Upload')}
							/>
						) : undefined
					}
				/>
			) : (
				<Grid fixed="10rem" gap={2}>
					{children.map((file) => (
						<FolderItem
							key={file.id}
							file={file}
							idTag={idTag}
							canWrite={canWrite}
							tokenReady={tokenReady}
							tokenUrl={thumbTokenParam}
							onOpen={() => handleOpen(file)}
							onDownload={() => handleDownload(file)}
							onDelete={() => handleDelete(file)}
						/>
					))}
				</Grid>
			)}
		</DropZone>
	)
}

interface FolderItemProps {
	file: FileView
	idTag: string
	canWrite: boolean
	tokenReady: boolean
	/** Fallback token to embed in the thumbnail URL when SW header injection is unavailable. */
	tokenUrl?: string
	onOpen: () => void
	onDownload: () => void
	onDelete: () => void
}

function FolderItem({
	file,
	idTag,
	canWrite,
	tokenReady,
	tokenUrl,
	onOpen,
	onDownload,
	onDelete
}: FolderItemProps) {
	const { t } = useTranslation()
	const isImage = file.contentType.startsWith('image/')
	const fileType = file.fileType || 'BLOB'
	const isBlob = fileType === 'BLOB'
	// Normally no ?token= — the SW injects the installed scoped token on this img
	// GET. Only build the URL once the SW holds the token, so the <img> never
	// fires before the install resolves (first-paint race). When the SW install
	// failed (tokenUrl set), embed the token in the URL so the thumbnail loads.
	const thumbUrl =
		isImage && tokenReady
			? getFileUrl(
					idTag,
					file.contentId,
					'vis.tn',
					tokenUrl ? { token: tokenUrl } : undefined
				)
			: undefined

	return (
		<FileTile
			name={file.fileName}
			src={thumbUrl}
			alt={file.fileName}
			contentType={fileType === 'FLDR' ? 'cloudillo/folder' : file.contentType}
			aspect={4 / 3}
			richPlaceholder
			onClick={onOpen}
			actions={
				<>
					{isBlob && (
						<Button
							variant="ghost"
							aria-label={t('Download {{name}}', { name: file.fileName })}
							onClick={() => onDownload()}
							icon={<IcDownload />}
						/>
					)}
					{canWrite && (
						<Button
							variant="ghost"
							color="error"
							aria-label={t('Delete {{name}}', { name: file.fileName })}
							onClick={() => onDelete()}
							icon={<IcDelete />}
						/>
					)}
				</>
			}
		/>
	)
}

interface UploadButtonProps {
	onFiles: (files: File[]) => void
	disabled?: boolean
	label: string
}

function UploadButton({ onFiles, disabled, label }: UploadButtonProps) {
	return (
		<FileButton
			multiple
			color="primary"
			icon={<IcUpload />}
			disabled={disabled}
			onFiles={onFiles}
		>
			{label}
		</FileButton>
	)
}

// vim: ts=4
