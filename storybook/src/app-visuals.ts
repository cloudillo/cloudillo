// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The shell's manifest visuals (glyphs, placeholders), so the stories draw app icons as the shell does.
// Import for its side effect.

import { appVisualsFromManifests, setAppVisuals } from '@cloudillo/core'

import { bundledManifests, visualOnlyManifests } from '../../shell/src/bundled-manifests.js'
import { shellManifests } from '../../shell/src/shell-manifests.js'

setAppVisuals(
	appVisualsFromManifests([...shellManifests, ...bundledManifests, ...visualOnlyManifests])
)

// vim: ts=4
