import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, LoaderCircle, Search, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useAppChrome } from '@/hooks/use-app-chrome'
import { cn } from '@/lib/utils'
import {
  SEARCH_POPOVER_SUGGESTION_LIST_MAX_HEIGHT,
  type SearchPopoverPayload
} from '../../../shared/search-popover'
import { MAIN_WINDOW_TITLEBAR_CONTROL_HEIGHT } from '../../../shared/window-chrome'
import { DICTIONARY_SEARCH_ERROR_MESSAGE } from '../../../shared/dictionary-search-error'

declare global {
  interface Window {
    dictolSearchPopover: {
      onUpdate: (callback: (payload: SearchPopoverPayload) => void) => () => void
      onFocus: (callback: () => void) => () => void
      changeQuery: (query: string) => void
      select: (word: string) => void
      submit: (query: string) => void
      dictionarySearchScope: {
        get: () => Promise<string | null>
        set: (
          groupId: string | null,
          source: 'search-panel' | 'search-popover'
        ) => Promise<string | null>
        onChanged: (
          callback: (change: {
            groupId: string | null
            source: 'search-panel' | 'search-popover'
          }) => void
        ) => () => void
      }
      setScopeMenuOpen: (open: boolean) => void
      dismiss: () => void
    }
  }
}

const initialPayload: SearchPopoverPayload = {
  query: '',
  items: [],
  selectedIndex: -1,
  searchPending: false,
  scopes: [{ id: null, name: '全部', dictionaryCount: null }],
  scopeId: null
}

