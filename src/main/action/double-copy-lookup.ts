import {
  getCopyState,
  startDoubleCopyMonitor,
  stopDoubleCopyMonitor,
  type CopyState
} from '@dictol/accessibility-native'
import { clipboard } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'
import { SELECTION_EXPLANATION_MAX_WORD_LENGTH } from '../../shared/selection-explanation'
import { TRANSLATION_MAX_TEXT_LENGTH } from '../../shared/translation'
import { captureCopiedSelectionContext } from '../accessibility/selection-context'
import type { AppRuntime } from '../app-runtime'
import { createCursorAnchor, fitTranslationNearSelection } from '../lib/selection-position'

const CLIPBOARD_WRITE_TIMEOUT_MS = 150
const CLIPBOARD_POLL_INTERVAL_MS = 15
const wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' })

export class DoubleCopyLookupAction {
  private enabled = false
  private monitoring = false
  private suspended = false
  private requestVersion = 0
  private monitorVersion = 0

  constructor(private readonly runtime: AppRuntime) {}

  setEnabled(enabled: boolean): boolean {
    this.enabled = enabled
    return this.updateMonitor()
  }

  setSuspended(suspended: boolean): void {
    this.suspended = suspended
    if (!this.updateMonitor()) console.error('Failed to resume double-copy monitoring')
  }

  private updateMonitor(): boolean {
    this.requestVersion += 1
    if (this.monitoring) stopDoubleCopyMonitor()
    this.monitoring = false
    if (!this.enabled || this.suspended) return true

    // Reject callbacks queued by a previous native session after stop/restart.
    const sessionVersion = this.requestVersion
    this.monitoring = startDoubleCopyMonitor((sample) => {
      if (sessionVersion !== this.monitorVersion || !this.monitoring) return
      this.onDoubleCopy(sample)
    })
    this.monitorVersion = sessionVersion
    return this.monitoring
  }

  private onDoubleCopy(copy: CopyState): void {
    const version = ++this.requestVersion
    const isCurrent = (): boolean =>
      this.requestVersion === version && getCopyState()?.source === copy.source
    const anchor = createCursorAnchor()
    const translationPosition = fitTranslationNearSelection()
    void this.run(copy, isCurrent, anchor, translationPosition).catch((error: unknown) => {
      console.error('Failed to look up text copied by double press', error)
    })
  }

  private async run(
    copy: CopyState,
    isCurrent: () => boolean,
    anchor: ReturnType<typeof createCursorAnchor>,
    translationPosition: ReturnType<typeof fitTranslationNearSelection>
  ): Promise<void> {
    const text = await this.readCopiedText(copy, isCurrent)
    if (!text || !isCurrent()) return
    let word: string | undefined
    for (const part of wordSegmenter.segment(text)) {
      if (!part.isWordLike) continue
      if (word) {
        this.runtime.actions.translation.showSelection(text, translationPosition)
        return
      }
      word = part.segment
    }
    if (!word) return

    const group =
      word.length <= SELECTION_EXPLANATION_MAX_WORD_LENGTH
        ? await this.runtime.dbService!.lookupDictionaryEntryGroup(
            word,
            this.runtime.selectionDictionaryGroupId
          )
        : null
    if (!isCurrent()) return
    if (!group?.dictionaries.length) {
      this.runtime.actions.translation.showSelection(text, translationPosition)
      return
    }
    const context = captureCopiedSelectionContext(text, word).catch((error: unknown) => {
      console.error('Failed to read copied selection context', error)
      return undefined
    })
    await this.runtime.actions.explanation.lookupSelection(word, anchor, context, isCurrent, group)
  }

  private async readCopiedText(copy: CopyState, isCurrent: () => boolean): Promise<string> {
    const deadline = performance.now() + CLIPBOARD_WRITE_TIMEOUT_MS
    while (performance.now() <= deadline && isCurrent()) {
      const before = getCopyState()
      if (before?.source !== copy.source) break
      if (before.sequence !== copy.sequence || process.platform === 'win32') {
        // On Windows, this read also lets an owner render a delayed clipboard format.
        const raw = await clipboard.readText()
        const after = getCopyState()
        if (after?.source !== copy.source) break
        if (before.sequence !== copy.sequence && before.sequence === after.sequence) {
          if (raw.length > TRANSLATION_MAX_TEXT_LENGTH) return ''
          if (raw.trim()) return raw
        }
      }
      await delay(CLIPBOARD_POLL_INTERVAL_MS)
    }
    return ''
  }
}
