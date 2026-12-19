import type { Point, WebContents } from 'electron'

export const DICTIONARY_HEADWORD_ATTRIBUTE = 'data-dictol-headword'

export function dictionaryNoteTerms(query: string, headword: string): string[] {
  return query === headword ? [query] : [query, headword]
}

export async function readDictionaryNoteLocation(
  webContents: WebContents,
  point?: Point
): Promise<{ dictionaryId?: number; headword?: string }> {
  const target = point
    ? `document.elementFromPoint(${JSON.stringify(point.x)}, ${JSON.stringify(point.y)})`
    : 'window.getSelection()?.anchorNode'
  const aggregateDictionary = 'body > #dictol-concatenated-entry > .dictol-dictionary-section'
  const headwordSection = `body > section.dictol-headword, ${aggregateDictionary} > .dictol-dictionary-entry > section.dictol-headword`
  const location: unknown = await webContents
    .executeJavaScript(
      `(() => {
      const node = ${target}
      const element = node instanceof Element ? node : node?.parentElement
      const dictionary = element?.closest(${JSON.stringify(aggregateDictionary)})
      const section = element?.closest(${JSON.stringify(headwordSection)})
      return [dictionary?.getAttribute('data-dictionary-id'), section?.getAttribute('${DICTIONARY_HEADWORD_ATTRIBUTE}')]
    })()`
    )
    .catch((error: unknown) => {
      console.warn('Failed to read the dictionary note location', error)
      return null
    })
  if (!Array.isArray(location)) return {}
  const [rawId, rawHeadword] = location
  const dictionaryId = typeof rawId === 'string' && /^[1-9]\d*$/.test(rawId) ? Number(rawId) : NaN
  return {
    dictionaryId: Number.isSafeInteger(dictionaryId) ? dictionaryId : undefined,
    headword:
      typeof rawHeadword === 'string' && rawHeadword.length <= 200
        ? rawHeadword.trim() || undefined
        : undefined
  }
}

export function matchDictionaryNoteHeadword(
  headword: string | undefined,
  allowedHeadwords: readonly string[] | undefined
): string | undefined {
  if (headword === undefined || allowedHeadwords === undefined) return undefined
  const normalized = headword.normalize('NFC').toLowerCase()
  return allowedHeadwords.find((word) => word.trim().normalize('NFC').toLowerCase() === normalized)
}
