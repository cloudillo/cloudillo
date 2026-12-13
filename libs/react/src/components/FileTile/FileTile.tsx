// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

import { useLibTranslation } from '../../i18n.js'
import { IcCheck } from '../../icons.js'
import { FilePlaceholder, FileTypeIcon } from '../AppIcon/index.js'
import { ActionTarget, Image } from '../Image/index.js'
import { mergeClasses } from '../utils.js'

export interface FileTileProps {
	/** File name; on an `href`/`onClick` tile it is the stretched link covering the tile */
	name: React.ReactNode
	/** Secondary line (size, date, owner…) */
	meta?: React.ReactNode
	/** Preview image; without it the tile shows the FileTypeIcon for `contentType` */
	src?: string
	/** Alt text for `src` (default `""`: the name already labels the tile) */
	alt?: string
	/** MIME type for the icon fallback (`cloudillo/folder`, `image/png`, …) */
	contentType?: string
	selected?: boolean
	/** Hover-revealed tile actions (menu, checkbox); always visible on touch and focus */
	actions?: React.ReactNode
	href?: string
	onClick?: (evt: React.MouseEvent<HTMLElement>) => void
	/** Media width / height (default 1, square) */
	aspect?: number
	/** Status icons overlaid on the media, bottom-end, on a translucent pill */
	badges?: React.ReactNode
	/** Without `src`: a full-bleed FilePlaceholder (a big folder, or a sketch of the content
	 *  type) plus a small type glyph, instead of the centered type icon */
	richPlaceholder?: boolean
	className?: string
	style?: React.CSSProperties
}

/** Grid tile for a file or folder: preview (or type icon), name, meta, actions. */
export function FileTile({
	name,
	meta,
	src,
	alt = '',
	contentType,
	selected,
	actions,
	href,
	onClick,
	aspect = 1,
	badges,
	richPlaceholder,
	className,
	style
}: FileTileProps) {
	const { t } = useLibTranslation()
	return (
		<div
			className={mergeClasses('c-file-tile', selected && 'selected', className)}
			style={style}
		>
			<span
				className="c-file-tile-media"
				style={
					aspect !== 1 ? ({ '--tile-aspect': aspect } as React.CSSProperties) : undefined
				}
			>
				{src ? (
					<Image src={src} alt={alt} aspect={aspect} fit="cover" />
				) : richPlaceholder ? (
					<>
						<FilePlaceholder contentType={contentType} />
						{contentType !== 'cloudillo/folder' && (
							<FileTypeIcon
								contentType={contentType}
								size="sm"
								className="c-file-tile-glyph"
							/>
						)}
					</>
				) : (
					<FileTypeIcon contentType={contentType} size="lg" />
				)}
				{badges && <span className="c-file-tile-badges">{badges}</span>}
			</span>
			<ActionTarget
				href={href}
				onClick={onClick}
				className={mergeClasses('c-file-tile-name', (href || onClick) && 'c-surface-link')}
			>
				{name}
			</ActionTarget>
			{meta && <span className="c-file-tile-meta">{meta}</span>}
			{selected && (
				<span className="c-file-tile-check">
					<IcCheck role="img" aria-label={t('Selected')} />
				</span>
			)}
			{actions && <span className="c-file-tile-actions surface-actions">{actions}</span>}
		</div>
	)
}

// vim: ts=4
