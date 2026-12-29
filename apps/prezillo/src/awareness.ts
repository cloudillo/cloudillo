// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Awareness/presence types and helpers for Prezillo
 *
 * Used for broadcasting temporary editing states (drag/resize) to other clients
 * without creating CRDT history entries.
 */

import {
	isPresenceBox,
	isSize,
	MAX_PRESENCE_BOXES,
	type PresenceBox
} from '@cloudillo/canvas-tools'
import { presenceColor } from '@cloudillo/core'
import type { LivePresence } from '@cloudillo/crdt'
import type { Awareness } from 'y-protocols/awareness'

import { type PositionAnchor, readPeerPosition, type ViewId } from './crdt/index.js'

/** Awareness state type - y-protocols getStates() returns untyped records */
type AwarenessState = Record<string, unknown>

export interface PrezilloPresence {
	/**
	 * What goes ON THE WIRE. No colour: the viewer derives it from `idTag` via
	 * {@link presenceColor}, and the relay stamps `idTag` itself from the sender's
	 * token — so a peer cannot assert someone else's identity.
	 */
	user: {
		name: string
		/** Absent for anonymous guests. */
		idTag?: string
	}
	// Temporary editing state (not persisted to CRDT)
	editing?: {
		objectId: string
		action: 'drag' | 'resize' | 'rotate'
		x: number
		y: number
		width?: number
		height?: number
		rotation?: number
		/** Objects moving along with a dragged one, in canvas coordinates; older clients omit it */
		stacked?: PresenceBox[]
	}
	// Slide the user is on (shown on the rail thumbnails)
	view?: ViewId
	// Presentation state - broadcasted when user is presenting
	presenting?: {
		viewId: ViewId
		viewIndex: number
		step?: number // position on the slide; older clients omit it
		stepId?: string // the step of that position, which counts more than the number
		para?: number // index among the positions of that step; omitted = 0
		done?: true // the step playing at this position was finished early
		isOwner: boolean
		startedAt: number // timestamp for ordering multiple presenters
	}
	// Following state - broadcasted when user is following a presentation
	following?: {
		presenterClientId: number // Client ID of the presenter being followed
		startedAt: number
	}
	// Poll vote state - broadcasted when user votes on a poll frame
	vote?: {
		frameId: string // ObjectId of the poll frame
		viewId: string // ViewId where the vote was cast
		timestamp: number // For ordering/display purposes
	}
}

/**
 * Presenter info with client ID for tracking who to follow
 */
export interface PresenterInfo {
	clientId: number
	user: {
		name: string
		idTag?: string
	}
	viewId: ViewId
	viewIndex: number
	/** Position on the slide; undefined = unknown (older client) */
	step?: number
	/** The step of that position; undefined = none, or an older client */
	stepId?: string
	/** Index among the positions of that step */
	para?: number
	/** The step playing at this position was finished early */
	done?: true
	isOwner: boolean
	startedAt: number
}

/**
 * Set the local editing state (during drag/resize/rotate)
 */
export function setEditingState(
	live: LivePresence,
	objectId: string,
	action: 'drag' | 'resize' | 'rotate',
	x: number,
	y: number,
	width?: number,
	height?: number,
	rotation?: number,
	stacked?: PresenceBox[]
): void {
	live.publish({
		editing: {
			objectId,
			action,
			x,
			y,
			width,
			height,
			rotation,
			stacked: stacked?.slice(0, MAX_PRESENCE_BOXES)
		}
	})
}

/**
 * Clear the local editing state. Call it AFTER the commit, so peers never see the object jump back.
 */
export function clearEditingState(live: LivePresence): void {
	live.clear('editing')
}

/**
 * Awareness is peer-controlled and never runtime-validated, so an editing state that cannot be drawn
 * is dropped whole. Only the part of `stacked` that gets drawn is checked.
 */
export function isRenderableEditing(
	editing: PrezilloPresence['editing']
): editing is NonNullable<PrezilloPresence['editing']> {
	return (
		!!editing &&
		typeof editing.objectId === 'string' &&
		Number.isFinite(editing.x) &&
		Number.isFinite(editing.y) &&
		(editing.width === undefined || isSize(editing.width)) &&
		(editing.height === undefined || isSize(editing.height)) &&
		(editing.rotation === undefined || Number.isFinite(editing.rotation)) &&
		(editing.stacked === undefined ||
			(Array.isArray(editing.stacked) &&
				editing.stacked.slice(0, MAX_PRESENCE_BOXES).every(isPresenceBox)))
	)
}

/**
 * Get all remote clients' presence states (excluding local client)
 */
export function getRemotePresenceStates(awareness: Awareness): Map<number, PrezilloPresence> {
	const states = awareness.getStates()
	const localClientId = awareness.clientID
	const result = new Map<number, PrezilloPresence>()

	;(states as Map<number, AwarenessState | null>).forEach((state, clientId) => {
		if (clientId !== localClientId && state) {
			result.set(clientId, state as unknown as PrezilloPresence)
		}
	})

	return result
}

/**
 * Start presenting - broadcast current view to other clients
 */
export function setPresenting(
	awareness: Awareness,
	viewId: ViewId,
	viewIndex: number,
	isOwner: boolean
): void {
	awareness.setLocalStateField('presenting', {
		viewId,
		viewIndex,
		step: 0,
		isOwner,
		startedAt: Date.now()
	})
}

