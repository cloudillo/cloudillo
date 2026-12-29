// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Below the canvas: the strip of steps with the controls of the selected one, and its timing */

import { Button, IcTime, mergeClasses } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type { PrezilloObject, ViewNode } from '../crdt'
import type { UsePrezilloDocumentResult } from '../hooks/usePrezilloDocument'
import type { useStepEditing } from '../hooks/useStepEditing'
import { CameraMenu, PlayButton, StepStrip } from './StepStrip'
import { StepTimeline } from './StepTimeline'

export interface StepBarProps {
	prezillo: UsePrezilloDocumentResult
	view: ViewNode | null | undefined
	/** The objects of the slide, in canvas coordinates */
	objects: PrezilloObject[]
	stepEditing: Pick<
		ReturnType<typeof useStepEditing>,
		'steps' | 'activeStepNumber' | 'stepCamera' | 'playStep'
	>
	isReadOnly: boolean
	isMobile: boolean
	/** Of the properties sheet on phones, which the strip stays above */
	sheetHeight: string | undefined
	/** Shows the fields of the selected step's camera */
	onOpenCameraOptions: () => void
	/** null = *Slide* */
	onSelectStep: (id: string | null) => void
}

export function StepBar({
	prezillo,
	view,
	objects,
	stepEditing: { steps, activeStepNumber, stepCamera, playStep },
	isReadOnly,
	isMobile,
	sheetHeight,
	onOpenCameraOptions,
	onSelectStep
}: StepBarProps) {
	const { t } = useTranslation()
	const [timelineOpen, setTimelineOpen] = React.useState(false)
	const { activeViewId, activeStepId } = prezillo

	return (
		<>
			{/* Its bars are for a mouse and a wide window. On *Slide* it stays, so that the canvas keeps its size */}
			{timelineOpen &&
				!isMobile &&
				!isReadOnly &&
				steps.length > 0 &&
				(activeStepId ? (
					<StepTimeline prezillo={prezillo} stepId={activeStepId} onPlayStep={playStep} />
				) : (
					<section className="c-step-timeline empty" aria-label={t('Timing')}>
						{t('Select a step to see its timing')}
					</section>
				))}
			<div
				className={mergeClasses(
					'c-step-strip-slot',
					isMobile && !isReadOnly && steps.length > 0 && sheetHeight && 'raised'
				)}
				style={{ '--sheet-height': sheetHeight } as React.CSSProperties}
			>
				{activeViewId && (
					<StepStrip
						prezillo={prezillo}
						viewId={activeViewId}
						steps={steps}
						onSelectStep={onSelectStep}
						onPlayFrom={(stepId) => playStep(stepId, true)}
						readOnly={isReadOnly}
					>
						{!isReadOnly && view && (
							// On *Slide* it keeps its place
							<div style={{ visibility: activeStepId ? undefined : 'hidden' }}>
								<CameraMenu
									key={activeStepId}
									prezillo={prezillo}
									view={view}
									stepId={activeStepId ?? ''}
									stepNumber={activeStepNumber}
									camera={stepCamera}
									selection={objects.filter(({ id }) =>
										prezillo.selectedIds.has(id)
									)}
									iconOnly={isMobile}
									onOpenOptions={onOpenCameraOptions}
								/>
							</div>
						)}
						{!isMobile && !isReadOnly && (
							<Button
								variant="ghost"
								size="sm"
								icon={<IcTime />}
								pressed={timelineOpen}
								onClick={() => setTimelineOpen(!timelineOpen)}
							>
								{t('Timing')}
							</Button>
						)}
						<PlayButton
							stepNumber={activeStepNumber}
							iconOnly={isMobile}
							onPlay={() => {
								const stepId = activeStepId ?? steps[0]?.id
								if (stepId) playStep(stepId, !activeStepId)
							}}
						/>
					</StepStrip>
				)}
			</div>
		</>
	)
}

// vim: ts=4
