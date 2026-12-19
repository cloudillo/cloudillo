// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The composer around its save queue: audience changes, Close/Send/Delete and hung requests. */

import { jest } from '@jest/globals'
import type { ActionView } from '@cloudillo/types'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { atom } from 'jotai'
import * as React from 'react'
import { MemoryRouter } from 'react-router-dom'

import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

const ME = 'me.test'
const COMM = 'comm.test'

type Draft = Partial<ActionView> & { id: string }
type ApiFn = (id: string, opts?: unknown) => Promise<unknown>

const actions = {
	create: jest.fn<(action: Record<string, unknown>) => Promise<Draft>>(),
	update: jest.fn<(id: string, patch: Record<string, unknown>) => Promise<unknown>>(),
	publish: jest.fn<ApiFn>(),
	get: jest.fn<(id: string) => Promise<Draft>>(),
	cancel: jest.fn<ApiFn>(),
	delete: jest.fn<(id: string) => Promise<unknown>>()
}
const api = {
	idTag: ME,
	actions,
	settings: { get: jest.fn(async () => undefined) }
}
const auth = { idTag: ME, name: 'Me' }
const toast = { success: jest.fn(), error: jest.fn() }
const confirm = jest.fn<() => Promise<boolean>>()
const dialog = { confirm, tell: jest.fn() }

const none = () => null

await mockRealCore()
await mockCloudilloReact({
	useApi: () => ({ api }),
	useAuth: () => [auth],
	useDialog: () => dialog,
	useToast: () => toast,
	// contenteditable is not implemented in jsdom
	RichTextInput: React.forwardRef<
		HTMLTextAreaElement,
		{ value: string; onChange: (v: string) => void; actions?: React.ReactNode }
	>(function RichTextInput({ value, onChange, actions }, ref) {
		return (
			<>
				<textarea ref={ref} value={value} onChange={(e) => onChange(e.target.value)} />
				{actions}
			</>
		)
	})
})
mockI18n()
jest.unstable_mockModule('@emoji-mart/react', () => ({ default: none }))
jest.unstable_mockModule('../components/DocumentPicker/index.js', () => ({
	useDocumentPicker: () => ({ pickDocument: jest.fn() })
}))
jest.unstable_mockModule('../components/AttachmentPreview.js', () => ({
	AttachmentPreview: ({
		attachmentIds,
		onRemove
	}: {
		attachmentIds: string[]
		onRemove: (id: string) => void
	}) =>
		attachmentIds.map((id) => (
			<button key={id} type="button" onClick={() => onRemove(id)}>
				remove {id}
			</button>
		))
}))
jest.unstable_mockModule('../context/index.js', () => ({
	activeContextAtom: atom(undefined),
	contextRolesAtom: atom({}),
	useApiContext: () => ({ getClientFor: () => null })
}))
jest.unstable_mockModule('../context/hat-entry.js', () => ({ useHatEntry: () => ({}) }))
jest.unstable_mockModule('../image.js', () => ({ ImageUpload: none }))
jest.unstable_mockModule('../apps/doc-info.js', () => ({ fetchRow: async () => ({}) }))
jest.unstable_mockModule('../apps/files/utils.js', () => ({
	canManageFile: () => false,
	visibilityRank: () => 0
}))
const NO_ROOMS: never[] = []
jest.unstable_mockModule('../apps/shared/RoomPicker.js', () => ({
	RoomPicker: none,
	useEnterableRooms: () => NO_ROOMS
}))
jest.unstable_mockModule('../apps/feed/EmbeddedPostCard.js', () => ({ EmbeddedPostCard: none }))
jest.unstable_mockModule('../apps/feed/LiveDocCard.js', () => ({ LiveDocCard: none }))
jest.unstable_mockModule('../apps/feed/SchedulePicker.js', () => ({ SchedulePicker: none }))
jest.unstable_mockModule('../apps/feed/AudienceSelector.js', () => ({
	AudienceSelector: ({
		target,
		onChange
	}: {
		target: { idTag: string }
		onChange: (t: { idTag: string; kind: string }) => void
	}) => (
		<button type="button" onClick={() => onChange({ idTag: COMM, kind: 'community' })}>
			to {target.idTag}
		</button>
	)
}))

const { ComposePanel } = await import('../apps/feed/ComposePanel.js')

const onSubmit = jest.fn()

