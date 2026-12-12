import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult
} from '@tanstack/react-query'
import type { HunspellSourceSetting } from '../../../shared/hunspell'

const hunspellSourcesQueryKey = ['hunspell', 'sources'] as const

export function useHunspellSources(): UseQueryResult<HunspellSourceSetting[], Error> {
  return useQuery({
    queryKey: hunspellSourcesQueryKey,
    queryFn: () => window.dictol.hunspell.list()
  })
}

function useInvalidateHunspellSources(): () => Promise<void> {
  const queryClient = useQueryClient()
  return async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: hunspellSourcesQueryKey }),
      queryClient.invalidateQueries({ queryKey: ['dictionary-entries', 'lookup'] })
    ])
  }
}

export function useImportHunspellSource(): UseMutationResult<HunspellSourceSetting | null, Error> {
  const invalidate = useInvalidateHunspellSources()
  return useMutation({
    mutationFn: () => window.dictol.hunspell.import(),
    onSuccess: async (source) => {
      if (source) await invalidate()
    }
  })
}

export function useSetHunspellSourceEnabled(): UseMutationResult<
  void,
  Error,
  { path: string; enabled: boolean }
> {
  const invalidate = useInvalidateHunspellSources()
  return useMutation({
    mutationFn: ({ path, enabled }) => window.dictol.hunspell.setEnabled(path, enabled),
    onSuccess: invalidate
  })
}

export function useRemoveHunspellSource(): UseMutationResult<void, Error, string> {
  const invalidate = useInvalidateHunspellSources()
  return useMutation({
    mutationFn: (path) => window.dictol.hunspell.remove(path),
    onSuccess: invalidate
  })
}
