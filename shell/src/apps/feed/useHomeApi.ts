// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { useApi, useAuth } from '@cloudillo/react'

import { useCtx } from '../../context/index.js'

/** Stars live on the reader's home node: a community context reads them from there (`null` on home). */
export function useHomeApi() {
	const { isHome } = useCtx()
	const [auth] = useAuth()
	const { api: homeApi } = useApi(isHome ? null : (auth?.idTag ?? null))
	return { isHome, homeApi }
}

// vim: ts=4
