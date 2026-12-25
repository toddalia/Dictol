const assert = require('node:assert/strict')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const { QueryClient, QueryClientProvider, QueryObserver } = require('@tanstack/react-query')
const esbuild = require('esbuild')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

const root = path.resolve(__dirname, '../..')

async function loadWebModule(entry) {
  const result = await esbuild.build({
    entryPoints: [path.join(root, 'src/renderer/src/web', entry)],
    tsconfig: path.join(root, 'tsconfig.web.json'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    write: false
  })
  const compiled = new Module(__filename, module)
  compiled.filename = __filename
  compiled.paths = module.paths
  compiled._compile(result.outputFiles[0].text, __filename)
  return compiled.exports
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

test('useWebSearch keeps previous candidates across non-empty queries and resets when cleared', async (t) => {
  const { webSearchQueryOptions, useWebSearch } = await loadWebModule('queries.ts')
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, networkMode: 'always' } }
  })
  t.after(() => client.clear())

  const previousFetch = globalThis.fetch
  const pendingResolvers = new Map()
  globalThis.fetch = (url) => {
    const parsed = new URL(url, 'http://127.0.0.1:8765')
    const q = parsed.searchParams.get('q')
    return new Promise((resolve) => {
      pendingResolvers.set(q, (items) => resolve(jsonResponse({ items })))
    })
  }
  t.after(() => {
    globalThis.fetch = previousFetch
  })

  // Render hook via SSR to ensure useWebSearch wires query options & placeholderData without throwing
  let captured
  function Harness() {
    captured = useWebSearch('', 50)
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Harness)))
  assert.equal(captured.data, undefined)
  assert.equal(captured.isPending, true)

  // Use QueryObserver with the same keepPreviousData rule to test transitions across non-empty / empty queries
  const makeOptions = (query) => {
    const normalizedQuery = query.trim()
    return {
      ...webSearchQueryOptions(normalizedQuery, 50),
      enabled: normalizedQuery.length > 0,
      placeholderData: (previousData, previousQuery) =>
        normalizedQuery ? previousData : previousQuery && undefined
    }
  }

  const observer = new QueryObserver(client, makeOptions('go'))
  const unsubscribe = observer.subscribe(() => {})
  t.after(unsubscribe)

  assert.ok(pendingResolvers.has('go'))
  pendingResolvers.get('go')([{ word: 'go', normalizedWord: 'go' }])
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(observer.getCurrentResult().data, {
    query: 'go',
    items: [{ word: 'go', normalizedWord: 'go' }]
  })

  observer.setOptions(makeOptions('went'))
  assert.equal(observer.getCurrentResult().isPlaceholderData, true)
  assert.deepEqual(observer.getCurrentResult().data, {
    query: 'go',
    items: [{ word: 'go', normalizedWord: 'go' }]
  })
  pendingResolvers.get('went')([{ word: 'go', normalizedWord: 'go', isBaseForm: true }])
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(observer.getCurrentResult().isPlaceholderData, false)
  assert.deepEqual(observer.getCurrentResult().data, {
    query: 'went',
    items: [{ word: 'go', normalizedWord: 'go', isBaseForm: true }]
  })

  observer.setOptions(makeOptions(''))
  assert.equal(observer.getCurrentResult().data, undefined)
})

test('webLookupQueryOptions caches hits, falls back to suggestions on miss, and reuses staleTime cache', async (t) => {
  const { webLookupQueryOptions } = await loadWebModule('queries.ts')
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, networkMode: 'always' } }
  })
  t.after(() => client.clear())

  const calls = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const parsed = new URL(url, 'http://127.0.0.1:8765')
    calls.push(parsed.pathname + parsed.search)
    if (parsed.pathname === '/api/lookup' && parsed.searchParams.get('term') === 'went') {
      return jsonResponse({
        entry: {
          word: 'went',
          normalizedWord: 'went',
          dictionaries: [{ dictionaryId: '1', dictionaryName: 'Oxford' }]
        }
      })
    }
    if (parsed.pathname === '/api/lookup' && parsed.searchParams.get('term') === 'mispeld') {
      return jsonResponse({ entry: null })
    }
    if (parsed.pathname === '/api/search' && parsed.searchParams.get('q') === 'mispeld') {
      return jsonResponse({
        items: [{ word: 'misspelled', normalizedWord: 'misspelled', isFuzzy: true }]
      })
    }
    throw new Error(`unexpected fetch: ${url}`)
  }
  t.after(() => {
    globalThis.fetch = previousFetch
  })

  const foundFirst = await client.fetchQuery(webLookupQueryOptions(' went '))
  const foundSecond = await client.fetchQuery(webLookupQueryOptions('went'))
  assert.deepEqual(foundFirst, foundSecond)
  assert.equal(foundFirst.status, 'found')
  assert.equal(foundFirst.entry.word, 'went')
  assert.deepEqual(calls, ['/api/lookup?term=went'])

  const missed = await client.fetchQuery(webLookupQueryOptions('mispeld'))
  assert.deepEqual(missed, {
    status: 'not-found',
    term: 'mispeld',
    suggestions: [{ word: 'misspelled', normalizedWord: 'misspelled', isFuzzy: true }]
  })
  assert.deepEqual(calls, [
    '/api/lookup?term=went',
    '/api/lookup?term=mispeld',
    '/api/search?q=mispeld&limit=12'
  ])
})

