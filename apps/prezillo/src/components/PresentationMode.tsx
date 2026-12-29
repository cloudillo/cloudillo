// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * PresentationMode component - Fullscreen presentation view
 */

import { RichTextDisplay } from '@cloudillo/canvas-text'
import { createLinearGradientDef, createRadialGradientDef } from '@cloudillo/canvas-tools'
import { IcClose, IcFullscreen, IcNext, IcPrev, SvgViewEmbed } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { cameraOf, cameraTransform } from '../animation/camera'
import { autoStartAt, positionDuration } from '../animation/duration'
import type { ObjectState } from '../animation/play'
import {
	clearVote,
	getFollowerCount,
	getLocalPresenterFollowerCount,
	getLocalVote,
	getTotalVotes,
	getVoteCounts,
	getWinningFrames,
	setVote
} from '../awareness'
import type {
	DocumentObject,
	ImageObject,
	PollFrameObject,
	PositionAnchor,
	PrezilloObject,
	QrCodeObject,
	StateVarObject,
	SymbolObject,
	TextObject,
	ViewId,
	ViewNode,
	YPrezilloDocument
} from '../crdt'
import {
	anchorAt,
	buildPositions,
	createPositionDoc,
	DEFAULT_SHAPE_STYLE,
	DEFAULT_TEXT_STYLE,
	readPeerPosition,
	resolveObject,
	resolvePosition,
	resolveShapeStyle,
	resolveTextStyle
} from '../crdt'
import { buildBulletIconUrl } from '../data/bullet-icons'
import type { UsePrezilloDocumentResult } from '../hooks/usePrezilloDocument'
import { useResolvedRichText } from '../hooks/useResolvedRichText'
import { useRunAt, useSlidePlayback, useSlideSteps } from '../hooks/useSlidePlayback'
import { useViewObjects } from '../hooks/useViewObjects'
import type { BlankMode, PresentationMsg } from '../presentation-channel'
import { getExternalScreen, isSwipe, tapZone } from '../presenter'
import { buildFillProps, buildStrokeProps, calculateRotationTransform } from '../utils'
import { ArrowLine, lineEnds, Shadowed } from './arrow-markers'
import { ImageRenderer } from './ImageRenderer'
import { GradientDef } from './ObjectShape'
import { PollFrameRenderer } from './PollFrameRenderer'
import { NotesText, PresenterView, PresenterWindow, showCounter } from './PresenterWindow'
import { QRCodeRenderer } from './QRCodeRenderer'
import { StateVarRenderer } from './StateVarRenderer'
import { SymbolRenderer } from './SymbolRenderer'

export interface PresentationModeProps {
	prezillo: UsePrezilloDocumentResult
	views: ViewNode[]
	initialViewId: ViewId | null
	onExit: () => void
	ownerTag?: string
	token?: string
	/** Whether to use fullscreen mode (default: true for backward compat) */
	fullscreen?: boolean
	/** Whether following a presenter (synced mode) */
	isFollowing?: boolean
	/** Current view index from presenter (when following) */
	followingViewIndex?: number
	/** Position on that slide; undefined (older presenter) = its base layout */
	followingStep?: number
	/** The step of that position and the index among its positions; undefined = none, or 0 */
	followingStepId?: string
	followingParagraph?: number
	/** The presenter finished the step it was playing */
	followingDone?: boolean
	/** Client ID of the presenter being followed (for follower count) */
	followingPresenterClientId?: number
	/**
	 * For presenting: the show went to another slide or position, the position of its step changed
	 * by an edit, or the step playing at this position was finished early (`done`)
	 */
	onViewChange?: (viewIndex: number, viewId: ViewId, at: PositionAnchor, done: boolean) => void
	/** Source file ID for document embeds */
	sourceFileId?: string
	/** "Present with notes": presenter popup, or the notes drawer when there is none */
	withNotes?: boolean
	/** Presenter popup opened in the start click (`openPresenterWindow`), rendered via portal */
	presenterWindow?: Window | null
	/** Presentation API session (`usePresentationMode` `castSend`): the iframe shows the presenter layout */
	castSend?: ((msg: PresentationMsg) => void) | null
}

/** Fullscreen controls hide after this much inactivity */
const CONTROLS_HIDE_MS = 3000

/**
 * Simplified shape renderer for presentation mode (no interaction)
 */
