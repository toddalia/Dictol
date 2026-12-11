export interface AccessibleText {
  text?: string
  offset?: number
  word: string
  x: number
  y: number
  width: number
  height: number
}

export interface AccessibleLookup {
  result?: AccessibleText
  failure?: string
}

export interface AccessibleSelection {
  text: string
  start: number
  end: number
  programName: string
}

export interface AccessibleSelectionLookup {
  result?: AccessibleSelection
  failure?: string
}

export type EditableSelectionFailure =
  | 'accessibility-not-authorized'
  | 'unsupported-platform'
  | 'own-process'
  | 'focus-unavailable'
  | 'read-only'
  | 'multi-selection'
  | 'empty'
  | 'too-long'
  | 'selection-unavailable'
  | 'unreadable'
  | 'focus-changed'
  | 'control-changed'
  | 'content-changed'
  | 'selection-changed'
  | 'clipboard-backup-failed'
  | 'clipboard-changed'
  | 'elevated-target'
  | 'write-failed'
  | 'session-invalid'

export type EditableSelectionReplaceStatus = 'confirmed' | 'rejected'

export interface EditableSelectionAnchor {
  x: number
  y: number
  width: number
  height: number
}

export interface EditableSelectionCapture {
  sessionId: string
  text: string
  anchor?: EditableSelectionAnchor
  programName?: string
}

export interface EditableSelectionCaptureResult {
  result?: EditableSelectionCapture
  failure?: EditableSelectionFailure
}

export interface EditableSelectionReplaceResult {
  status: EditableSelectionReplaceStatus
  failure?: EditableSelectionFailure
}

export interface CopyState {
  source: string
  sequence: number
}

export type DoubleCopyListener = (sample: CopyState) => void

/** Read the focused application's selection and bounded surrounding text. Offsets are UTF-16. */
export declare function readAccessibleSelection(
  points?: Array<{ x: number; y: number }>
): Promise<AccessibleSelectionLookup>

/** Read a word and its bounds; includeContext also returns text and its UTF-16 offset. */
export declare function readAccessibleText(
  x: number,
  y: number,
  includeContext?: boolean
): Promise<AccessibleLookup>

/** Capture the currently selected text from the active foreground window for in-place replacement. */
export declare function captureEditableSelection(): Promise<EditableSelectionCaptureResult>

/** Replace the previously captured selection via native paste after re-verifying the target window and clipboard lease. */
export declare function replaceEditableSelection(
  sessionId: string,
  translatedText: string
): Promise<EditableSelectionReplaceResult>

/** Release any retained native resources associated with a capture session. */
export declare function releaseEditableSelection(sessionId: string): Promise<void>

/** Start passive OS double-copy (Cmd+C / Ctrl+C within 300 ms) monitoring. Returns true when active. */
export declare function startDoubleCopyMonitor(listener: DoubleCopyListener): boolean

/** Stop passive OS double-copy monitoring and release hook resources. */
export declare function stopDoubleCopyMonitor(): void

/** Read the current foreground source identifier and system clipboard sequence/changeCount. */
export declare function getCopyState(): CopyState | null
