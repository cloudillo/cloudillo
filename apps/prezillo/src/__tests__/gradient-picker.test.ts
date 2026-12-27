// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The gradient picker reports a stop change at once, so closing it right after loses nothing. */

import { type Gradient, GradientBar, GradientPicker } from '@cloudillo/canvas-tools'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const stop = (color: string, position: number) => ({ color, position })

let close = () => {}
afterEach(() => close())

function setup() {
	const seen: Gradient[] = []
	const Host = () => {
		const [value, setValue] = React.useState<Gradient>({
			type: 'linear',
			angle: 90,
			stops: [stop('#000000', 0), stop('#ff0000', 0.5), stop('#ffffff', 1)]
		})
		const onChange = (next: Gradient) => {
			seen.push(next)
			setValue(next)
		}
		return React.createElement(GradientPicker, { value, onChange, showPresets: false })
	}
	const host = document.body.appendChild(document.createElement('div'))
	const root = createRoot(host)
	act(() => root.render(React.createElement(Host)))
	close = () => {
		act(() => root.unmount())
		host.remove()
		close = () => {}
	}

	const bar = host.querySelector('.c-gradient-bar') as HTMLElement
	bar.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect
	const fire = (target: EventTarget, type: string, clientX: number, clientY = 0) =>
		act(() => {
			target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY }))
		})
	const middle = () => host.querySelectorAll('.c-gradient-bar-stop')[1]
	const positions = () => seen.map((g) => g.stops?.map((s) => s.position))
	return { bar, fire, middle, positions }
}

it('reports an added stop before it closes', () => {
	const { bar, fire, positions } = setup()
	fire(bar, 'click', 25)
	close()
	expect(positions()).toEqual([[0, 0.25, 0.5, 1]])
})

it('reports a stop dragged off the bar as removed', () => {
	const { fire, middle, positions } = setup()
	fire(middle(), 'mousedown', 50)
	fire(window, 'mousemove', 50, 100)
	fire(window, 'mouseup', 50, 100)
	close()
	expect(positions()).toEqual([[0, 1]])
})

it('reports a moved stop once, and a mere click not at all', () => {
	const { fire, middle, positions } = setup()
	fire(middle(), 'mousedown', 50)
	fire(window, 'mouseup', 50)
	expect(positions()).toEqual([])
	fire(middle(), 'mousedown', 50)
	fire(window, 'mousemove', 60)
	fire(window, 'mouseup', 70)
	expect(positions()).toEqual([[0, 0.7, 1]])
})

it.each([[[0]], [[0, 1]]])(
	'loads nothing from a stop colour, with stops at %j',
	async (positions) => {
		// jsdom has none, and react-dom/server makes one as it loads
		const globals = globalThis as unknown as Record<string, unknown>
		globals.MessageChannel ??= class {
			port1 = {}
			port2 = {}
		}
		const { renderToStaticMarkup } = await import('react-dom/server')
		const stops = positions.map((position) => stop('url(//evil.example/x)', position))
		const html = renderToStaticMarkup(
			React.createElement(GradientBar, { stops, onChange: () => {} })
		)
		const style = /class="c-gradient-bar" style="([^"]*)"/.exec(html)?.[1]
		expect(style).toContain('transparent')
		expect(style).not.toContain('url')
	}
)

// vim: ts=4