function PresentationObjectShape({
	object,
	doc,
	style,
	textStyle,
	ownerTag,
	token,
	sourceFileId,
	voteCount = 0,
	totalVotes = 0,
	isWinner = false,
	hasMyVote = false,
	onPollClick,
	isFocused = false,
	userCount = 1,
	canWrite = false,
	thumbnail = false,
	imageScale = 1,
	noEmbeds = false,
	positioned = false,
	visibleLines,
	maxSize
}: {
	object: PrezilloObject
	doc: YPrezilloDocument
	style: ReturnType<typeof resolveShapeStyle>
	textStyle: ReturnType<typeof resolveTextStyle>
	ownerTag?: string
	token?: string
	sourceFileId?: string
	voteCount?: number
	totalVotes?: number
	isWinner?: boolean
	hasMyVote?: boolean
	onPollClick?: (frameId: string) => void
	isFocused?: boolean
	userCount?: number
	/** Host presentation is writable — gates embed write access */
	canWrite?: boolean
	/** Rail thumbnail: no live embeds, no links */
	thumbnail?: boolean
	/** Image variant scale (thumbnails fetch a small variant) */
	imageScale?: number
	/** Document embeds as placeholders (the receiver has no app bus) */
	noEmbeds?: boolean
	/** The slide is shown at a position: marked for `animation/play.ts`, and mounted while hidden */
	positioned?: boolean
	/** Paragraphs shown of a text; default all */
	visibleLines?: number
	/** The largest width and height the steps give the object */
	maxSize?: [number, number]
}) {
	const yText = useResolvedRichText(doc, object.id)
	// Thumbnails and the slide itself show the same object in one HTML document: ids per mount
	const mountId = `${React.useId().replace(/[^\w-]/g, '')}-${object.id}`
	// Hidden objects are not rendered in presentation mode, except those a step hides
	if (object.hidden && !positioned) return null
	const animId = positioned ? object.id : undefined
	/** For content without an element of the object's size: resizing scales the group */
	const sized = (node: React.ReactNode) =>
		positioned ? <g data-anim-shape={animId}>{node}</g> : node

	// Build SVG props using centralized utilities
	const strokeProps = buildStrokeProps(style)
	const gradientId = style.fillGradient ? `grad-${mountId}` : null
	const fillProps = buildFillProps(style, gradientId)

	// Use centralized rotation transform calculation
	const rotationTransform = calculateRotationTransform(object)
	const objectOpacity = object.opacity !== 1 ? object.opacity : undefined

	let content: React.ReactNode

	switch (object.type) {
		case 'rect': {
			content = (
				<rect
					data-anim-shape={animId}
					x={object.x}
					y={object.y}
					width={object.width}
					height={object.height}
					rx={typeof object.cornerRadius === 'number' ? object.cornerRadius : undefined}
					{...fillProps}
					{...strokeProps}
				/>
			)
			break
		}
		case 'ellipse':
			content = (
				<ellipse
					data-anim-shape={animId}
					cx={object.x + object.width / 2}
					cy={object.y + object.height / 2}
					rx={object.width / 2}
					ry={object.height / 2}
					{...fillProps}
					{...strokeProps}
				/>
			)
			break
		case 'line':
		case 'connector': {
			const [from, to] = lineEnds(object)
			content = (
				<ArrowLine
					id={`arrow-${mountId}`}
					data-anim-shape={animId}
					data-anim-marker={animId}
					from={from}
					to={to}
					startArrow={object.startArrow}
					endArrow={object.endArrow}
					{...strokeProps}
				/>
			)
			break
		}
		case 'text': {
			const textObj = object as TextObject
			const presTextContent = textObj.text || ''
			// In presentation mode, don't show empty text objects
			if (!yText && presTextContent.trim() === '') return null
			// Build bullet icon URL for custom list markers
			const presBulletIconUrl = buildBulletIconUrl(textStyle.listBullet)
			if (yText) {
				content = (
					<RichTextDisplay
						data-anim-shape={animId}
						visibleLines={visibleLines}
						x={object.x}
						y={object.y}
						width={object.width}
						height={object.height}
						yText={yText}
						baseStyle={{
							fontFamily: textStyle.fontFamily,
							fontSize: textStyle.fontSize,
							fontWeight: textStyle.fontWeight,
							fontItalic: textStyle.fontItalic,
							textDecoration: textStyle.textDecoration,
							fill: textStyle.fill,
							textAlign: textStyle.textAlign,
							verticalAlign: textStyle.verticalAlign,
							lineHeight: textStyle.lineHeight,
							letterSpacing: textStyle.letterSpacing,
							listBullet: textStyle.listBullet
						}}
						bulletIconUrl={presBulletIconUrl}
						linksClickable={!thumbnail}
					/>
				)
			} else {
				// Fallback - shouldn't happen after migration
				return null
			}
			break
		}
		case 'image': {
			const image = object as ImageObject
			const alt = image.alt?.trim()
			const picture = (
				<>
					<rect
						data-anim-shape={animId}
						x={object.x}
						y={object.y}
						width={object.width}
						height={object.height}
						{...fillProps}
						stroke="none"
					/>
					<ImageRenderer
						data-anim-shape={animId}
						object={image}
						ownerTag={ownerTag}
						token={token}
						scale={imageScale}
						maxSize={maxSize}
					/>
					<rect
						data-anim-shape={animId}
						x={object.x}
						y={object.y}
						width={object.width}
						height={object.height}
						fill="none"
						{...strokeProps}
					/>
				</>
			)
			content = alt ? (
				<g role="img" aria-label={alt}>
					{picture}
				</g>
			) : (
				picture
			)
			break
		}
		case 'document': {
			const docObj = object as DocumentObject
			content =
				thumbnail || noEmbeds ? (
					<rect
						data-anim-shape={animId}
						x={object.x}
						y={object.y}
						width={object.width}
						height={object.height}
						fill="var(--col-container-low)"
					/>
				) : (
					<SvgViewEmbed
						data-anim-shape={animId}
						x={object.x}
						y={object.y}
						width={object.width}
						height={object.height}
						fileId={docObj.fileId}
						contentType={docObj.contentType}
						sourceFileId={sourceFileId || ''}
						appId={docObj.appId}
						access={docObj.editable && canWrite ? 'write' : 'read'}
						nav={docObj.navState}
						settings={{ sizing: 'box', lastNatural: docObj.aspectRatio }}
						canInteract
						active
					/>
				)
			break
		}
		case 'qrcode':
			content = sized(
				<QRCodeRenderer
					object={object as QrCodeObject}
					bounds={{
						x: object.x,
						y: object.y,
						width: object.width,
						height: object.height
					}}
				/>
			)
			break
		case 'symbol':
			content = sized(
				<SymbolRenderer
					object={object as SymbolObject}
					style={style}
					gradientId={gradientId}
					bounds={{
						x: object.x,
						y: object.y,
						width: object.width,
						height: object.height
					}}
				/>
			)
			break
		case 'pollframe':
			content = sized(
				<PollFrameRenderer
					object={object as PollFrameObject}
					style={style}
					textStyle={textStyle}
					bounds={{
						x: object.x,
						y: object.y,
						width: object.width,
						height: object.height
					}}
					voteCount={voteCount}
					totalVotes={totalVotes}
					isWinner={isWinner}
					hasMyVote={hasMyVote}
					onClick={
						onPollClick
							? (e) => {
									e.stopPropagation()
									onPollClick(object.id)
								}
							: undefined
					}
					isInteractive={!!onPollClick}
					isFocused={isFocused}
				/>
			)
			break
		case 'statevar':
			content = (
				<StateVarRenderer
					data-anim-shape={animId}
					object={object as StateVarObject}
					textStyle={textStyle}
					bounds={{
						x: object.x,
						y: object.y,
						width: object.width,
						height: object.height
					}}
					stateValues={{ userCount }}
				/>
			)
			break
		default:
			content = (
				<rect
					data-anim-shape={animId}
					x={object.x}
					y={object.y}
					width={object.width}
					height={object.height}
					{...fillProps}
					{...strokeProps}
				/>
			)
	}

	if (style.shadow) {
		// The filter clips to its region: room for resizing and the bouncy curve's 12 % overshoot.
		// Not for a line whose points change, take its ends at all steps if that shows
		const [w, h] = maxSize?.map((size) => size * 1.12) ?? [object.width, object.height]
		const bounds = maxSize && {
			x: object.x + (object.width - w) * object.pivotX,
			y: object.y + (object.height - h) * object.pivotY,
			width: w,
			height: h
		}
		const shadowProps = { id: `shadow-${mountId}`, style, object, bounds }
		content =
			object.type === 'document' ? (
				// A filter on a live embed would repaint with it: a card behind casts the shadow
				<>
					<Shadowed {...shadowProps}>
						<rect
							data-anim-shape={animId}
							x={object.x}
							y={object.y}
							width={object.width}
							height={object.height}
							fill="var(--col-container-low)"
						/>
					</Shadowed>
					{content}
				</>
			) : (
				<Shadowed {...shadowProps}>{content}</Shadowed>
			)
	}

	// The same nesting with and without a gradient: a step can switch it, which must not remount
	content = (
		<>
			{gradientId && style.fillGradient && (
				<defs>
					<GradientDef id={gradientId} gradient={style.fillGradient} />
				</defs>
			)}
			{content}
		</>
	)

	if (positioned) {
		// Always the same groups, so that a step never remounts an embed
		return (
			<g
				data-anim-move={animId}
				opacity={objectOpacity}
				style={object.hidden ? { visibility: 'hidden' } : undefined}
			>
				<g data-anim-fx={animId}>
					<g transform={rotationTransform}>{content}</g>
				</g>
			</g>
		)
	}

	// Wrap with rotation and opacity if needed
	if (rotationTransform || objectOpacity !== undefined) {
		return (
			<g transform={rotationTransform} opacity={objectOpacity}>
				{content}
			</g>
		)
	}

	return content
}

