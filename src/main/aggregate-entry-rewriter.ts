import type { DictionaryRecord } from '@dictol/mdict-native'
import { serialize } from 'parse5'
import type { EntryRewriteTarget } from './dictionary-entry-url'
import { rewriteDictionaryCss } from './entry-css-rewriter'
import { rewriteEntryRecords } from './entry-record-rewriter'

export type ConcatenatedEntry = {
  dictionaryId: number
  dictionaryName: string
  records: readonly DictionaryRecord[]
  markHeadwords?: boolean
  customCss?: string
}

const AGGREGATE_BODY_ID = 'dictol-aggregate'
const DICTIONARY_COLLAPSE_MARKERS =
  '<span class="dictol-dictionary-collapse-marker"><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-chevrons-up-down dictol-dictionary-collapse-marker-expanded" aria-hidden="true"><path d="m6 9 6 6 6-6"/></path></svg><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-chevron-right dictol-dictionary-collapse-marker-collapsed" aria-hidden="true"><path d="m9 18 6-6-6-6"></path></svg></span>'

export function createConcatenatedEntryDocument(
  entries: readonly ConcatenatedEntry[],
  layout: 'vertical' | 'horizontal' = 'vertical',
  options: { target?: EntryRewriteTarget } = {}
): string {
  const target = options.target ?? 'electron'
  const sections = entries
    .map((entry) => {
      const { body, rootClass, entryClass } = rewriteEntryRecords(
        entry.records,
        entry.dictionaryId,
        target,
        !!entry.markHeadwords
      )
      const html = serialize(body)
      const customCss = entry.customCss
        ? `<style data-dictionary-custom-css="${entry.dictionaryId}">${escapeStyleContent(rewriteDictionaryCss(entry.customCss, entry.dictionaryId, { inline: true, target }))}</style>`
        : ''
      return `<div id="dictol-dictionary-section-${entry.dictionaryId}" class="dictol-dictionary-section ${rootClass}" data-dictionary-id="${entry.dictionaryId}"><div class="dictol-dictionary-title" data-dictionary-id="${entry.dictionaryId}" aria-controls="dictol-dictionary-${entry.dictionaryId}" aria-expanded="true"><span class="dictol-dictionary-title-name">${escapeHtml(entry.dictionaryName)}</span>${DICTIONARY_COLLAPSE_MARKERS}</div><div id="dictol-dictionary-${entry.dictionaryId}" class="dictol-dictionary-entry ${entryClass}" data-dictionary-id="${entry.dictionaryId}">${customCss}${html}</div></div>`
    })
    .join('')

  return `<body id="${AGGREGATE_BODY_ID}" data-layout="${layout}"><div id="dictol-concatenated-entry" class="dictol-concatenated-entry">${sections}</div></body>`
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }
    return entities[character]!
  })
}

function escapeStyleContent(value: string): string {
  return value.replace(/<\/style/gi, '<\\/style')
}