/**
 * Stop presenting
 */
export function clearPresenting(awareness: Awareness): void {
	awareness.setLocalStateField('presenting', undefined)
}

/**
 * Publish the slide the user is on (null = none, e.g. a template is selected)
 */
export function setViewPresence(awareness: Awareness, viewId: ViewId | null): void {
	awareness.setLocalStateField('view', viewId ?? undefined)
}

/** Update the slide and position while presenting; `done` = the step there was finished early */
export function updatePresentingView(
	awareness: Awareness,
	viewId: ViewId,
	viewIndex: number,
	{ position, stepId, paragraph }: PositionAnchor,
	done: boolean
): void {
	const currentState = awareness.getLocalState()
	if (currentState?.presenting) {
		awareness.setLocalStateField('presenting', {
			...currentState.presenting,
			viewId,
			viewIndex,
			step: position,
			// Always written: the spread above holds those of the previous position
			stepId,
			para: paragraph,
			done: done || undefined
		})
	}
}

/**
 * Get all active presenters, sorted by owner first, then by startedAt
 */
export function getActivePresenters(awareness: Awareness): PresenterInfo[] {
	const states = awareness.getStates()
	const presenters: PresenterInfo[] = []

	;(states as Map<number, AwarenessState | null>).forEach((state, clientId) => {
		const s = state as PrezilloPresence | null
		if (s?.presenting && s?.user) {
			// Peer-controlled: may hold anything
			const { done } = s.presenting
			presenters.push({
				clientId,
				user: s.user,
				viewId: s.presenting.viewId,
				viewIndex: s.presenting.viewIndex,
				...readPeerPosition(s.presenting),
				done: done === true ? true : undefined,
				isOwner: s.presenting.isOwner,
				startedAt: s.presenting.startedAt
			})
		}
	})

	// Sort: owners first, then by startedAt (earliest first)
	return presenters.sort((a, b) => {
		if (a.isOwner !== b.isOwner) {
			return a.isOwner ? -1 : 1
		}
		return a.startedAt - b.startedAt
	})
}

/**
 * Check if the local client is currently presenting
 */
export function isLocalPresenting(awareness: Awareness): boolean {
	const state = awareness.getLocalState()
	return !!state?.presenting
}

/**
 * Start following a presenter
 */
export function setFollowing(awareness: Awareness, presenterClientId: number): void {
	awareness.setLocalStateField('following', {
		presenterClientId,
		startedAt: Date.now()
	})
}

/**
 * Stop following
 */
export function clearFollowing(awareness: Awareness): void {
	awareness.setLocalStateField('following', undefined)
}

/**
 * Get follower count for a specific presenter (by client ID)
 * Counts users who have `following.presenterClientId` matching the presenter
 */
export function getFollowerCount(awareness: Awareness, presenterClientId: number): number {
	const states = awareness.getStates()
	let count = 0

	;(states as Map<number, AwarenessState | null>).forEach((state) => {
		const s = state as PrezilloPresence | null
		if (s?.following?.presenterClientId === presenterClientId) {
			count++
		}
	})

	return count
}

/**
 * Get total follower count for the local presenter
 * Returns 0 if not presenting
 */
export function getLocalPresenterFollowerCount(awareness: Awareness): number {
	const localState = awareness.getLocalState()
	if (!localState?.presenting) return 0

	return getFollowerCount(awareness, awareness.clientID)
}

// ============================================================================
// Poll Voting Functions
// ============================================================================

/**
 * Cast a vote on a poll frame
 */
export function setVote(awareness: Awareness, frameId: string, viewId: string): void {
	awareness.setLocalStateField('vote', {
		frameId,
		viewId,
		timestamp: Date.now()
	})
}

/**
 * Clear current vote
 */
export function clearVote(awareness: Awareness): void {
	awareness.setLocalStateField('vote', undefined)
}

/**
 * Get the local client's current vote
 */
export function getLocalVote(awareness: Awareness): { frameId: string; viewId: string } | null {
	const state = awareness.getLocalState()
	return state?.vote ?? null
}

/**
 * Get vote counts for all poll frames on a view
 */
export function getVoteCounts(awareness: Awareness, viewId: string): Map<string, number> {
	const states = awareness.getStates()
	const counts = new Map<string, number>()

	;(states as Map<number, AwarenessState | null>).forEach((state) => {
		const s = state as PrezilloPresence | null
		if (s?.vote?.viewId === viewId) {
			const frameId = s.vote.frameId
			counts.set(frameId, (counts.get(frameId) || 0) + 1)
		}
	})

	return counts
}

/**
 * Get the winning frame ID(s) for a view (may be multiple if tie)
 */
export function getWinningFrames(awareness: Awareness, viewId: string): string[] {
	const counts = getVoteCounts(awareness, viewId)
	let maxCount = 0
	let winners: string[] = []

	counts.forEach((count, frameId) => {
		if (count > maxCount) {
			maxCount = count
			winners = [frameId]
		} else if (count === maxCount && count > 0) {
			winners.push(frameId)
		}
	})

	return winners
}

/**
 * Get total number of votes across all poll frames on a view
 */
export function getTotalVotes(awareness: Awareness, viewId: string): number {
	const counts = getVoteCounts(awareness, viewId)
	let total = 0
	counts.forEach((count) => {
		total += count
	})
	return total
}

// vim: ts=4
