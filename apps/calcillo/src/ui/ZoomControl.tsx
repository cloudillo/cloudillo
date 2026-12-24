// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Grid zoom at the right end of the sheet-tab bar: out, the level (click resets to 100 %), in.

import { Button, IcZoomIn, IcZoomOut } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { MAX_ZOOM, MIN_ZOOM, nextZoom } from '../grid/zoom'

export function ZoomControl({ zoom, onZoom }: { zoom: number; onZoom: (zoom: number) => void }) {
	const { t } = useTranslation()
	const percent = Math.round(zoom * 100)
	// `immediate`: a quick second click must step from the new zoom, not the one before
	return (
		<div className="c-hbox" role="group" aria-label={t('Zoom')}>
			<Button
				variant="ghost"
				size="sm"
				immediate
				icon={<IcZoomOut />}
				aria-label={t('Zoom out')}
				disabled={zoom <= MIN_ZOOM}
				onClick={() => onZoom(nextZoom(zoom, -1))}
			/>
			<Button
				variant="ghost"
				size="sm"
				immediate
				className="calcillo-zoom-level"
				aria-label={t('{{percent}}% zoom, reset to 100%', { percent })}
				onClick={() => onZoom(1)}
			>
				{percent}%
			</Button>
			<Button
				variant="ghost"
				size="sm"
				immediate
				icon={<IcZoomIn />}
				aria-label={t('Zoom in')}
				disabled={zoom >= MAX_ZOOM}
				onClick={() => onZoom(nextZoom(zoom, 1))}
			/>
		</div>
	)
}

// vim: ts=4