/**
 * Pre-rendered slide component - memoized for performance
 * Each slide fetches its own objects to maintain stable identity
 */
interface PresentationSlideProps {
	view: ViewNode
	doc: YPrezilloDocument
	ownerTag?: string
	token?: string
	sourceFileId?: string
	isVisible: boolean
	/** Whether to render content (objects). False = empty placeholder for performance */
	renderContent?: boolean
	// Poll voting props
	voteCounts?: Map<string, number>
	totalVotes?: number
	winningFrames?: string[]
	myVote?: string | null
	onPollClick?: (frameId: string) => void
	focusedPollId?: string | null
	// State variable props
	userCount?: number
	canWrite?: boolean
	/** Rail thumbnail: non-interactive, aria-hidden, no live embeds or poll votes */
	thumbnail?: boolean
	/** Document embeds as placeholders (the receiver has no app bus) */
	noEmbeds?: boolean
	/** Show the slide at this position of its steps (clamped); without it, its base layout */
	position?: number
	/** Play the step when `position` goes up by one */
	animate?: boolean
	/** A change ends the step that is playing */
	finishTick?: number
}

/** Opacity of the objects that are not highlighted */
const DIMMED = 0.25

/** Thumbnail width in CSS px (`.c-slide-thumb__box` in style.css): picks the image variant */
const THUMB_W = 160

