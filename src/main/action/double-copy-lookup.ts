import { clipboard } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'
import { SELECTION_EXPLANATION_MAX_WORD_LENGTH } from '../../shared/selection-explanation'
import { TRANSLATION_MAX_TEXT_LENGTH } from '../../shared/translation'
import { captureCopiedSelectionContext } from '../accessibility/selection-context'
import type { AppRuntime } from '../app-runtime'
import { createCursorAnchor, fitTranslationNearSelection } from '../lib/selection-position'
import type { CopySample, KeyDownListener } from '../selection-hook-service'

const DOUBLE_COPY_INTERVAL_MS = 300
const CLIPBOARD_WRITE_TIMEOUT_MS = 150
const CLIPBOARD_POLL_INTERVAL_MS = 15
const copyModifier = process.platform === 'darwin' ? 'Meta' : 'Control'
const WINDOWS_INJECTED_KEY = 0x10
const wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' })

export class DoubleCopyLookupAction {
  private subscriptions: Array<() => void> = []
  private suspended = false
  private copyKeyDown = false
  private first: CopySample | undefined
  private completed: CopySample | undefined
  private requestVersion = 0

  constructor(private readonly runtime: AppRuntime) {}

  setEnabled(enabled: boolean): boolean {
    const hook = this.runtime.selectionHookService
    if (!enabled) {
      this.cancel()
      for (const unsubscribe of this.subscriptions) unsubscribe()
      this.subscriptions = []
      hook.setCopySamplingEnabled(false)
      return true
    }

    if (!hook.getStatus().running || !hook.setCopySamplingEnabled(true)) {
      this.setEnabled(false)
      return false
    }
    if (!this.subscriptions.length) {
      this.subscriptions = [
        hook.onKeyDown(this.onKeyDown),
        hook.onKeyUp(this.onKeyUp),
        hook.onMouseDown(this.cancel)
      ]
    }
    return true
  }

  setSuspended(suspended: boolean): void {
    this.suspended = suspended
    if (suspended) this.cancel()
  }

  private readonly cancel = (): void => {
    this.first = undefined
    this.completed = undefined
    this.copyKeyDown = false
    this.requestVersion += 1
  }

  private readonly onKeyDown: KeyDownListener = (event) => {
    if (this.suspended || event.uniKey === copyModifier) return
    if (process.platform === 'win32' && (event.flags & WINDOWS_INJECTED_KEY) !== 0) return
    if (event.uniKey.toLowerCase() !== 'c') {
      this.cancel()
      return
    }
    if (this.copyKeyDown) return
    this.copyKeyDown = true

    const sample = event.copySample
    const first = this.first
    this.first = sample
    if (
      first &&
      sample &&
      sample.source === first.source &&
      sample.timestampMs >= first.timestampMs &&
      sample.timestampMs - first.timestampMs <= DOUBLE_COPY_INTERVAL_MS
    ) {
      this.first = undefined
      this.completed = first
    }
  }

  private readonly onKeyUp: KeyDownListener = (event) => {
    if (this.suspended || event.uniKey.toLowerCase() !== 'c') return
    if (process.platform === 'win32' && (event.flags & WINDOWS_INJECTED_KEY) !== 0) return
    this.copyKeyDown = false
    const completed = this.completed
    this.completed = undefined
    if (!completed) return

    const version = ++this.requestVersion
    const hook = this.runtime.selectionHookService
    const isCurrent = (): boolean =>
      this.requestVersion === version && hook.getCopyState()?.source === completed.source
    const anchor = createCursorAnchor()
    const translationPosition = fitTranslationNearSelection()
    void this.run(completed, isCurrent, anchor, translationPosition).catch((error: unknown) => {
      console.error('Failed to look up text copied by double press', error)
    })
  }

  private async run(
    copy: CopySample,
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

  private async readCopiedText(copy: CopySample, isCurrent: () => boolean): Promise<string> {
    const hook = this.runtime.selectionHookService
    const deadline = performance.now() + CLIPBOARD_WRITE_TIMEOUT_MS
    while (performance.now() <= deadline && isCurrent()) {
      const before = hook.getCopyState()
      if (before?.source !== copy.source) break
      if (before.sequence !== copy.sequence || process.platform === 'win32') {
        // On Windows, this read also lets an owner render a delayed clipboard format.
        const raw = await clipboard.readText()
        const after = hook.getCopyState()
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