export function SearchPopoverApp(): React.JSX.Element {
  useAppChrome()

  const inputRef = useRef<HTMLInputElement>(null)
  const latestPayloadRef = useRef<SearchPopoverPayload>(initialPayload)
  const [payload, setPayload] = useState<SearchPopoverPayload>(initialPayload)
  const [query, setQuery] = useState('')
  const [explicitIndex, setExplicitIndex] = useState(-1)
  const [scopeId, setScopeId] = useState<string | null>(null)
  const scopeVersion = useRef(0)
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false)
  const [focusRequest, setFocusRequest] = useState(0)
  const optionRefs = useRef(new Map<number, HTMLButtonElement>())
  const sameScope = payload.scopeId === scopeId
  const sameQuery = payload.query.trim() === query.trim()
  const hasSuggestions =
    sameScope &&
    (sameQuery
      ? payload.items.length > 0 || payload.status !== undefined
      : Boolean(query.trim() && payload.query.trim() && payload.items.length))
  const canSelect = hasSuggestions && payload.items.length > 0
  const selectedIndex = explicitIndex >= 0 ? explicitIndex : payload.selectedIndex

  useEffect(
    () =>
      window.dictolSearchPopover.onUpdate((nextPayload) => {
        const previousPayload = latestPayloadRef.current
        latestPayloadRef.current = nextPayload
        setPayload(nextPayload)
        if (
          previousPayload.scopeId !== nextPayload.scopeId ||
          previousPayload.items.length !== nextPayload.items.length ||
          previousPayload.searchPending !== nextPayload.searchPending
        ) {
          setExplicitIndex(-1)
        }
      }),
    []
  )

  useEffect(() => {
    const unsubscribe = window.dictolSearchPopover.dictionarySearchScope.onChanged((change) => {
      if (change.source === 'search-popover') return
      scopeVersion.current += 1
      setScopeId(change.groupId)
    })
    const readVersion = scopeVersion.current
    void window.dictolSearchPopover.dictionarySearchScope.get().then((nextScopeId) => {
      if (scopeVersion.current === readVersion) setScopeId(nextScopeId)
    })
    return unsubscribe
  }, [])

  useEffect(
    () =>
      window.dictolSearchPopover.onFocus(() => {
        const nextPayload = latestPayloadRef.current
        setQuery(nextPayload.query)
        setExplicitIndex(-1)
        setScopeMenuOpen(false)
        setFocusRequest((request) => request + 1)
      }),
    []
  )

  useLayoutEffect(() => {
    if (focusRequest === 0) return
    inputRef.current?.focus({ preventScroll: true })
    inputRef.current?.select()
  }, [focusRequest])

  useEffect(() => window.dictolSearchPopover.setScopeMenuOpen(scopeMenuOpen), [scopeMenuOpen])

  useEffect(() => {
    if (!canSelect || selectedIndex < 0) return
    optionRefs.current.get(selectedIndex)?.scrollIntoView({ block: 'nearest' })
  }, [canSelect, payload.items, payload.query, selectedIndex])

  const updateQuery = (nextQuery: string): void => {
    setQuery(nextQuery)
    setExplicitIndex(-1)
    window.dictolSearchPopover.changeQuery(nextQuery)
  }

  const openSelectedItem = (): void => {
    const item = payload.items[selectedIndex]
    if (canSelect && item && (explicitIndex >= 0 || (!query.trim() && item.recent))) {
      window.dictolSearchPopover.select(item.word)
      return
    }
    window.dictolSearchPopover.submit(query)
  }

  const selectedScope = payload.scopes.find((scope) => scope.id === scopeId) ?? payload.scopes[0]!

  return (
    <div className="no-drag fixed top-0 left-3 w-[calc(100vw-24px)]">
      <div className="relative">
        {payload.status === 'loading' ? (
          <LoaderCircle className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
        ) : (
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        )}
        <Input
          ref={inputRef}
          aria-controls="search-popover-suggestions"
          aria-expanded={hasSuggestions}
          aria-label="搜索单词"
          autoFocus
          className="no-drag border-[var(--border-strong)] bg-card px-9 shadow-none"
          maxLength={200}
          onChange={(event) => updateQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') {
              event.preventDefault()
              if (scopeMenuOpen) {
                setScopeMenuOpen(false)
                return
              }
              window.dictolSearchPopover.dismiss()
              return
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              if (!canSelect) return
              event.preventDefault()
              const direction = event.key === 'ArrowDown' ? 1 : -1
              const nextIndex =
                (Math.max(0, selectedIndex) + direction + payload.items.length) %
                payload.items.length
              setExplicitIndex(nextIndex)
              return
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              openSelectedItem()
            }
          }}
          placeholder="搜索单词…"
          role="combobox"
          style={{ height: MAIN_WINDOW_TITLEBAR_CONTROL_HEIGHT }}
          value={query}
        />
        {query.length > 0 && (
          <Button
            aria-label="清空搜索"
            className="no-drag absolute right-1.5 top-1/2 z-10 size-7 -translate-y-1/2 rounded-md text-muted-foreground hover:text-foreground"
            onPointerDown={(event) => {
              event.preventDefault()
              event.stopPropagation()
              updateQuery('')
              inputRef.current?.focus({ preventScroll: true })
            }}
            size="icon"
            title="清空搜索"
            type="button"
            variant="ghost"
          >
            <X />
          </Button>
        )}
      </div>

      <div className="relative mt-[3px] overflow-visible rounded-lg border border-border bg-card p-1 text-foreground shadow-md">
        <div className="flex h-[36px] items-center justify-between gap-3 rounded-md px-2">
          <span className="text-xs text-muted-foreground">搜索范围</span>
          <Button
            aria-expanded={scopeMenuOpen}
            className="h-7 max-w-[70%] gap-1.5 px-2 text-xs font-normal text-foreground"
            onPointerDown={(event) => {
              event.preventDefault()
              setScopeMenuOpen((open) => !open)
            }}
            type="button"
            variant="ghost"
          >
            <span className="truncate">{selectedScope.name}</span>
            {selectedScope.dictionaryCount !== null && (
              <span className="shrink-0 text-muted-foreground">
                {selectedScope.dictionaryCount} 部
              </span>
            )}
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
          </Button>
        </div>
        {scopeMenuOpen && (
          <div className="absolute top-[42px] right-1 z-10 w-56 rounded-lg border border-border bg-card p-1 shadow-lg">
            {payload.scopes.map((scope) => {
              const selected = scope.id === scopeId
              return (
                <Button
                  className={cn(
                    'h-9 w-full justify-between px-2 text-left text-xs font-normal',
                    selected && 'bg-muted text-foreground'
                  )}
                  key={scope.id ?? 'all'}
                  onPointerDown={(event) => {
                    event.preventDefault()
                    setScopeMenuOpen(false)
                    const requestVersion = ++scopeVersion.current
                    setScopeId(scope.id)
                    void window.dictolSearchPopover.dictionarySearchScope
                      .set(scope.id, 'search-popover')
                      .then((confirmedScopeId) => {
                        if (scopeVersion.current === requestVersion) setScopeId(confirmedScopeId)
                      })
                  }}
                  type="button"
                  variant="ghost"
                >
                  <span className="truncate">{scope.name}</span>
                  {selected ? (
                    <Check className="size-3.5 shrink-0 text-primary" />
                  ) : scope.dictionaryCount !== null ? (
                    <span className="shrink-0 text-muted-foreground">
                      {scope.dictionaryCount} 部
                    </span>
                  ) : null}
                </Button>
              )
            })}
          </div>
        )}

        {hasSuggestions && (
          <div
            aria-label="搜索建议"
            className="border-t border-border pt-1"
            id="search-popover-suggestions"
            role="listbox"
          >
            <div
              className="max-h-[420px] overflow-y-auto overscroll-contain"
              style={{ maxHeight: SEARCH_POPOVER_SUGGESTION_LIST_MAX_HEIGHT }}
            >
              {payload.items.length === 0 && payload.status ? (
                <div
                  className="flex h-[42px] items-center px-2 text-sm text-muted-foreground"
                  role="status"
                >
                  {payload.status === 'loading'
                    ? '正在搜索…'
                    : payload.status === 'error'
                      ? payload.error || DICTIONARY_SEARCH_ERROR_MESSAGE
                      : '没有找到匹配的词条'}
                </div>
              ) : (
                payload.items.map((item, index) => {
                  const selected = index === selectedIndex

                  return (
                    <button
                      ref={(element) => {
                        if (element) optionRefs.current.set(index, element)
                        else optionRefs.current.delete(index)
                      }}
                      aria-selected={selected}
                      className={cn(
                        'grid h-[42px] w-full cursor-default grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-md px-3 text-left text-sm outline-none select-none hover:bg-muted focus-visible:bg-muted',
                        selected &&
                          'bg-primary/10 text-primary hover:bg-primary/10 focus-visible:bg-primary/10'
                      )}
                      key={`${item.word}:${index}`}
                      onClick={() => window.dictolSearchPopover.select(item.word)}
                      onPointerMove={() => setExplicitIndex(index)}
                      role="option"
                      type="button"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium">{item.word}</span>
                        {item.isBaseForm && (
                          <span className="shrink-0 text-xs text-primary">原形</span>
                        )}
                      </span>
                      <span
                        className={cn(
                          'text-xs whitespace-nowrap text-muted-foreground',
                          selected && 'text-primary/70'
                        )}
                      >
                        {item.description}
                      </span>
                    </button>
                  )
                })
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