test('suggestion 401 reaches QueryCache once while ordinary failures keep the miss', async (t) => {
  const { webLookupQueryOptions } = await loadWebModule('queries.ts')
  const client = new QueryClient()
  const errors = []
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'error') {
      errors.push(event.action.error.name)
    }
  })
  const previousFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = previousFetch
    unsubscribe()
    client.clear()
  })
  let status = 401
  globalThis.fetch = async (url) =>
    url.startsWith('/api/lookup') ? jsonResponse({ entry: null }) : jsonResponse({}, status)

  await assert.rejects(client.fetchQuery(webLookupQueryOptions('missing')), {
    name: 'UnauthorizedError'
  })
  status = 500
  assert.deepEqual(await client.fetchQuery(webLookupQueryOptions('missing')), {
    status: 'not-found',
    term: 'missing',
    suggestions: []
  })
  assert.deepEqual(errors, ['UnauthorizedError'])
})

test('useWebLogin mutation posts token to /api/auth/login', async (t) => {
  const { useWebLogin } = await loadWebModule('queries.ts')
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false, networkMode: 'always' } }
  })
  t.after(() => client.clear())

  let capturedRequest = null
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    capturedRequest = { url, method: init?.method, body: JSON.parse(init?.body ?? '{}') }
    return jsonResponse({ ok: true })
  }
  t.after(() => {
    globalThis.fetch = previousFetch
  })

  let login
  function Harness() {
    login = useWebLogin().mutateAsync
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Harness)))

  await login('PASS-2026')
  assert.deepEqual(capturedRequest, {
    url: '/api/auth/login',
    method: 'POST',
    body: { token: 'PASS-2026' }
  })
})

test('useWebOnlineDictionaries fetches online dictionaries and surfaces 401 as UnauthorizedError', async (t) => {
  const { getWebOnlineDictionaries } = await loadWebModule('api.ts')
  const { useWebOnlineDictionaries, webQueryKeys } = await loadWebModule('queries.ts')
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, networkMode: 'always' } }
  })
  t.after(() => client.clear())

  const previousFetch = globalThis.fetch
  let mode = 'ok'
  globalThis.fetch = async (url) => {
    assert.equal(url, '/api/online-dictionaries')
    if (mode === 'unauth') return jsonResponse({ error: '需要验证访问密码' }, 401)
    return jsonResponse({
      items: [
        {
          id: '1',
          name: 'Cambridge',
          faviconUrl: 'https://dictionary.cambridge.org/favicon.ico',
          urlTemplate: 'https://dictionary.cambridge.org/dictionary/english/%s'
        }
      ]
    })
  }
  t.after(() => {
    globalThis.fetch = previousFetch
  })

  // Render hook via SSR to confirm wiring without throwing when disabled
  let captured
  function Harness() {
    captured = useWebOnlineDictionaries(false)
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Harness)))
  assert.equal(captured.data, undefined)

  const items = await client.fetchQuery({
    queryKey: webQueryKeys.onlineDictionaries,
    queryFn: ({ signal }) => getWebOnlineDictionaries(signal)
  })
  assert.deepEqual(items, [
    {
      id: '1',
      name: 'Cambridge',
      faviconUrl: 'https://dictionary.cambridge.org/favicon.ico',
      urlTemplate: 'https://dictionary.cambridge.org/dictionary/english/%s'
    }
  ])

  mode = 'unauth'
  await assert.rejects(() => getWebOnlineDictionaries(), { name: 'UnauthorizedError' })
})

test('resolveOnlineDictionaryLink fills template placeholders and rejects non-HTTP URLs', async () => {
  const { resolveOnlineDictionaryLink } = await loadWebModule('api.ts')

  const valid = resolveOnlineDictionaryLink(
    {
      id: '1',
      name: 'Cambridge',
      faviconUrl: 'https://dictionary.cambridge.org/favicon.ico',
      urlTemplate: 'https://dictionary.cambridge.org/dictionary/english/%s'
    },
    'be blessed with'
  )
  assert.deepEqual(valid, {
    dictionary: {
      id: '1',
      name: 'Cambridge',
      faviconUrl: 'https://dictionary.cambridge.org/favicon.ico',
      urlTemplate: 'https://dictionary.cambridge.org/dictionary/english/%s'
    },
    href: 'https://dictionary.cambridge.org/dictionary/english/be%20blessed%20with',
    host: 'dictionary.cambridge.org'
  })

  const unicode = resolveOnlineDictionaryLink(
    {
      id: '2',
      name: 'GlyphWiki',
      faviconUrl: '',
      urlTemplate: 'https://example.org/glyph/{uc_u}?cp={uc_d}&q={w}'
    },
    '兔'
  )
  assert.equal(unicode.href, 'https://example.org/glyph/U05154?cp=20820&q=%E5%85%94')
  assert.equal(unicode.host, 'example.org')

  assert.equal(
    resolveOnlineDictionaryLink(
      {
        id: '3',
        name: 'Unsafe',
        faviconUrl: '',
        urlTemplate: 'javascript:alert(%s)'
      },
      'bless'
    ),
    null
  )

  assert.equal(
    resolveOnlineDictionaryLink(
      {
        id: '4',
        name: 'EmptyTerm',
        faviconUrl: '',
        urlTemplate: 'https://example.org/?q=%s'
      },
      '   '
    ),
    null
  )
})
