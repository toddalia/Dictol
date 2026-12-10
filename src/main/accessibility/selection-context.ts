import { readAccessibleSelection } from '@dictol/accessibility-native'
import type { Point, TextSelectionData } from 'selection-hook'
import { sentenceContextAt, type OcrSelection } from '../ocr/ocr-text'

const normalizeSelection = (text: string): string => text.replace(/\r\n?/g, '\n').trim()

export function captureSelectionContext(
  selection: TextSelectionData
): Promise<OcrSelection | undefined> {
  const rangePoint =
    selection.posLevel >= 3 && selection.startTop && selection.startBottom
      ? { x: selection.startTop.x, y: (selection.startTop.y + selection.startBottom.y) / 2 }
      : undefined
  const points = [selection.mousePosEnd, selection.mousePosStart, rangePoint].filter(
    (point) => point !== undefined
  )
  return readSelectionContext(selection.text, selection.text.trim(), points, selection.programName)
}

export function captureCopiedSelectionContext(
  text: string,
  word: string
): Promise<OcrSelection | undefined> {
  return readSelectionContext(text, word, [])
}

async function readSelectionContext(
  expectedText: string,
  word: string,
  points: Point[],
  expectedProgram?: string
): Promise<OcrSelection | undefined> {
  const startedAt = performance.now()
  let failure: string | undefined = 'selection-unavailable'
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const lookup = await Promise.race([
      process.platform === 'darwin' && points.length
        ? readAccessibleSelection(points)
        : readAccessibleSelection(),
      new Promise<undefined>((resolve) => {
        timeout = setTimeout(() => resolve(undefined), 1_200)
      })
    ])
    const result = lookup?.result
    if (!result) {
      failure = lookup ? (lookup.failure ?? 'selection-unavailable') : 'timeout'
      return undefined
    }
    const { text, start, end, programName } = result
    if (
      typeof text !== 'string' ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      end > text.length ||
      typeof programName !== 'string'
    ) {
      failure = 'invalid-selection-range'
      throw new Error('无效的无障碍选区范围。')
    }
    const selectedText = text.slice(start, end)
    if (
      expectedProgram !== undefined &&
      (!expectedProgram || programName.toLowerCase() !== expectedProgram.toLowerCase())
    ) {
      failure = 'source-mismatch'
      return undefined
    }
    if (normalizeSelection(selectedText) !== normalizeSelection(expectedText)) {
      failure = 'selection-text-mismatch'
      return undefined
    }
    const trimmedSelection = selectedText.trim()
    const wordOffset = expectedProgram === undefined ? trimmedSelection.indexOf(word) : 0
    if (wordOffset < 0) {
      failure = 'selection-text-mismatch'
      return undefined
    }
    const wordStart = start + selectedText.length - selectedText.trimStart().length + wordOffset
    const wordEnd =
      wordStart + (expectedProgram === undefined ? word.length : trimmedSelection.length)
    const context = sentenceContextAt(text.replaceAll('\uFFFC', ' '), wordStart, wordEnd)
    if (!context) {
      failure = 'context-unavailable'
      return undefined
    }
    if (normalizeSelection(context.context) === normalizeSelection(expectedText)) {
      failure = 'selection-only'
      return undefined
    }
    failure = undefined
    return { word, sentence: context.sentence, context: context.context }
  } finally {
    clearTimeout(timeout)
    console.info('[Accessibility] read Selection Context', {
      found: failure === undefined,
      failure: failure ?? null,
      elapsedMs: Math.round(performance.now() - startedAt)
    })
  }
}
