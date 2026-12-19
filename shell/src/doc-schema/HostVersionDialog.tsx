// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { ActionBar, Button, Checkbox, Dialog, Text, VBox } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type { SchemaChoice, SchemaDiff } from './index.js'

export interface HostVersionDialogProps {
	/** idTag of the node the document lives on */
	host: string
	/** How the host's document format compares to ours */
	diff: SchemaDiff
	/** The app cannot run the host's version unless the user trusts it there */
	needsTrust?: boolean
	/** The host's version of the app is trusted already */
	trusted?: boolean
	/** The user has settings to save decisions in (not a guest) */
	canSave?: boolean
	/** `trust`: also trust the host's version of this app; only with the `'host'` choice */
	onChoose: (choice: SchemaChoice, opts: { remember: boolean; trust: boolean }) => void
	onCancel: () => void
}

/**
 * Asks which app version opens a document whose host uses another format version.
 *
 * There is deliberately no "open with my version" choice: writing our format into the host's
 * document would break it for everyone there who is on the host's version.
 */
export function HostVersionDialog({
	host,
	diff,
	needsTrust,
	trusted,
	canSave,
	onChoose,
	onCancel
}: HostVersionDialogProps) {
	const { t } = useTranslation()
	const trustNoteId = React.useId()
	const [remember, setRemember] = React.useState(false)
	const [trust, setTrust] = React.useState(false)
	// A guest cannot trust anything
	const readOnlyOnly = needsTrust && !canSave
	const hostBlocked = needsTrust && !trust

	return (
		<Dialog
			open
			size="sm"
			title={t('Different app version')}
			description={
				diff === 'newer'
					? t('{{host}} uses a newer version of this app than yours.', { host })
					: diff === 'older'
						? t('{{host}} uses an older version of this app than yours.', { host })
						: t('{{host}} does not report which version of this app it uses.', { host })
			}
			onClose={onCancel}
			onSubmit={() => {
				if (readOnlyOnly) onChoose('read', { remember: false, trust: false })
				else if (!hostBlocked) onChoose('host', { remember, trust })
			}}
			footer={
				<ActionBar>
					<Button onClick={onCancel}>{t('Cancel')}</Button>
					{readOnlyOnly ? (
						<Button type="submit" color="primary">
							{t('Open read-only')}
						</Button>
					) : (
						<>
							<Button onClick={() => onChoose('read', { remember, trust: false })}>
								{t('Open read-only')}
							</Button>
							<Button
								type="submit"
								color="primary"
								disabled={hostBlocked}
								aria-describedby={hostBlocked ? trustNoteId : undefined}
							>
								{t("Open with {{host}}'s version", { host })}
							</Button>
						</>
					)}
				</ActionBar>
			}
		>
			{(needsTrust || canSave) && (
				<VBox gap={2}>
					{needsTrust && (
						<Text as="p" id={trustNoteId}>
							{canSave
								? t(
										"This app can only run in {{host}}'s version if you trust it.",
										{ host }
									)
								: t(
										"This app can only run in {{host}}'s version if it is trusted, which needs an account. You can open the document read-only.",
										{ host }
									)}
						</Text>
					)}
					{canSave && !trusted && (
						<Checkbox
							label={t('Trust this app from {{host}}', { host })}
							description={t(
								'It gets the same rights as your own apps, such as clipboard and location access.'
							)}
							checked={trust}
							onChange={(e) => setTrust(e.target.checked)}
						/>
					)}
					{canSave && (
						<Checkbox
							label={t('Always do this for {{host}}', { host })}
							checked={remember}
							onChange={(e) => setRemember(e.target.checked)}
						/>
					)}
				</VBox>
			)}
		</Dialog>
	)
}

// vim: ts=4
