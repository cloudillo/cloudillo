// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** One autosave. `isCurrent` turns false when the post it belongs to was closed or replaced. */
export type SaveFn = (isCurrent: () => boolean) => Promise<void>

export interface SaveQueue {
	/** Replaces the pending save and restarts the debounce */
	schedule: (fn: SaveFn) => void
	/** Drops the pending save */
	cancel: () => void
	/** Saves everything now. False if a save failed, it timed out or the session ended. */
	flush: (timeoutMs?: number) => Promise<boolean>
	/**
	 * Waits for the running save and starts no new one, keeping the pending one for `resume`.
	 * False if the running save did not settle in time; the queue is held either way.
	 */
	hold: (timeoutMs?: number) => Promise<boolean>
	resume: () => void
	/** Starts a new session: nothing of the old one runs or blocks any more */
	reset: () => void
	/** Returns a check for "still the same session as now" */
	session: () => () => boolean
}

const TIMEOUT_MS = 10_000

/** The result of `work`, or false if it takes too long */
async function withTimeout(work: Promise<boolean>, timeoutMs: number): Promise<boolean> {
	let deadline: ReturnType<typeof setTimeout> | undefined
	const timeout = new Promise<boolean>((resolve) => {
		deadline = setTimeout(() => resolve(false), timeoutMs)
	})
	try {
		return await Promise.race([work, timeout])
	} finally {
		clearTimeout(deadline)
	}
}

/**
 * Debounced saves that run one after another: a second save waits for the first `create` and
 * then sees its draft id, instead of creating a duplicate draft.
 */
export function createSaveQueue(delay = 1000): SaveQueue {
	let pending: SaveFn | undefined
	// The last save that failed: kept in `pending` for the next flush, but not retried on a timer
	let failed: SaveFn | undefined
	let timer: ReturnType<typeof setTimeout> | undefined
	// Never rejects
	let tail: Promise<unknown> = Promise.resolve()
	let held = false
	let sessionId = 0

	function session() {
		const own = sessionId
		return () => own === sessionId
	}

	function arm() {
		clearTimeout(timer)
		if (pending && !held) timer = setTimeout(run, delay)
	}

	/** Runs what is pending when its turn comes, so a newer edit always wins */
	function run(): Promise<boolean> {
		const isCurrent = session()
		const step = tail.then(async () => {
			if (!isCurrent()) return false
			const fn = pending
			if (!fn) return true
			pending = undefined
			try {
				await fn(isCurrent)
				return true
			} catch {
				// `fn` reports its own failure
				if (isCurrent()) {
					failed = fn
					pending ??= fn
				}
				return false
			}
		})
		tail = step
		return step
	}

	async function flush(timeoutMs = TIMEOUT_MS) {
		const isCurrent = session()
		held = true
		clearTimeout(timer)
		let finished = false
		async function drain() {
			await tail
			while (pending && !finished && isCurrent()) {
				if (!(await run())) return false
			}
			return isCurrent()
		}
		try {
			return await withTimeout(drain(), timeoutMs)
		} finally {
			finished = true
			if (isCurrent()) {
				held = false
				if (pending !== failed) arm()
			}
		}
	}

	return {
		schedule(fn) {
			pending = fn
			arm()
		},
		cancel() {
			pending = undefined
			clearTimeout(timer)
		},
		flush,
		hold(timeoutMs = TIMEOUT_MS) {
			held = true
			clearTimeout(timer)
			// `tail` stays on a timeout: a retry must still queue behind a hung `create`
			return withTimeout(
				tail.then(() => true),
				timeoutMs
			)
		},
		resume() {
			held = false
			arm()
		},
		reset() {
			sessionId++
			pending = undefined
			failed = undefined
			held = false
			clearTimeout(timer)
			tail = Promise.resolve()
		},
		session
	}
}

// vim: ts=4
