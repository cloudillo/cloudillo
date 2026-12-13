// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type ApiClient, FetchError, type PorchEntry } from '@cloudillo/core'
import { Button, useDialog, useToast } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'

import { type CtxBase, filesPath, roomsPath } from '../routes.js'
import { RoomForm } from '../settings/room-form.js'

/**
 * Delete a room (confirm first). A room still holding files is refused with a conflict; that
 * toast offers to open them. No-op without an admin `client`.
 */
export function useDeleteRoom(
	client: ApiClient | null,
	tenant: string,
	room: PorchEntry,
	base: CtxBase,
	/** After a successful delete, before navigating away (e.g. reload the porch) */
	onDeleted?: () => void
): () => Promise<void> {
	const { t } = useTranslation()
	const navigate = useNavigate()
	const dialog = useDialog()
	const toast = useToast()

	return async function deleteRoom() {
		if (!client) return
		const confirmed = await dialog.confirm(
			t('Delete room'),
			t('Content stays but becomes readable only by {{tenant}}.', { tenant }),
			{ color: 'error', confirmLabel: t('Delete') }
		)
		if (!confirmed) return
		try {
			await client.channels.delete(room.name)
			onDeleted?.()
			navigate(roomsPath(base))
		} catch (err) {
			const fileCount =
				err instanceof FetchError && err.apiErrorCode === 'E-CORE-CONFLICT'
					? (err.details as { fileCount?: number } | undefined)?.fileCount
					: undefined
			if (fileCount === undefined) {
				console.error('Failed to delete room:', err)
				toast.error(t('Failed to delete room'))
				return
			}
			const name = room.name
			toast.error(
				t('~{{room}} still has {{count}} files. Move or delete them first.', {
					room: name,
					count: fileCount
				}),
				{
					actions: (
						<Button size="sm" onClick={() => navigate(filesPath(base, { room: name }))}>
							{t('Open files')}
						</Button>
					)
				}
			)
		}
	}
}

interface RoomSettingsTabProps {
	/** The room tenant's admin client (`useRoomsClient`) */
	client: ApiClient
	/** The admin's porch entry (carries `visibility`, `minRole`, `closed`) */
	room: PorchEntry
	base: CtxBase
	/** After a save: reload the porch */
	onChanged: () => void
}

/** The room home's Settings tab (admins only): edit the room. Delete lives in the header menu. */
export function RoomSettingsTab({ client, room, base, onChanged }: RoomSettingsTabProps) {
	const { t } = useTranslation()
	const navigate = useNavigate()
	const toast = useToast()

	return (
		<RoomForm
			key={room.name}
			client={client}
			room={room}
			onCancel={() => navigate(roomsPath(base, room.name))}
			onSaved={() => {
				toast.success(t('Room saved'))
				onChanged()
			}}
		/>
	)
}

// vim: ts=4