function Host({ draft }: { draft?: ActionView }) {
	const [open, setOpen] = React.useState(true)
	return (
		<ComposePanel
			open={open}
			onClose={() => setOpen(false)}
			onSubmit={onSubmit}
			draft={draft}
			audiencePicker
		/>
	)
}

async function show(draft?: Partial<ActionView>) {
	const view = render(
		<MemoryRouter>
			<Host draft={draft as ActionView | undefined} />
		</MemoryRouter>
	)
	await tick(0)
	return view
}

const tick = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms))
const editor = () => screen.getByRole<HTMLTextAreaElement>('textbox', { hidden: true })
const button = (name: string) =>
	screen.getByRole<HTMLButtonElement>('button', { name, hidden: true })
const type = (value: string) => fireEvent.change(editor(), { target: { value } })

/** `Button` runs its handler after a 200 ms press animation */
async function press(name: string) {
	fireEvent.click(button(name))
	await tick(200)
}

function deferred<T>() {
	let resolve!: (v: T) => void
	const promise = new Promise<T>((res) => {
		resolve = res
	})
	return { promise, resolve }
}

const draftOf = (over: Partial<ActionView> = {}): Partial<ActionView> => ({
	id: '@9',
	type: 'POST',
	status: 'draft',
	content: 'old text',
	visibility: 'followers',
	createdAt: '2026-01-01T00:00:00Z',
	...over
})

beforeEach(() => {
	jest.useFakeTimers()
	jest.spyOn(console, 'error').mockImplementation(() => {})
	jest.resetAllMocks()
	let nextId = 1
	api.settings.get.mockResolvedValue(undefined)
	actions.create.mockImplementation(async () => ({ id: `@${nextId++}` }))
	actions.update.mockResolvedValue({})
	actions.publish.mockResolvedValue({})
	actions.get.mockImplementation(async (id) => ({ id, status: 'draft' }) as Draft)
	actions.cancel.mockResolvedValue({})
	actions.delete.mockResolvedValue({})
	confirm.mockResolvedValue(true)
})
afterEach(() => {
	cleanup()
	jest.useRealTimers()
	jest.restoreAllMocks()
})

test('switching the audience replaces the autosaved draft', async () => {
	await show()
	type('hello')
	await tick(1000)
	expect(actions.create).toHaveBeenCalledTimes(1)
	expect(actions.create.mock.calls[0][0]).toMatchObject({ draft: true, audienceTag: undefined })

	fireEvent.click(button(`to ${ME}`))
	await press('Post')
	expect(actions.delete.mock.calls).toEqual([['@1']])
	expect(actions.create).toHaveBeenCalledTimes(2)
	expect(actions.create.mock.calls[1][0]).toMatchObject({ content: 'hello', audienceTag: COMM })
	expect(actions.create.mock.calls[1][0].draft).toBeUndefined()
	expect(actions.publish).not.toHaveBeenCalled()
	expect(onSubmit).toHaveBeenCalledTimes(1)
})

test('autosave moves the draft to the new audience once', async () => {
	await show()
	type('hello')
	await tick(1000)
	fireEvent.click(button(`to ${ME}`))
	await tick(1000)
	expect(actions.delete.mock.calls).toEqual([['@1']])
	expect(actions.create.mock.calls[1][0]).toMatchObject({ draft: true, audienceTag: COMM })
	type('hello again')
	await tick(1000)
	expect(actions.create).toHaveBeenCalledTimes(2)
	expect(actions.update.mock.calls[0][0]).toBe('@2')
})

test('a community draft opened from the home feed stays in the community', async () => {
	await show(draftOf({ audience: { idTag: COMM, name: 'Comm', type: 'community' } }))
	expect(button(`to ${COMM}`)).toBeTruthy()
	type('new text')
	await tick(1000)
	expect(actions.update).toHaveBeenCalledTimes(1)
	expect(actions.update.mock.calls[0]).toMatchObject(['@9', { content: 'new text' }])
	expect(actions.delete).not.toHaveBeenCalled()
	expect(actions.create).not.toHaveBeenCalled()
})

test('Send gives up on a hung autosave without a second post', async () => {
	actions.create.mockReturnValue(new Promise(() => {}))
	await show()
	type('hello')
	await tick(1000)
	await press('Post')
	expect(button('Close').disabled).toBe(true)
	await tick(10_000)
	expect(toast.error).toHaveBeenCalledWith('Failed to publish post')
	expect(button('Close').disabled).toBe(false)
	expect(document.activeElement).toBe(editor())
	expect(actions.create).toHaveBeenCalledTimes(1)
})

