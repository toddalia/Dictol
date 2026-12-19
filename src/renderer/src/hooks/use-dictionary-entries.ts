import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  type FetchQueryOptions,
  type UseQueryResult
} from '@tanstack/react-query'
import { useCallback } from 'react'

export type DictionarySearchResult = Awaited<
  ReturnType<Window['dictol']['entries']['search']>
>[number]
export type DictionaryEntryGroup = Awaited<ReturnType<Window['dictol']['entries']['lookup']>>

// Share the result between Enter and the result page mounted by that submission.
const dictionaryLookupOptions = (
  term: string,
  groupId: string | null
): FetchQueryOptions<DictionaryEntryGroup> => ({
  queryKey: ['dictionary-entries', 'lookup', term, groupId] as const,
  queryFn: () => window.dictol.entries.lookup(term, groupId),
  staleTime: 1000,
  gcTime: 1000
})

let nextDictionarySearchRequestId = 0

export function useDictionarySearch(
  prefix: string,
  limit = 50,
  groupId: string | null = null
): UseQueryResult<DictionarySearchResult[], Error> {
  const normalizedPrefix = prefix.trim()
  return useQuery({
    queryKey: ['dictionary-entries', 'prefix', normalizedPrefix, limit, groupId],
    queryFn: ({ signal }) => {
      const requestId = `search-${++nextDictionarySearchRequestId}`
      const onAbort = (): void => {
        window.dictol.entries.cancelSearch(requestId)
      }
      if (signal.aborted) {
        onAbort()
        return Promise.resolve([])
      }
      signal.addEventListener('abort', onAbort, { once: true })
      return window.dictol.entries
        .search(normalizedPrefix, limit, groupId, requestId)
        .finally(() => {
          signal.removeEventListener('abort', onAbort)
        })
    },
    enabled: normalizedPrefix.length > 0,
    placeholderData: (previous, previousQuery) =>
      normalizedPrefix && previousQuery?.queryKey[4] === groupId ? previous : undefined,
    staleTime: 0,
    gcTime: 0
  })
}

export function useDictionaryLookup(
  term: string | undefined,
  groupId: string | null = null
): UseQueryResult<DictionaryEntryGroup, Error> {
  const normalizedTerm = term?.trim() ?? ''
  return useQuery({
    ...dictionaryLookupOptions(normalizedTerm, groupId),
    enabled: normalizedTerm.length > 0,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false
  })
}

export function useResolveDictionarySearchSubmission(): (
  term: string,
  groupId: string | null,
  firstCandidate?: string
) => Promise<string> {
  const queryClient = useQueryClient()
  return useCallback(
    async (term, groupId, firstCandidate) => {
      const result = await queryClient
        .fetchQuery(dictionaryLookupOptions(term, groupId))
        .catch((error: unknown) => {
          console.error('Failed to check the submitted term for related forms', error)
          return null
        })

      if (result?.dictionaries.length) return term
      if (firstCandidate) return firstCandidate
      const [first] = await window.dictol.entries.search(term, 1, groupId)
      return first?.word ?? term
    },
    [queryClient]
  )
}

export function useDictionarySearchGroups(): UseQueryResult<
  Awaited<ReturnType<Window['dictol']['entries']['listGroups']>>,
  Error
> {
  return useQuery({
    queryKey: ['dictionary-entries', 'search-groups'],
    queryFn: () => window.dictol.entries.listGroups(),
    staleTime: 30_000
  })
}
