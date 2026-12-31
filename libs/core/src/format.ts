// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

export function formatBytes(n: number): string {
	const units = ['B', 'KB', 'MB', 'GB', 'TB']
	let i = 0
	while (n >= 1024 && i < units.length - 1) {
		n /= 1024
		i++
	}
	return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: i ? 1 : 0 }).format(n)} ${units[i]}`
}

/** Whether a file is a live document (CRDT or RTDB), not a stored blob or a folder */
export function isLiveDoc(file: { fileType?: string }): boolean {
	return file.fileType === 'CRDT' || file.fileType === 'RTDB'
}

/** A file's size as text. A live document's is a stored measurement that lags its edits, hence
 *  the "~". Undefined when the size is not known (folders, older servers). */
export function formatFileSize(file: { size?: number; fileType?: string }): string | undefined {
	if (file.size == null) return undefined
	return `${isLiveDoc(file) ? '~' : ''}${formatBytes(file.size)}`
}

// vim: ts=4