test('Send waits for a running create and publishes that draft', async () => {
	const create = deferred<Draft>()
	actions.create.mockReturnValue(create.promise)
	const { container } = await show()
	type('hello')
	await tick(1000)
	expect(container.querySelector('[inert]')).toBeNull()
	await press('Post')
	expect(container.querySelector('[inert]')?.contains(editor())).toBe(true)
	expect(actions.publish).not.toHaveBeenCalled()
	create.resolve({ id: '@1' })
	await tick(0)
	expect(actions.create).toHaveBeenCalledTimes(1)
	expect(actions.publish.mock.calls).toEqual([['@1']])
	expect(screen.queryByRole('textbox')).toBeNull()
})

test('unmounting saves the last edit', async () => {
	const { unmount } = await show()
	type('hello')
	await tick(100)
	unmount()
	await tick(0)
	expect(actions.create).toHaveBeenCalledTimes(1)
	expect(actions.create.mock.calls[0][0]).toMatchObject({ content: 'hello', draft: true })
})

test('unmounting does not stop a Send', async () => {
	const create = deferred<Draft>()
	actions.create.mockReturnValue(create.promise)
	const { unmount } = await show()
	type('hello')
	await tick(1000)
	await press('Post')
	unmount()
	create.resolve({ id: '@1' })
	await tick(0)
	expect(actions.publish.mock.calls).toEqual([['@1']])
	expect(actions.create).toHaveBeenCalledTimes(1)
})

test('emptying an opened draft is saved, attachments included', async () => {
	await show(draftOf({ subType: 'IMG', attachments: [{ contentId: 'f1' }] }))
	await tick(1000)
	expect(actions.update.mock.lastCall?.[1]).toMatchObject({ attachments: ['f1'] })
	type('')
	fireEvent.click(button('remove f1'))
	await tick(1000)
	expect(actions.update.mock.lastCall).toMatchObject(['@9', { content: '', attachments: null }])
	expect(actions.delete).not.toHaveBeenCalled()
})

test('Discard removes a first save that lands later', async () => {
	const create = deferred<Draft>()
	actions.create.mockReturnValue(create.promise)
	await show()
	type('hello')
	await tick(1000)
	await press('Close')
	await tick(10_000)
	expect(confirm).toHaveBeenCalledTimes(1)
	expect(screen.queryByRole('textbox')).toBeNull()
	expect(actions.delete).not.toHaveBeenCalled()
	create.resolve({ id: '@1' })
	await tick(0)
	expect(actions.delete.mock.calls).toEqual([['@1']])
})

test('Discard keeps the replacement of a draft saved before', async () => {
	await show()
	type('hello')
	await tick(1000)
	const create = deferred<Draft>()
	actions.create.mockReturnValue(create.promise)
	fireEvent.click(button(`to ${ME}`))
	await tick(1000)
	await press('Close')
	await tick(10_000)
	expect(screen.queryByRole('textbox')).toBeNull()
	create.resolve({ id: '@2' })
	await tick(0)
	expect(actions.delete.mock.calls).toEqual([['@1']])
})

test('Delete runs once and locks out Close and Send', async () => {
	const deleted = deferred<unknown>()
	actions.delete.mockReturnValue(deleted.promise)
	await show(draftOf())
	// All three pressed before the first handler runs: only the lock can stop the others
	fireEvent.click(button('Delete draft'))
	fireEvent.click(button('Delete draft'))
	fireEvent.click(button('Close'))
	fireEvent.click(button('Post'))
	await tick(200)
	expect(actions.delete.mock.calls).toEqual([['@9']])
	expect(button('Close').disabled).toBe(true)
	expect(button('Post').disabled).toBe(true)
	await tick(5000)
	expect(screen.queryByRole('textbox')).not.toBeNull()
	deleted.resolve({})
	await tick(0)
	expect(screen.queryByRole('textbox')).toBeNull()
	expect(actions.delete).toHaveBeenCalledTimes(1)
	expect(actions.update).not.toHaveBeenCalled()
	expect(actions.publish).not.toHaveBeenCalled()
})

// vim: ts=4