export const PresentationSlide = React.memo(function PresentationSlide({
	view,
	doc,
	ownerTag,
	token,
	sourceFileId,
	isVisible,
	renderContent = true,
	voteCounts,
	totalVotes,
	winningFrames,
	myVote,
	onPollClick,
	focusedPollId,
	userCount = 1,
	canWrite,
	thumbnail = false,
	noEmbeds,
	position,
	animate,
	finishTick
}: PresentationSlideProps) {
	// A slide may be mounted several times (rail, drag overlay, presenter view): unique id
	const instanceId = React.useId().replace(/[^\w-]/g, '')
	// Each slide fetches its own objects - this keeps the component stable
	// Only fetch when renderContent is true to avoid unnecessary work
	const steps = useSlideSteps(doc, renderContent && position !== undefined ? view.id : null)
	const index = Math.min(Math.max(0, position ?? 0), (steps?.positions.length ?? 1) - 1)
	const { steps: stepCount, stepId, paragraphs } = steps?.positions[index] ?? { steps: 0 }
	const isPositioned = steps !== null
	const shownDoc = React.useMemo(
		() => (isPositioned ? createPositionDoc(doc, view.id, stepCount) : doc),
		[doc, view.id, stepCount, isPositioned]
	)
	const viewObjects = useViewObjects(shownDoc, renderContent ? view.id : null)

	const highlighted = steps?.highlights[stepCount] ?? []
	const states = viewObjects
		// Hidden by a step: stays mounted. Hidden in the base layout and never shown: not rendered
		.filter(
			({ id, hidden }) =>
				!steps || !hidden || steps.shown.includes(id) || !resolveObject(doc, id)?.hidden
		)
		.map((object): ObjectState => {
			const stored = shownDoc.o.get(object.id)
			const isDimmed = highlighted.length > 0 && !highlighted.includes(object.id)
			return {
				object: isDimmed ? { ...object, opacity: object.opacity * DIMMED } : object,
				style: stored ? resolveShapeStyle(shownDoc, stored) : DEFAULT_SHAPE_STYLE,
				textStyle: stored ? resolveTextStyle(shownDoc, stored) : DEFAULT_TEXT_STYLE
			}
		})

	const camera = steps?.cameras[stepCount] ?? undefined
	const hasCamera = steps?.cameras.some((c) => c !== null) ?? false
	const deepestZoom = Math.max(1, ...(steps?.cameras.map((c) => c?.z ?? 1) ?? []))

	const rootRef = React.useRef<SVGSVGElement>(null)
	useSlidePlayback({
		rootRef,
		doc,
		view,
		position: steps ? index : undefined,
		stepId,
		state: { objects: new Map(states.map((state) => [state.object.id, state])), camera },
		animate,
		// Without `animate` it is a still picture: a thumbnail, an embed, the presenter's next slide
		live: isVisible && animate !== undefined,
		finishTick
	})

	const viewAspect = view.width / view.height

	// Compute gradient background
	const gradient = view.backgroundGradient
	const hasGradient = gradient && gradient.type !== 'solid' && (gradient.stops?.length ?? 0) >= 2
	const gradientId = `pres-bg-${instanceId}`

	const gradientDef = React.useMemo(() => {
		if (!hasGradient || !gradient?.stops) return null

		if (gradient.type === 'linear') {
			return {
				type: 'linear' as const,
				def: createLinearGradientDef(gradient.angle ?? 180, gradient.stops)
			}
		} else if (gradient.type === 'radial') {
			return {
				type: 'radial' as const,
				def: createRadialGradientDef(
					gradient.centerX ?? 0.5,
					gradient.centerY ?? 0.5,
					gradient.stops
				)
			}
		}
		return null
	}, [hasGradient, gradient])

	const fill = hasGradient ? `url(#${gradientId})` : view.backgroundColor || '#ffffff'

	// The camera can show the area around the slide: its background goes on there. A gradient keeps
	// its place, and its edge colours continue outwards.
	const around = hasCamera ? 50 * Math.max(view.width, view.height) : 0
	const gradientSpace = hasCamera
		? {
				gradientUnits: 'userSpaceOnUse',
				gradientTransform: `translate(${view.x} ${view.y}) scale(${view.width} ${view.height})`
			}
		: undefined
	// There a percentage would be of the whole viewport, not of the unit square
	const gradientAt = (at: string) => (hasCamera ? Number.parseFloat(at) / 100 : at)
	const background = (
		<rect
			x={view.x - around}
			y={view.y - around}
			width={view.width + 2 * around}
			height={view.height + 2 * around}
			fill={fill}
		/>
	)

	const renderObject = ({ object, style, textStyle }: ObjectState) => {
		// Poll-specific props (none on thumbnails)
		const isPollFrame = !thumbnail && object.type === 'pollframe'
		const voteCount = isPollFrame && voteCounts ? voteCounts.get(object.id) || 0 : 0
		const isWinner = isPollFrame && winningFrames ? winningFrames.includes(object.id) : false
		const hasMyVote = isPollFrame && myVote === object.id
		const isFocused = isPollFrame && focusedPollId === object.id

		return (
			<PresentationObjectShape
				key={object.id}
				object={object}
				doc={doc}
				style={style}
				textStyle={textStyle}
				ownerTag={ownerTag}
				token={token}
				sourceFileId={sourceFileId}
				voteCount={voteCount}
				totalVotes={isPollFrame ? totalVotes : undefined}
				isWinner={isWinner}
				hasMyVote={hasMyVote}
				onPollClick={isPollFrame ? onPollClick : undefined}
				isFocused={isFocused}
				userCount={userCount}
				canWrite={canWrite}
				thumbnail={thumbnail}
				imageScale={(thumbnail ? THUMB_W / view.width : 1) * deepestZoom}
				noEmbeds={noEmbeds}
				positioned={isPositioned}
				visibleLines={paragraphs?.find(({ id }) => id === object.id)?.shown}
				maxSize={steps?.maxSizes.find(([id]) => id === object.id)?.[1]}
			/>
		)
	}

	return (
		<svg
			ref={rootRef}
			viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
			aria-hidden={thumbnail || undefined}
			className={
				thumbnail
					? 'c-slide-thumb__svg'
					: `c-presentation-svg${isVisible ? '' : ' c-presentation-svg--hidden'}`
			}
			style={
				thumbnail
					? { width: '100%', pointerEvents: 'none' }
					: {
							maxWidth: `calc(100vh * ${viewAspect})`,
							maxHeight: `calc(100vw / ${viewAspect})`
						}
			}
		>
			{/* Gradient definitions */}
			{gradientDef && (
				<defs>
					{gradientDef.type === 'linear' ? (
						<linearGradient
							id={gradientId}
							{...gradientSpace}
							x1={gradientAt(gradientDef.def.x1)}
							y1={gradientAt(gradientDef.def.y1)}
							x2={gradientAt(gradientDef.def.x2)}
							y2={gradientAt(gradientDef.def.y2)}
						>
							{gradientDef.def.stops.map((stop, i) => (
								<stop key={i} offset={stop.offset} stopColor={stop.stopColor} />
							))}
						</linearGradient>
					) : (
						<radialGradient
							id={gradientId}
							{...gradientSpace}
							cx={gradientAt(gradientDef.def.cx)}
							cy={gradientAt(gradientDef.def.cy)}
							r={gradientAt(gradientDef.def.r)}
						>
							{gradientDef.def.stops.map((stop, i) => (
								<stop key={i} offset={stop.offset} stopColor={stop.stopColor} />
							))}
						</radialGradient>
					)}
				</defs>
			)}

			{isPositioned ? (
				<>
					<g
						data-anim-camera=""
						style={
							hasCamera
								? { transform: cameraTransform(view, cameraOf(view, camera)) }
								: undefined
						}
					>
						{background}
						{states
							.filter(({ object }) => !hasCamera || !object.pinned)
							.map(renderObject)}
					</g>
					{/* Pinned to the screen: in front, and not moved by the camera */}
					{hasCamera && (
						<g>{states.filter(({ object }) => object.pinned).map(renderObject)}</g>
					)}
				</>
			) : (
				<>
					{background}
					{states.map(renderObject)}
				</>
			)}
		</svg>
	)
})

/**
 * Starting index into `views` (the presented slides). Started on a skipped slide: the next
 * presented slide after it in `order` (all slides), else the first.
 */
export function initialPresentedIndex(
	order: string[],
	views: ViewNode[],
	initialViewId?: ViewId | null
): number {
	const idx = views.findIndex((v) => v.id === initialViewId)
	if (idx >= 0 || !initialViewId) return Math.max(idx, 0)
	for (const id of order.slice(order.indexOf(initialViewId) + 1)) {
		const i = views.findIndex((v) => v.id === id)
		if (i >= 0) return i
	}
	return 0
}

/** What the cast screen shows */
export interface ReceivedSlide {
	index: number
	step: number
	stepId?: string
	para?: number
	finishTick: number
}

export const FIRST_SLIDE: ReceivedSlide = { index: 0, step: 0, finishTick: 0 }

/** Next state for a `slide` message. An identical repeat means: finish the step that is playing. */
export function receiveSlide(
	prev: ReceivedSlide,
	msg: { index: number; step: number; stepId?: unknown; para?: unknown }
): ReceivedSlide {
	const { step = 0, stepId, para } = readPeerPosition(msg)
	return prev.index === msg.index &&
		prev.step === step &&
		prev.stepId === stepId &&
		prev.para === para
		? { ...prev, finishTick: prev.finishTick + 1 }
		: { index: msg.index, step, stepId, para, finishTick: prev.finishTick }
}

/** The slide on show and where it stands */
interface ShownSlide {
	id: ViewId | undefined
	index: number
	/** Undefined = the base layout: the followed presenter sends no position */
	position: number | undefined
	/** As in `PositionAnchor` */
	stepId?: string
	paragraph?: number
	/** The slide was on show before, so going one position up plays */
	animate: boolean
	/** When the step entered last stops playing (`Date.now()` time) */
	endsAt: number
	/** An automatic step may start by itself: never after going back */
	armed: boolean
	/** New for each arrival at a position; an edit that only renumbers it keeps this */
	visit: object
}

