const assert = require('node:assert/strict')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query')
const esbuild = require('esbuild')
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { MemoryRouter } = require('react-router-dom')

const root = path.resolve(__dirname, '../..')

async function loadRendererModule(entry) {
  const result = await esbuild.build({
    entryPoints: [path.join(root, 'src/renderer/src', entry)],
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

test('the dictionary library has a Hunspell rules tab', async () => {
  const { DictionaryManagementLayout } = await loadRendererModule(
    'pages/DictionaryManagementLayout.tsx'
  )
  const markup = renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: ['/dictionaries/local'] },
      createElement(DictionaryManagementLayout)
    )
  )
  assert.match(markup, /href="\/dictionaries\/hunspell"/)
})

test('rule changes invalidate the registered rules and cached dictionary lookups', async (t) => {
  const { useImportHunspellSource, useRemoveHunspellSource, useSetHunspellSourceEnabled } =
    await loadRendererModule('hooks/use-hunspell-sources.ts')
  const client = new QueryClient()
  t.after(() => client.clear())
  const hunspellKey = ['hunspell', 'sources']
  const lookupKey = ['dictionary-entries', 'lookup', 'времени', null]
  const prefixKey = ['dictionary-entries', 'prefix', 'врем', 10, null]
  const source = { path: '/fixture/ru_RU.aff', name: 'ru_RU', enabled: true }
  let registered = []
  let selectedFile = null
  const previousWindow = globalThis.window
  globalThis.window = {
    dictol: {
      hunspell: {
        import: async () => {
          if (selectedFile) registered.push(selectedFile)
          return selectedFile
        },
        setEnabled: async (path, enabled) => {
          registered = registered.map((rule) => (rule.path === path ? { ...rule, enabled } : rule))
        },
        remove: async (path) => {
          registered = registered.filter((rule) => rule.path !== path)
        }
      }
    }
  }
  t.after(() => {
    globalThis.window = previousWindow
  })

  let actions
  function Harness() {
    actions = {
      import: useImportHunspellSource().mutateAsync,
      setEnabled: useSetHunspellSourceEnabled().mutateAsync,
      remove: useRemoveHunspellSource().mutateAsync
    }
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Harness)))

  client.setQueryData(prefixKey, [])
  client.setQueryData(hunspellKey, [])
  client.setQueryData(lookupKey, null)
  await actions.import()
  assert.equal(client.getQueryState(hunspellKey).isInvalidated, false)
  assert.equal(client.getQueryState(lookupKey).isInvalidated, false)

  selectedFile = source
  const operations = [
    { mutate: actions.import, expected: [source] },
    {
      mutate: () => actions.setEnabled({ path: source.path, enabled: false }),
      expected: [{ ...source, enabled: false }]
    },
    { mutate: () => actions.remove(source.path), expected: [] }
  ]
  for (const { mutate, expected } of operations) {
    client.setQueryData(hunspellKey, [...registered])
    client.setQueryData(lookupKey, null)
    client.setQueryData(prefixKey, [])
    await mutate()
    assert.deepEqual(registered, expected)
    assert.equal(client.getQueryState(hunspellKey).isInvalidated, true)
    assert.equal(client.getQueryState(lookupKey).isInvalidated, true)
    assert.equal(client.getQueryState(prefixKey).isInvalidated, true)
  }
})

test('submitting a typed query prefers a related headword in the selected scope', async (t) => {
  const { useResolveDictionarySearchSubmission } = await loadRendererModule(
    'hooks/use-dictionary-entries.ts'
  )
  const client = new QueryClient()
  t.after(() => client.clear())
  const previousWindow = globalThis.window
  const calls = []
  globalThis.window = {
    dictol: {
      entries: {
        lookup: async (term, groupId) => {
          calls.push(['lookup', term, groupId])
          if (term !== 'стали') return null
          return {
            word: term,
            normalizedWord: term,
            dictionaries: [
              {
                dictionaryId: '3',
                dictionaryName: 'Russian',
                dictionaryIconUrl: null,
                headwords: ['сталь', 'стать']
              }
            ]
          }
        },
        search: async (term, limit, groupId) => {
          calls.push(['search', term, limit, groupId])
          return [{ word: 'словарь', normalizedWord: 'словарь' }]
        }
      }
    }
  }
  t.after(() => {
    globalThis.window = previousWindow
  })

  let resolveSubmission
  function Harness() {
    resolveSubmission = useResolveDictionarySearchSubmission()
    return null
  }
  renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Harness)))

  assert.deepEqual(calls, [])
  assert.equal(await resolveSubmission('стали', '2', 'сталинка'), 'стали')
  assert.equal(await resolveSubmission('стали', '2', 'сталинка'), 'стали')
  assert.equal(await resolveSubmission('Стали', '2', 'Сталь'), 'Сталь')
  assert.equal(await resolveSubmission('стали', '3'), 'стали')
  assert.equal(await resolveSubmission('кни', '2', 'книга'), 'книга')
  assert.equal(await resolveSubmission('слов', '2'), 'словарь')
  assert.deepEqual(calls, [
    ['lookup', 'стали', '2'],
    ['lookup', 'Стали', '2'],
    ['lookup', 'стали', '3'],
    ['lookup', 'кни', '2'],
    ['lookup', 'слов', '2'],
    ['search', 'слов', 1, '2']
  ])
  window.dictol.entries.search = async () => []
  assert.equal(await resolveSubmission('unknown', '2'), 'unknown')
})

test('search keeps visible candidates across prefix and group changes until results arrive', async (t) => {
  const { QueryObserver } = require('@tanstack/react-query')
  const { useDictionarySearch } = await loadRendererModule('hooks/use-dictionary-entries.ts')
  const client = new QueryClient()
  t.after(() => client.clear())

  function options(prefix, groupId) {
    function Search() {
      useDictionarySearch(prefix, 50, groupId)
      return null
    }
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Search)))
    return client.getQueryCache().find({
      queryKey: ['dictionary-entries', 'prefix', prefix, 50, groupId]
    }).options
  }

  const initial = options('be', '1')
  const words = [{ word: 'belong' }]
  client.setQueryData(initial.queryKey, words)
  const observer = new QueryObserver(client, initial)
  t.after(() => observer.destroy())
  for (const prefix of ['bel', 'belo']) {
    observer.setOptions(options(prefix, '1'))
    assert.equal(observer.getCurrentResult().isPlaceholderData, true)
    assert.deepEqual(observer.getCurrentResult().data, words)
  }
  const nextGroup = options('belo', '2')
  observer.setOptions(nextGroup)
  assert.equal(observer.getCurrentResult().isPlaceholderData, true)
  assert.deepEqual(observer.getCurrentResult().data, words)

  const nextWords = [{ word: 'below' }]
  client.setQueryData(nextGroup.queryKey, nextWords)
  observer.updateResult()
  assert.equal(observer.getCurrentResult().isPlaceholderData, false)
  assert.deepEqual(observer.getCurrentResult().data, nextWords)
  assert.deepEqual(client.getQueryData(initial.queryKey), words)
})
