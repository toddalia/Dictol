import { isHunspellWord, MAX_HUNSPELL_FORMS } from '../shared/hunspell'
import {
  DidxQueryService,
  exactMatchOrdinal,
  type DidxCandidate,
  type DidxQueryOptions,
  type DictionaryDidxMatch,
  type EnabledDidxIndex
} from './didx-query-service'

export type ResolveBaseForms = (query: string) => Promise<string[]>

const FORM_BATCH_SIZE = 4

function distinctVariants(query: string, forms: string[]): string[] {
  const seen = new Set([query.normalize('NFC').toLowerCase()])
  const variants: string[] = []
  for (const form of forms) {
    const key = form.normalize('NFC').toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    variants.push(form)
    if (variants.length === MAX_HUNSPELL_FORMS) break
  }
  return variants
}

async function resolveVariants(
  query: string,
  resolveBaseForms?: ResolveBaseForms
): Promise<string[]> {
  if (!resolveBaseForms || !isHunspellWord(query)) return []
  return distinctVariants(query, await resolveBaseForms(query))
}

async function lookupBaseForms(
  service: DidxQueryService,
  query: string,
  resolveBaseForms?: ResolveBaseForms,
  options?: DidxQueryOptions
): Promise<DictionaryDidxMatch[]> {
  const variants = await resolveVariants(query, resolveBaseForms)
  const matches: DictionaryDidxMatch[] = []
  for (let i = 0; i < variants.length; i += FORM_BATCH_SIZE) {
    if (options?.signal?.aborted || options?.cancelToken?.isCancelled) return []
    const batch = variants.slice(i, i + FORM_BATCH_SIZE)
    const results = await Promise.all(batch.map((form) => service.firstExact(form, options)))
    for (const match of results) {
      if (match) matches.push(match)
    }
  }
  return matches
}

export async function searchDictionaryCandidates(
  indexes: readonly EnabledDidxIndex[],
  query: string,
  limit: number,
  resolveBaseForms?: ResolveBaseForms,
  options?: DidxQueryOptions
): Promise<DidxCandidate[]> {
  const service = new DidxQueryService(indexes)
  const related = lookupBaseForms(service, query, resolveBaseForms, options)
  return service.candidate(query, limit, options, related)
}

export type DictionaryHeadwordMatch = {
  exact: boolean
  headwords?: string[]
  groups: DictionaryDidxMatch[][]
}

export async function lookupDictionaryHeadwords(
  indexes: readonly EnabledDidxIndex[],
  query: string,
  resolveBaseForms?: ResolveBaseForms
): Promise<{
  word: string
  normalizedWord: string
  dictionaries: Map<number, DictionaryHeadwordMatch>
} | null> {
  const service = new DidxQueryService(indexes)
  const variants = await resolveVariants(query, resolveBaseForms)
  const [exact, ...related] = await service.exactBatch([query, ...variants])
  const matchesByDictionary = new Map<
    number,
    { keys: Map<bigint, DictionaryDidxMatch[]>; hasRelated: boolean }
  >()

  function addMatches(matches: DictionaryDidxMatch[], related: boolean): void {
    for (const [id, group] of Map.groupBy(matches, (match) => match.dictionaryId)) {
      let dictionary = matchesByDictionary.get(id)
      if (!dictionary) {
        dictionary = { keys: new Map(), hasRelated: false }
        matchesByDictionary.set(id, dictionary)
      }
      const ordinal = exactMatchOrdinal(group)
      if (dictionary.keys.has(ordinal)) continue
      dictionary.keys.set(ordinal, group)
      dictionary.hasRelated ||= related
    }
  }

  addMatches(exact, false)
  for (const matches of related) addMatches(matches, true)
  if (matchesByDictionary.size === 0) return null
  const exactDictionaryIds = new Set(exact.map(({ dictionaryId }) => dictionaryId))
  const hasRelated = [...matchesByDictionary.values()].some((dictionary) => dictionary.hasRelated)

  return {
    word: hasRelated ? query : (exact[0]?.keyText ?? query),
    normalizedWord: exact[0]?.normalizedKey ?? query.normalize('NFC').toLowerCase(),
    dictionaries: new Map(
      [...matchesByDictionary].map(([id, { keys, hasRelated }]) => {
        const groups = [...keys.values()]
        return [
          id,
          {
            exact: exactDictionaryIds.has(id),
            groups,
            ...(hasRelated ? { headwords: groups.map((group) => group[0].keyText) } : {})
          }
        ]
      })
    )
  }
}
