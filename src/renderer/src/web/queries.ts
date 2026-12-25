import {
  keepPreviousData,
  useMutation,
  useQuery,
  type UseMutationResult,
  type UseQueryOptions,
  type UseQueryResult
} from '@tanstack/react-query'

import {
  getAuthStatus,
  getWebInfo,
  getWebOnlineDictionaries,
  loginWithToken,
  lookupTerm,
  searchCandidates,
  UnauthorizedError,
  type AuthStatusResponse,
  type WebInfoResponse,
  type WebLookupEntry,
  type WebOnlineDictionary,
  type WebSearchCandidate
} from './api'

export const webQueryKeys = {
  authStatus: ['web', 'auth-status'] as const,
  info: ['web', 'info'] as const,
  onlineDictionaries: ['web', 'online-dictionaries'] as const,
  search: (query: string, limit: number) => ['web', 'search', query, limit] as const,
  lookup: (term: string) => ['web', 'lookup', term] as const
}

export type WebSearchResult = {
  query: string
  items: WebSearchCandidate[]
}

export type WebLookupResult =
  | { status: 'found'; term: string; entry: WebLookupEntry }
  | { status: 'not-found'; term: string; suggestions: WebSearchCandidate[] }

export function useWebAuthStatus(): UseQueryResult<AuthStatusResponse, Error> {
  return useQuery({
    queryKey: webQueryKeys.authStatus,
    queryFn: () => getAuthStatus(),
    staleTime: Infinity
  })
}

export function useWebLogin(): UseMutationResult<void, Error, string> {
  return useMutation({
    mutationFn: (token: string) => loginWithToken(token)
  })
}

export function useWebInfo(enabled: boolean): UseQueryResult<WebInfoResponse, Error> {
  return useQuery({
    queryKey: webQueryKeys.info,
    queryFn: ({ signal }) => getWebInfo(signal),
    enabled
  })
}

export function useWebOnlineDictionaries(
  enabled: boolean
): UseQueryResult<WebOnlineDictionary[], Error> {
  return useQuery({
    queryKey: webQueryKeys.onlineDictionaries,
    queryFn: ({ signal }) => getWebOnlineDictionaries(signal),
    enabled,
    refetchOnWindowFocus: true
  })
}

export function webSearchQueryOptions(
  query: string,
  limit = 50
): UseQueryOptions<WebSearchResult, Error> {
  const normalizedQuery = query.trim()
  return {
    queryKey: webQueryKeys.search(normalizedQuery, limit),
    queryFn: async ({ signal }) => ({
      query: normalizedQuery,
      items: await searchCandidates(normalizedQuery, limit, signal)
    }),
    staleTime: 0,
    gcTime: 0
  }
}

export function useWebSearch(query: string, limit = 50): UseQueryResult<WebSearchResult, Error> {
  const normalizedQuery = query.trim()
  return useQuery({
    ...webSearchQueryOptions(normalizedQuery, limit),
    enabled: normalizedQuery.length > 0,
    placeholderData: normalizedQuery ? keepPreviousData : undefined
  })
}

export function webLookupQueryOptions(term: string): UseQueryOptions<WebLookupResult, Error> {
  const normalizedTerm = term.trim()
  return {
    queryKey: webQueryKeys.lookup(normalizedTerm),
    queryFn: async ({ signal }): Promise<WebLookupResult> => {
      const entry = await lookupTerm(normalizedTerm, signal)
      if (entry) {
        return { status: 'found', term: normalizedTerm, entry }
      }
      const suggestions = await searchCandidates(normalizedTerm, 12, signal).catch((error) => {
        if (error instanceof UnauthorizedError) throw error
        return []
      })
      return { status: 'not-found', term: normalizedTerm, suggestions }
    },
    staleTime: 1000
  }
}

export function useWebLookup(
  term: string,
  enabled: boolean
): UseQueryResult<WebLookupResult, Error> {
  const normalizedTerm = term.trim()
  return useQuery({
    ...webLookupQueryOptions(normalizedTerm),
    enabled: enabled && normalizedTerm.length > 0,
    placeholderData: normalizedTerm ? keepPreviousData : undefined
  })
}
