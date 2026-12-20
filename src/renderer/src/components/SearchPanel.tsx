import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { NavLink, useMatch, useNavigate, useSearchParams } from 'react-router-dom'
import { Check, Funnel, Globe2, LoaderCircle, Search, X } from 'lucide-react'
import useDebounce from 'react-use/lib/useDebounce'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'

import {
  useDictionarySearch,
  useDictionarySearchGroups,
  useResolveDictionarySearchSubmission
} from '@/hooks/use-dictionary-entries'
import { useDictionarySearchScope } from '@/hooks/use-dictionary-search-scope'
import { useOnlineDictionaries } from '@/hooks/use-online-dictionaries'
import { useQueryHistory } from '@/hooks/use-query-history'
import { useSearchShortCut } from '@/hooks/use-search-shortcut'
import { RIGHT_SIDEBAR_MAX_SIZE, selectCompactMode, useAppStore } from '@/stores/app-store'
import { SearchHistory } from '@/components/SearchHistory'
import { nextSearchIndex } from '@/lib/search-selection'
import { isVisible } from '@/lib/utils'
import { DICTIONARY_SEARCH_ERROR_MESSAGE } from '../../../shared/dictionary-search-error'

export const SearchPanel = (): React.JSX.Element => {
  const navigate = useNavigate()
  const term = useMatch('/search/:term')?.params.term
  const [searchParams] = useSearchParams()
  const searchQuery = useAppStore((state) => state.searchQuery)
  const setSearchQuery = useAppStore((state) => state.setSearchQuery)
  const openOnlineDictionaryTab = useAppStore((state) => state.openOnlineDictionaryTab)
  const setRightSidebarSize = useAppStore((state) => state.setRightSidebarSize)
  const displayInCompactMode = useAppStore(selectCompactMode)

  useEffect(() => {
    if (term !== undefined) setSearchQuery(term)
  }, [term, setSearchQuery])

  const searchInputRef = useRef<HTMLInputElement>(null)
  const focusSearchInput = useCallback((): boolean => {
    const input = searchInputRef.current
    if (!input || !isVisible(input)) return false
    input.focus({ preventScroll: true })
    input.select()
    return true
  }, [])
  useSearchShortCut(focusSearchInput)

  const [debouncedQuery, setDebouncedQuery] = useState(searchQuery)
  useDebounce(() => setDebouncedQuery(searchQuery.trim()), 50, [searchQuery])

  const { data: groups } = useDictionarySearchGroups()
  const searchScopes = useMemo(
    () => [{ id: null, name: '全部', dictionaryCount: null }, ...(groups ?? [])],
    [groups]
  )
  const {
    scopeId: groupId,
    selectedScope,
    selectScope
  } = useDictionarySearchScope(searchScopes, 'search-panel')
  const {
    data: candidates,
    isFetching,
    isPlaceholderData,
    isError: isSearchError
  } = useDictionarySearch(displayInCompactMode ? '' : debouncedQuery, 50, groupId)
  const { data: onlineDictionaries = [] } = useOnlineDictionaries()
  const { data: history = [] } = useQueryHistory()
  const resolveSubmission = useResolveDictionarySearchSubmission()
  const submissionVersion = useRef(0)
  useLayoutEffect(
    () => () => {
      submissionVersion.current += 1
    },
    [groupId, searchQuery, displayInCompactMode]
  )

  const createSearchResultPath = useCallback(
    (word: string): string => {
      const params = new URLSearchParams()
      const dictionaryId = searchParams.get('dictionaryId')
      if (dictionaryId) params.set('dictionaryId', dictionaryId)
      const query = params.size ? `?${params}` : ''
      return `/search/${encodeURIComponent(word)}${query}`
    },
    [searchParams]
  )

  const selectSearchScope = useCallback(
    (nextGroupId: string | null): void => {
      const nextScope = searchScopes.find((scope) => scope.id === nextGroupId)
      if (!nextScope) return

      selectScope(nextScope)
      requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }))
    },
    [searchScopes, selectScope]
  )

  const normalizedQuery = searchQuery.trim()
  const results = useMemo(() => candidates ?? [], [candidates])
  const pending = debouncedQuery !== normalizedQuery || isPlaceholderData || isFetching
  const hasQuery = normalizedQuery.length > 0
  const recentHistory = history.slice(0, 50)
  const candidateCount = hasQuery ? results.length : recentHistory.length
  const selectionKey = `${groupId}:${hasQuery ? 'results' : 'history'}:${normalizedQuery}:${hasQuery && pending}:${candidateCount}`
  const [selectionState, setSelectionState] = useState({ key: '', index: -1 })
  const explicitIndex = selectionState.key === selectionKey ? selectionState.index : -1
  const defaultIndex = hasQuery && candidateCount > 0 ? 0 : -1
  const selectedCandidateIndex = explicitIndex >= 0 ? explicitIndex : defaultIndex
  const resultItemRefs = useRef<Array<HTMLLIElement | null>>([])

  useLayoutEffect(() => {
    if (!hasQuery || selectedCandidateIndex < 0) return
    resultItemRefs.current[selectedCandidateIndex]?.scrollIntoView({
      behavior: 'auto',
      block: 'nearest',
      inline: 'nearest'
    })
  }, [hasQuery, selectedCandidateIndex, selectionKey])

  const updateSelectedCandidateIndex = useCallback(
    (update: (current: number) => number): void => {
      setSelectionState((currentState) => {
        const currentIndex = currentState.key === selectionKey ? currentState.index : defaultIndex
        return { key: selectionKey, index: update(currentIndex) }
      })
    },
    [defaultIndex, selectionKey]
  )

  const setSelectedCandidateIndex = useCallback(
    (index: number): void => {
      updateSelectedCandidateIndex(() => index)
    },
    [updateSelectedCandidateIndex]
  )

  const updateQuery = (nextQuery: string): void => {
    setSelectionState({ key: '', index: -1 })
    setSearchQuery(nextQuery)
  }

  const submitSearch = useCallback(async (): Promise<void> => {
    const version = ++submissionVersion.current
    if (!hasQuery) {
      const historyItem = recentHistory[explicitIndex]
      if (!historyItem) return
      setSearchQuery(historyItem.term)
      await navigate(createSearchResultPath(historyItem.term))
      return
    }

    const selectedResult = results[explicitIndex]
    if (selectedResult) {
      await navigate(createSearchResultPath(selectedResult.word))
      return
    }

    const word = await resolveSubmission(
      normalizedQuery,
      groupId,
      pending ? undefined : results[0]?.word
    )
    if (
      version !== submissionVersion.current ||
      useAppStore.getState().searchQuery.trim() !== normalizedQuery
    )
      return
    await navigate(createSearchResultPath(word))
  }, [
    createSearchResultPath,
    explicitIndex,
    groupId,
    hasQuery,
    pending,
    navigate,
    normalizedQuery,
    recentHistory,
    resolveSubmission,
    results,
    setSearchQuery
  ])

  const hasCandidates = results.length > 0

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--panel-background)]">
      <div className="border-b border-border p-2.5">
        <div className="relative">
          {isFetching ? (
            <LoaderCircle className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
          ) : (
            <Search className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          )}
          <Input
            ref={searchInputRef}
            aria-label="搜索单词"
            autoFocus={!displayInCompactMode}
            className="h-9 border-[var(--border-strong)] bg-card px-7 pr-14 shadow-none"
            onChange={(event) => updateQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                if (candidateCount === 0) return
                event.preventDefault()
                const direction = event.key === 'ArrowDown' ? 1 : -1
                updateSelectedCandidateIndex((current) =>
                  nextSearchIndex(current, direction, candidateCount)
                )
                return
              }
              if (event.key === 'Enter') {
                event.preventDefault()
                void submitSearch().catch((error: unknown) => {
                  console.error('Failed to open the dictionary search result', error)
                })
              }
            }}
            placeholder="搜索"
            value={searchQuery}
          />
          {searchQuery.length > 0 && (
            <Button
              aria-label="清空搜索"
              className="absolute right-7 top-1/2 size-6 -translate-y-1/2 rounded-md text-muted-foreground hover:text-foreground"
              onClick={() => {
                updateQuery('')
                searchInputRef.current?.focus()
              }}
              size="icon"
              title="清空搜索"
              type="button"
              variant="ghost"
            >
              <X />
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                aria-label={groupId ? `已选择词典组：${selectedScope.name}` : '筛选词典组'}
                className={`absolute right-1 top-1/2 size-6 -translate-y-1/2 rounded-md text-muted-foreground hover:text-foreground ${
                  groupId ? 'bg-primary/10 text-primary hover:bg-primary/15' : ''
                }`}
                size="icon"
                title="筛选词典组"
                type="button"
                variant="ghost"
              >
                <Funnel />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-[11.25rem] w-40 overflow-y-auto">
              {searchScopes.map((scope) => (
                <DropdownMenuItem
                  key={scope.id ?? 'all'}
                  onSelect={() => selectSearchScope(scope.id)}
                >
                  <span className="min-w-0 flex-1 truncate">{scope.name}</span>
                  {scope.id === groupId && <Check className="size-4 shrink-0" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-2">
        {!hasQuery ? (
          <SearchHistory
            history={history}
            onPointerMove={setSelectedCandidateIndex}
            selectedIndex={selectedCandidateIndex}
          />
        ) : isSearchError && !pending ? (
          <p className="px-3 py-8 text-center text-sm text-destructive" role="alert">
            {DICTIONARY_SEARCH_ERROR_MESSAGE}
          </p>
        ) : !hasCandidates && !pending ? (
          <ScrollArea className="min-h-0 flex-1" viewportClassName="[&>div]:!block">
            <Button
              className="mb-2 w-full justify-start"
              variant="ghost"
              onClick={() => void submitSearch()}
            >
              <Search />
              <span className="truncate">查询「{normalizedQuery}」及词形</span>
            </Button>
            {onlineDictionaries.length > 0 && (
              <section aria-labelledby="online-dictionary-searches">
                <h2
                  className="px-3 pb-1 text-xs font-medium text-muted-foreground"
                  id="online-dictionary-searches"
                >
                  在线词典
                </h2>
                <ul className="space-y-1">
                  {onlineDictionaries.map((dictionary) => (
                    <li key={dictionary.id}>
                      <Button
                        aria-label={`在 ${dictionary.name} 中查找 ${normalizedQuery}`}
                        className="h-9 w-full justify-start px-3 text-left"
                        onClick={() => {
                          openOnlineDictionaryTab(dictionary, normalizedQuery)
                          setRightSidebarSize(RIGHT_SIDEBAR_MAX_SIZE)
                        }}
                        title={`在 ${dictionary.name} 中查找`}
                        type="button"
                        variant="ghost"
                      >
                        <span className="relative mr-2 flex size-5 shrink-0 items-center justify-center rounded-full bg-background">
                          <img
                            alt=""
                            className="size-full rounded-full object-cover"
                            onError={(event) => {
                              event.currentTarget.style.display = 'none'
                              event.currentTarget.nextElementSibling?.classList.remove('hidden')
                            }}
                            src={dictionary.faviconUrl}
                          />
                          <Globe2 className="absolute hidden size-3 text-muted-foreground" />
                        </span>
                        <span className="truncate">在 {dictionary.name} 中查找</span>
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </ScrollArea>
        ) : (
          <ScrollArea className="min-h-0 flex-1" viewportClassName="[&>div]:!block">
            <ul className="space-y-1">
              {results.map((result, index) => (
                <li
                  key={result.word.toLowerCase()}
                  ref={(element) => {
                    resultItemRefs.current[index] = element
                  }}
                >
                  <NavLink className="block" to={createSearchResultPath(result.word)}>
                    <Button
                      className={`h-auto w-full justify-start px-3 py-2 text-left ${
                        selectedCandidateIndex === index
                          ? 'bg-primary/10 font-medium text-primary ring-1 ring-inset ring-primary/20'
                          : 'text-foreground'
                      }`}
                      onPointerMove={() => setSelectedCandidateIndex(index)}
                      variant="ghost"
                    >
                      <span className="min-w-0 truncate" title={result.word}>
                        {result.word}
                      </span>
                      {result.isBaseForm && (
                        <span className="shrink-0 text-xs text-primary">原形</span>
                      )}
                    </Button>
                  </NavLink>
                </li>
              ))}
            </ul>
          </ScrollArea>
        )}
      </div>
    </div>
  )
}