export function PresentationMode({
	prezillo,
	views,
	initialViewId,
	onExit,
	ownerTag,
	token,
	fullscreen = true,
	isFollowing,
	followingViewIndex,
	followingStep,
	followingStepId,
	followingParagraph,
	followingDone,
	followingPresenterClientId,
	onViewChange,
	sourceFileId,
	withNotes,
	presenterWindow,
	castSend
}: PresentationModeProps) {
	const { t } = useTranslation()
	const { doc, awareness } = prezillo
	const containerRef = React.useRef<HTMLDivElement>(null)
	const [coarse] = React.useState(
		() =>
			typeof window.matchMedia === 'function' &&
			window.matchMedia('(pointer: coarse)').matches
	)

	// The presenter popup until it goes away (pagehide); the audience view keeps going without it
	const [popup, setPopup] = React.useState<Window | null>(() =>
		presenterWindow && !presenterWindow.closed ? presenterWindow : null
	)
	React.useEffect(() => {
		if (!popup) return
		const gone = () => setPopup(null)
		const closePopup = () => popup.close()
		popup.addEventListener('pagehide', gone)
		window.addEventListener('pagehide', closePopup)
		return () => {
			popup.removeEventListener('pagehide', gone)
			window.removeEventListener('pagehide', closePopup)
		}
	}, [popup])

	// Notes drawer (N): open from the start when notes were asked for but no popup is there
	const [notesOpen, setNotesOpen] = React.useState(() => !!withNotes && !popup)
	// Tracked by id: a skip toggle or reorder mid-show shifts indexes under us
	const [current, setCurrent] = React.useState<ShownSlide>(() => {
		const index = initialPresentedIndex(doc.vo.toArray(), views, initialViewId)
		return {
			id: views[index]?.id,
			index,
			...(isFollowing && followingViewIndex !== undefined
				? {
						position: followingStep,
						stepId: followingStepId,
						paragraph: followingParagraph
					}
				: { position: 0 }),
			animate: false,
			endsAt: Date.now(),
			armed: true,
			visit: {}
		}
	})
	/** Raised to finish the step that is playing */
	const [finishTick, setFinishTick] = React.useState(0)
	const foundIndex = views.findIndex((v) => v.id === current.id)
	const currentIndex =
		foundIndex >= 0 ? foundIndex : Math.max(0, Math.min(current.index, views.length - 1))
	const currentView = views[currentIndex]

	const steps = useSlideSteps(doc, currentView?.id ?? null)
	const lastPosition = (steps?.positions.length ?? 1) - 1
	// Steps may come and go mid-show
	const position =
		current.position === undefined
			? undefined
			: foundIndex >= 0 && steps
				? resolvePosition(steps.positions, { ...current, position: current.position })
				: 0
	const at = anchorAt(steps?.positions ?? [], position ?? 0)

	// Current slide got skipped or deleted: adopt the neighbour and move the editor along
	React.useEffect(() => {
		const view = views[currentIndex]
		if (!view || view.id === current.id) return
		setCurrent({
			id: view.id,
			index: currentIndex,
			position: 0,
			animate: false,
			endsAt: Date.now(),
			armed: true,
			visit: {}
		})
		onViewChange?.(currentIndex, view.id, { position: 0 }, false)
	}, [views, currentIndex, current.id, onViewChange])

	// Steps of the slide were added, moved or deleted: tell the followers where the step is now
	React.useEffect(() => {
		if (isFollowing || foundIndex < 0 || position === undefined) return
		if (
			at.position === current.position &&
			at.stepId === current.stepId &&
			at.paragraph === current.paragraph
		) {
			return
		}
		setCurrent({
			...current,
			position: at.position,
			stepId: at.stepId,
			paragraph: at.paragraph
		})
		onViewChange?.(foundIndex, views[foundIndex].id, at, false)
	})

	// Started off a skipped slide: move the editor and the presenter broadcast along, once
	const startedOffRef = React.useRef(false)
	React.useEffect(() => {
		if (startedOffRef.current) return
		startedOffRef.current = true
		const view = views[currentIndex]
		if (view && view.id !== initialViewId) {
			onViewChange?.(currentIndex, view.id, { position: 0 }, false)
		}
	}, [views, currentIndex, initialViewId, onViewChange])

	// Sync with presenter when following
	const followedDoneRef = React.useRef(followingDone)
	React.useEffect(() => {
		// The presenter repeats its state every 2 s: only the change to `done` finishes
		const finished = followingDone && !followedDoneRef.current
		followedDoneRef.current = followingDone
		if (!isFollowing || followingViewIndex === undefined) return
		const isSameSlide = followingViewIndex === currentIndex
		// Also if the position changed along with it: that may still be the same step
		if (finished) setFinishTick((n) => n + 1)
		// What was received, not where it is now: that also changes by edits of the slide
		if (
			isSameSlide &&
			followingStep === current.position &&
			followingStepId === current.stepId &&
			followingParagraph === current.paragraph
		) {
			return
		}
		if (!isSameSlide) {
			// Clear vote when slide changes (poll session ends)
			if (awareness) clearVote(awareness)
			setFocusedPollId(null)
		}
		setCurrent({
			id: views[followingViewIndex]?.id,
			index: followingViewIndex,
			position: followingStep,
			stepId: followingStepId,
			paragraph: followingParagraph,
			// Already finished when it got here: land on the result
			animate: isSameSlide && !followingDone,
			endsAt: 0,
			armed: false,
			visit: {}
		})
	}, [
		isFollowing,
		followingViewIndex,
		followingStep,
		followingStepId,
		followingParagraph,
		followingDone,
		currentIndex,
		current.position,
		current.stepId,
		current.paragraph,
		awareness,
		views
	])

	/** Go to a position of a slide. `forward` = not Back: the step plays, an automatic one may follow. */
	const show = React.useCallback(
		(index: number, toPosition: number, forward: boolean) => {
			const view = views[index]
			if (!view) return
			const isSameSlide = index === currentIndex
			if (!isSameSlide) {
				// Clear vote when slide changes (poll session ends)
				if (awareness) clearVote(awareness)
				setFocusedPollId(null)
			}
			const positions = buildPositions(doc, view.id)
			const anchor = anchorAt(positions, toPosition)
			setCurrent({
				id: view.id,
				index,
				...anchor,
				animate: isSameSlide,
				endsAt:
					Date.now() +
					(forward ? positionDuration(doc, view.id, positions, toPosition) : 0),
				armed: forward,
				visit: {}
			})
			onViewChange?.(index, view.id, anchor, false)
		},
		[doc, views, currentIndex, awareness, onViewChange]
	)

	/** Next: finish the running step, else the next position, else the next slide */
	const next = React.useCallback(() => {
		if (!currentView || position === undefined) return
		// By the clock, not by the animations: with a cast session they run elsewhere
		if (Date.now() < current.endsAt) {
			setCurrent({ ...current, endsAt: Date.now() })
			setFinishTick((n) => n + 1)
			onViewChange?.(
				currentIndex,
				currentView.id,
				anchorAt(steps?.positions ?? [], position),
				true
			)
		} else if (position < lastPosition) {
			show(currentIndex, position + 1, true)
		} else {
			show(currentIndex + 1, 0, true)
		}
	}, [current, currentIndex, currentView, steps, position, lastPosition, onViewChange, show])

	/** Back: the previous position without animation, else the end of the previous slide */
	const prev = React.useCallback(() => {
		if (position === undefined) return
		if (position > 0) {
			show(currentIndex, position - 1, false)
		} else if (currentIndex > 0) {
			const { id } = views[currentIndex - 1]
			show(currentIndex - 1, buildPositions(doc, id).length - 1, false)
		}
	}, [doc, views, currentIndex, position, show])

	// Automatic steps: only the presenter's client runs their clock
	const autoAt =
		isFollowing || !currentView || !steps || position === undefined || !current.armed
			? undefined
			: autoStartAt(doc, currentView.id, steps.positions, position, current.endsAt)
	useRunAt(autoAt, () => show(currentIndex, (position ?? 0) + 1, true), current.visit)

	const [showControls, setShowControls] = React.useState(true)
	const hideTimeoutRef = React.useRef<ReturnType<typeof setTimeout>>(undefined)

	// The objects at the current position, for poll keyboard navigation
	const stepCount = position === undefined ? undefined : steps?.positions[position]?.steps
	const positionDoc = React.useMemo(
		() =>
			currentView && stepCount !== undefined
				? createPositionDoc(doc, currentView.id, stepCount)
				: doc,
		[doc, currentView?.id, stepCount]
	)
	const currentObjects = useViewObjects(positionDoc, currentView?.id || null)

	// ============================================================================
	// Poll Voting State
	// ============================================================================

	const [voteCounts, setVoteCounts] = React.useState<Map<string, number>>(new Map())
	const [totalVotes, setTotalVotes] = React.useState(0)
	const [winningFrames, setWinningFrames] = React.useState<string[]>([])
	const [myVote, setMyVote] = React.useState<string | null>(null)
	const [focusedPollId, setFocusedPollId] = React.useState<string | null>(null)
	const [userCount, setUserCount] = React.useState(1)

	// Get poll frames on current slide for keyboard navigation
	const pollFrames = React.useMemo(
		() => currentObjects.filter((obj) => obj.type === 'pollframe' && !obj.hidden),
		[currentObjects]
	)
	// By id, as a step can show another poll before it
	const focusedPollIndex = pollFrames.findIndex(({ id }) => id === focusedPollId)

	// Subscribe to awareness changes for vote updates and follower count
	React.useEffect(() => {
		if (!awareness || !currentView) return

		const updateVotes = () => {
			const viewId = currentView.id
			setVoteCounts(getVoteCounts(awareness, viewId))
			setTotalVotes(getTotalVotes(awareness, viewId))
			setWinningFrames(getWinningFrames(awareness, viewId))

			const localVote = getLocalVote(awareness)
			setMyVote(localVote?.viewId === viewId ? localVote.frameId : null)

			// Update follower count
			// If following, show the follower count for the presenter being followed
			// If presenting, show our own follower count
			if (isFollowing && followingPresenterClientId !== undefined) {
				setUserCount(getFollowerCount(awareness, followingPresenterClientId))
			} else {
				setUserCount(getLocalPresenterFollowerCount(awareness))
			}
		}

		updateVotes()
		awareness.on('change', updateVotes)
		return () => awareness.off('change', updateVotes)
	}, [awareness, currentView?.id, isFollowing, followingPresenterClientId])

	// Presentation API receiver follows the slide, the poll results and the blank screen (B/W)
	const [blank, setBlank] = React.useState<BlankMode | null>(null)
	React.useEffect(() => {
		// Sent again on `finishTick`: the receiver takes an identical repeat as "finish"
		castSend?.({
			type: 'slide',
			index: currentIndex,
			step: at.position,
			stepId: at.stepId,
			para: at.paragraph
		})
	}, [castSend, currentIndex, at.position, at.stepId, at.paragraph, finishTick])
	React.useEffect(() => {
		castSend?.({ type: 'blank', mode: blank })
	}, [castSend, blank])
	React.useEffect(() => {
		castSend?.({
			type: 'poll',
			counts: Object.fromEntries(voteCounts),
			total: totalVotes,
			winners: winningFrames
		})
	}, [castSend, voteCounts, totalVotes, winningFrames])
	const handlePointer = React.useCallback(
		(at: { x: number; y: number } | null) => castSend?.({ type: 'pointer', at }),
		[castSend]
	)

	// Handle poll click - cast or toggle vote
	const handlePollClick = React.useCallback(
		(frameId: string) => {
			if (!awareness || !currentView) return

			const currentVote = getLocalVote(awareness)
			if (currentVote?.frameId === frameId && currentVote?.viewId === currentView.id) {
				// Toggle off if clicking same frame
				clearVote(awareness)
			} else {
				// Cast new vote
				setVote(awareness, frameId, currentView.id)
			}
		},
		[awareness, currentView?.id]
	)

	// Track whether we're currently in browser fullscreen
	const [isInFullscreen, setIsInFullscreen] = React.useState(false)
	// Fullscreen asked for but refused (iOS, activation spent on the popup): use the windowed bar
	const [fsFailed, setFsFailed] = React.useState(false)
	const windowed = !fullscreen || fsFailed
	// External display found at start; the "Go fullscreen" retry targets it too
	const screenRef = React.useRef<Screen | null>(null)
	const onExitRef = React.useRef(onExit)
	onExitRef.current = onExit

	const requestFullscreen = React.useCallback((container: HTMLElement) => {
		const screen = screenRef.current
		// `screen` (Window Management API) is not in lib.dom's FullscreenOptions yet
		return container.requestFullscreen(
			screen ? ({ screen } as unknown as FullscreenOptions) : undefined
		)
	}, [])

	// Enter fullscreen on mount (only in fullscreen mode), on the external screen when found
	React.useEffect(() => {
		if (!fullscreen) return
		let cancelled = false
		let entered = false

		const enter = async () => {
			const container = containerRef.current
			if (!container?.requestFullscreen) {
				setFsFailed(true)
				return
			}
			screenRef.current = await getExternalScreen()
			if (cancelled) return
			try {
				await requestFullscreen(container)
				if (cancelled) {
					document.exitFullscreen().catch(() => {})
					return
				}
				entered = true
			} catch {
				if (!cancelled) setFsFailed(true)
			}
		}
		enter()

		// Exit presentation mode when leaving the fullscreen we entered (not the fallback's)
		const handleFullscreenChange = () => {
			if (entered && !document.fullscreenElement) onExitRef.current()
		}

		document.addEventListener('fullscreenchange', handleFullscreenChange)
		return () => {
			cancelled = true
			document.removeEventListener('fullscreenchange', handleFullscreenChange)
			if (document.fullscreenElement) {
				document.exitFullscreen().catch(() => {})
			}
		}
	}, [fullscreen, requestFullscreen])

	// Track fullscreen state changes for windowed mode's fullscreen toggle
	React.useEffect(() => {
		if (!windowed) return

		const handleFullscreenChange = () => {
			const inFS = !!document.fullscreenElement
			setIsInFullscreen(inFS)
			// If we exited fullscreen while in windowed mode, stay in windowed presentation
		}

		document.addEventListener('fullscreenchange', handleFullscreenChange)
		return () => {
			document.removeEventListener('fullscreenchange', handleFullscreenChange)
		}
	}, [windowed])

	// Toggle fullscreen from windowed mode
	const handleToggleFullscreen = React.useCallback(() => {
		const container = containerRef.current
		if (!container) return

		if (document.fullscreenElement) {
			document.exitFullscreen().catch(() => {})
		} else if (typeof container.requestFullscreen === 'function') {
			requestFullscreen(container).catch(() => {})
		}
	}, [requestFullscreen])

	// Keyboard navigation (disabled when following)
	React.useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			// When following, only allow Escape to exit
			if (isFollowing) {
				if (e.key === 'Escape') {
					e.preventDefault()
					onExit()
				}
				return
			}

			switch (e.key) {
				case 'ArrowRight':
				case 'ArrowDown':
				case 'PageDown':
					e.preventDefault()
					next()
					break
				case ' ':
					// Space: if poll focused, vote; otherwise advance
					e.preventDefault()
					if (focusedPollIndex >= 0) {
						handlePollClick(pollFrames[focusedPollIndex].id)
					} else {
						next()
					}
					break
				case 'ArrowLeft':
				case 'ArrowUp':
				case 'PageUp':
					e.preventDefault()
					prev()
					break
				case 'Home':
					e.preventDefault()
					show(0, 0, true)
					break
				case 'End':
					e.preventDefault()
					show(views.length - 1, 0, true)
					break
				case 'Escape':
					e.preventDefault()
					onExit()
					break
				case 'Tab':
					// Tab cycles through poll frames on the current slide
					if (pollFrames.length > 0) {
						e.preventDefault()
						const nextIndex = e.shiftKey
							? focusedPollIndex <= 0
								? pollFrames.length - 1
								: focusedPollIndex - 1
							: focusedPollIndex >= pollFrames.length - 1
								? 0
								: focusedPollIndex + 1
						setFocusedPollId(pollFrames[nextIndex]?.id ?? null)
					}
					break
				case 'Enter':
					// Enter casts vote on focused poll
					if (focusedPollIndex >= 0) {
						e.preventDefault()
						handlePollClick(pollFrames[focusedPollIndex].id)
					}
					break
				case 'f':
				case 'F':
					// Toggle fullscreen from windowed mode
					if (windowed && document.fullscreenEnabled) {
						e.preventDefault()
						handleToggleFullscreen()
					}
					break
				case 'b':
				case 'B':
				case 'w':
				case 'W': {
					// Blank the receiver black / white; the same key again shows the slide
					if (!castSend || e.ctrlKey || e.metaKey || e.altKey) break
					e.preventDefault()
					const mode: BlankMode = e.key === 'b' || e.key === 'B' ? 'black' : 'white'
					setBlank((cur) => (cur === mode ? null : mode))
					break
				}
				case 'n':
				case 'N':
					// Speaker notes drawer
					if (e.ctrlKey || e.metaKey || e.altKey) break
					e.preventDefault()
					setNotesOpen((open) => !open)
					break
			}
		}

		window.addEventListener('keydown', handleKeyDown)
		return () => window.removeEventListener('keydown', handleKeyDown)
	}, [
		views.length,
		onExit,
		isFollowing,
		next,
		prev,
		show,
		pollFrames,
		focusedPollIndex,
		handlePollClick,
		windowed,
		handleToggleFullscreen,
		castSend
	])

	// Show the controls; in fullscreen they hide again after CONTROLS_HIDE_MS
	const revealControls = React.useCallback(() => {
		setShowControls(true)
		if (hideTimeoutRef.current) clearTimeout(hideTimeoutRef.current)
		if (!windowed) {
			hideTimeoutRef.current = setTimeout(() => setShowControls(false), CONTROLS_HIDE_MS)
		}
	}, [windowed])

	// Auto-hide controls after inactivity (only in fullscreen); a mouse move or a tap brings them back
	React.useEffect(() => {
		revealControls()
		if (windowed) return
		window.addEventListener('mousemove', revealControls)
		window.addEventListener('pointerdown', revealControls)
		return () => {
			window.removeEventListener('mousemove', revealControls)
			window.removeEventListener('pointerdown', revealControls)
			if (hideTimeoutRef.current) clearTimeout(hideTimeoutRef.current)
		}
	}, [windowed, revealControls])

	// Touch: swipe left/right navigates; the click that follows a swipe is swallowed
	const pointerStartRef = React.useRef<{ x: number; y: number; shown: boolean } | null>(null)
	const swipedRef = React.useRef(false)
	const handlePointerDown = (e: React.PointerEvent) => {
		swipedRef.current = false
		pointerStartRef.current = { x: e.clientX, y: e.clientY, shown: showControls }
	}
	const handlePointerUp = (e: React.PointerEvent) => {
		const start = pointerStartRef.current
		if (!start || isFollowing || e.pointerType === 'mouse') return
		const dir = isSwipe(e.clientX - start.x, e.clientY - start.y)
		if (!dir) return
		swipedRef.current = true
		if (dir === 'next') next()
		else prev()
	}

	// Click to advance (disabled when following): halves, or thirds on touch (middle toggles controls)
	const handleClick = (e: React.MouseEvent) => {
		if (swipedRef.current) {
			swipedRef.current = false
			return
		}
		// When following, clicks do nothing (synced with presenter)
		if (isFollowing) return

		const rect = containerRef.current?.getBoundingClientRect()
		if (!rect) return
		const zone = tapZone(e.clientX - rect.left, rect.width, coarse)
		if (zone !== 'toggle') {
			if (zone === 'next') next()
			else prev()
		} else if (pointerStartRef.current?.shown) {
			if (hideTimeoutRef.current) clearTimeout(hideTimeoutRef.current)
			setShowControls(false)
		} else {
			revealControls()
		}
	}

	if (!currentView) return null

	const stopEvent = (e: React.SyntheticEvent) => e.stopPropagation()

	const prevLabel = position ? t('Previous step') : t('Previous slide')
	const nextLabel =
		position !== undefined && position < lastPosition ? t('Next step') : t('Next slide')
	const atStart = currentIndex <= 0 && !position
	// Not while the last step plays: Next finishes it
	const atEnd =
		currentIndex >= views.length - 1 &&
		(position ?? 0) >= lastPosition &&
		Date.now() >= current.endsAt
	const presenterProps = {
		doc,
		views,
		currentIndex,
		position: position ?? 0,
		positions: steps?.positions ?? [],
		animate: current.animate,
		finishTick,
		onNext: next,
		onPrev: prev,
		atStart,
		atEnd,
		onExit,
		ownerTag,
		token,
		sourceFileId,
		canWrite: prezillo.cloudillo.access === 'write'
	}

	const containerClass = [
		'c-presentation-container',
		windowed && 'windowed',
		!showControls && 'c-controls-hidden',
		isFollowing && 'following'
	]
		.filter(Boolean)
		.join(' ')

	return (
		<div
			ref={containerRef}
			onClick={handleClick}
			onPointerDown={handlePointerDown}
			onPointerUp={handlePointerUp}
			className={containerClass}
		>
			{castSend ? (
				<PresenterView {...presenterProps} onPointer={handlePointer} />
			) : (
				/* Render ALL slide containers (stable keys), but only populate nearby ones */
				views.map((view, index) => {
					const isCurrentSlide = index === currentIndex
					const isNearby = Math.abs(index - currentIndex) <= 1
					return (
						<PresentationSlide
							key={view.id}
							view={view}
							doc={doc}
							ownerTag={ownerTag}
							token={token}
							sourceFileId={sourceFileId}
							isVisible={isCurrentSlide}
							renderContent={isNearby}
							// Neighbours wait where Next and Back arrive: at the start, and at
							// the last position (clamped)
							position={
								isCurrentSlide || position === undefined
									? position
									: index < currentIndex
										? Number.POSITIVE_INFINITY
										: 0
							}
							animate={isCurrentSlide && current.animate}
							finishTick={isCurrentSlide ? finishTick : undefined}
							voteCounts={isCurrentSlide ? voteCounts : undefined}
							totalVotes={isCurrentSlide ? totalVotes : undefined}
							winningFrames={isCurrentSlide ? winningFrames : undefined}
							myVote={isCurrentSlide ? myVote : undefined}
							onPollClick={isCurrentSlide && awareness ? handlePollClick : undefined}
							focusedPollId={isCurrentSlide ? focusedPollId : undefined}
							userCount={userCount}
							canWrite={prezillo.cloudillo.access === 'write'}
						/>
					)
				})
			)}

			{/* Speaker notes drawer (N); a collapsed tab stays when notes were asked for */}
			{!isFollowing && !castSend && (notesOpen || (withNotes && !popup)) && (
				<div
					className={`c-presentation-notes${notesOpen ? ' open' : ''}`}
					onClick={stopEvent}
					onPointerDown={stopEvent}
					onPointerUp={stopEvent}
				>
					<button
						className="c-presentation-notes__toggle"
						onClick={() => setNotesOpen((open) => !open)}
						aria-expanded={notesOpen}
					>
						{t('Speaker notes (N)')}
					</button>
					{notesOpen && <NotesText doc={doc} viewId={currentView.id} />}
				</div>
			)}

			{popup && !isFollowing && <PresenterWindow {...presenterProps} win={popup} />}

			{/* Windowed mode (or refused fullscreen): persistent control bar */}
			{windowed && !castSend && (
				<div className="c-presentation-controls" onClick={(e) => e.stopPropagation()}>
					<button
						className="c-presentation-controls__btn"
						onClick={prev}
						disabled={isFollowing || atStart}
						title={prevLabel}
						aria-label={prevLabel}
					>
						<IcPrev />
					</button>
					<span className="c-presentation-controls__counter">
						{showCounter(
							t,
							currentIndex,
							views.length,
							steps?.positions ?? [],
							position
						)}
					</span>
					<button
						className="c-presentation-controls__btn"
						onClick={next}
						disabled={isFollowing || atEnd}
						title={nextLabel}
						aria-label={nextLabel}
					>
						<IcNext />
					</button>
					<div className="c-presentation-controls__spacer" />
					{document.fullscreenEnabled && (
						<button
							className="c-presentation-controls__btn"
							onClick={handleToggleFullscreen}
							title={isInFullscreen ? t('Exit fullscreen') : t('Fullscreen (F)')}
						>
							<IcFullscreen />
							{fsFailed && !isInFullscreen && <span>{t('Go fullscreen')}</span>}
						</button>
					)}
					<button
						className="c-presentation-controls__btn exit"
						onClick={onExit}
						title={t('Exit presentation (Esc)')}
					>
						<IcClose />
						<span>{t('Exit')}</span>
					</button>
				</div>
			)}

			{/* Fullscreen mode: overlay counter and exit button */}
			{!windowed && (
				<>
					<div className="c-presentation-counter">
						{currentIndex + 1} / {views.length}
					</div>
					<button
						onClick={(e) => {
							e.stopPropagation()
							onExit()
						}}
						className="c-presentation-exit"
						title={t('Exit presentation (Esc)')}
					>
						<IcClose />
					</button>
				</>
			)}
		</div>
	)
}

// vim: ts=4
