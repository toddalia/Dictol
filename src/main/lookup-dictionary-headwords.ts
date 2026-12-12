import { MAX_HUNSPELL_FORMS } from '../shared/hunspell'
import {
  DidxQueryService,
  type DictionaryDidxMatch,
  type EnabledDidxIndex
} from './didx-query-service'

export type ResolveBaseForms = (query: string) => Promise<string[]>

export async function lookupDictionaryHeadwords(
  indexes: readonly EnabledDidxIndex[],
  query: string,
  resolveBaseForms?: ResolveBaseForms
): Promise<{
  word: string
  normalizedWord: string
  dictionaries: Map<number, { exact: boolean; headwords?: string[] }>
} | null> {
  const service = new DidxQueryService(indexes)
  const [exact, forms] = await Promise.all([service.exact(query), resolveBaseForms?.(query) ?? []])
  const matchesByDictionary = new Map<number, { keys: Map<string, string>; hasRelated: boolean }>()

  function addMatches(matches: DictionaryDidxMatch[], related: boolean): void {
    for (const match of matches) {
      let dictionary = matchesByDictionary.get(match.dictionaryId)
      if (!dictionary) {
        dictionary = { keys: new Map(), hasRelated: false }
        matchesByDictionary.set(match.dictionaryId, dictionary)
      }
      if (dictionary.keys.has(match.normalizedKey)) continue
      dictionary.keys.set(match.normalizedKey, match.keyText)
      dictionary.hasRelated ||= related
    }
  }

  addMatches(exact, false)
  const variants = [...new Set(forms)].filter((form) => form !== query).slice(0, MAX_HUNSPELL_FORMS)
  for (const form of variants) addMatches(await service.exact(form), true)
  if (matchesByDictionary.size === 0) return null
  const exactDictionaryIds = new Set(exact.map(({ dictionaryId }) => dictionaryId))

  return {
    word: exact[0]?.keyText ?? query,
    normalizedWord: exact[0]?.normalizedKey ?? query.normalize('NFC').toLowerCase(),
    dictionaries: new Map(
      [...matchesByDictionary].map(([id, { keys, hasRelated }]) => [
        id,
        {
          exact: exactDictionaryIds.has(id),
          ...(hasRelated ? { headwords: [...keys.values()] } : {})
        }
      ])
    )
  }
}
