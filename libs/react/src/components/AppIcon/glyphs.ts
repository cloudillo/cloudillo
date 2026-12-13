// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { VisualShape } from '@cloudillo/types'

// Glyphs for what no app manifest owns: file types and the QR-scan menu action, on a 48 box.
// App glyphs come from `manifest.glyph` (see useAppVisuals).

export type FileTypeId = 'image' | 'video' | 'pdf' | 'folder' | 'generic'

export const BUILTIN_GLYPHS: Record<FileTypeId | 'qrscan', VisualShape[]> = {
	qrscan: [
		{
			el: 'path',
			cls: 'gs',
			d: 'M8 16v-4a4 4 0 0 1 4-4h4M32 8h4a4 4 0 0 1 4 4v4M40 32v4a4 4 0 0 1-4 4h-4M16 40h-4a4 4 0 0 1-4-4v-4'
		},
		{ el: 'rect', cls: 'gf', x: 14, y: 14, width: 9, height: 9, rx: 2 },
		{ el: 'rect', cls: 'gf', x: 25, y: 14, width: 9, height: 9, rx: 2 },
		{ el: 'rect', cls: 'gf', x: 14, y: 25, width: 9, height: 9, rx: 2 },
		{ el: 'rect', cls: 'gt', x: 17, y: 17, width: 3, height: 3, rx: 0.5 },
		{ el: 'rect', cls: 'gt', x: 28, y: 17, width: 3, height: 3, rx: 0.5 },
		{ el: 'rect', cls: 'gt', x: 17, y: 28, width: 3, height: 3, rx: 0.5 },
		{ el: 'rect', cls: 'go', x: 26, y: 26, width: 7, height: 7, rx: 1.5 }
	],
	image: [
		{ el: 'path', cls: 'gf', edge: 'fg', d: 'M12 7h16l10 10v24H12z' },
		{ el: 'path', cls: 'gd', d: 'M28 7v10h10z' },
		{ el: 'path', cls: 'gt', edge: 'tile', sw: 2, d: 'M16 37l6-8 5 5 3-3 5 6z' },
		{ el: 'circle', cls: 'go', cx: 20, cy: 21, r: 3.5 }
	],
	video: [
		{ el: 'path', cls: 'gf', edge: 'fg', d: 'M12 7h16l10 10v24H12z' },
		{ el: 'path', cls: 'gd', d: 'M28 7v10h10z' },
		{ el: 'path', cls: 'go', edge: 'node', d: 'M20 22v14l11-7z' }
	],
	pdf: [
		{ el: 'path', cls: 'gf', edge: 'fg', d: 'M12 7h16l10 10v24H12z' },
		{ el: 'path', cls: 'gd', d: 'M28 7v10h10z' },
		{ el: 'path', cls: 'gtl', d: 'M18 17h6' },
		{ el: 'rect', cls: 'go', x: 7, y: 24, width: 24, height: 11, rx: 2.5 },
		{ el: 'rect', cls: 'gt', x: 11, y: 28, width: 11, height: 3, rx: 1.5 }
	],
	folder: [
		{
			el: 'path',
			cls: 'gf',
			d: 'M7 13a3 3 0 0 1 3-3h9l4 4h15a3 3 0 0 1 3 3v20a3 3 0 0 1-3 3H10a3 3 0 0 1-3-3z'
		},
		{ el: 'path', cls: 'gtl', d: 'M7 20h34' },
		{ el: 'circle', cls: 'go', cx: 34, cy: 31, r: 3.5 }
	],
	generic: [
		{ el: 'path', cls: 'gf', edge: 'fg', d: 'M12 7h16l10 10v24H12z' },
		{ el: 'path', cls: 'gd', d: 'M28 7v10h10z' },
		{ el: 'path', cls: 'gtl', d: 'M18 25h10M18 31h6' },
		{ el: 'circle', cls: 'go', cx: 30, cy: 34, r: 3.5 }
	]
}

// vim: ts=4
