const assert = require('node:assert/strict')
const path = require('node:path')
const { test } = require('node:test')
const esbuild = require('esbuild')

function load(entry) {
  const file = path.resolve(__dirname, '../..', entry)
  const result = esbuild.buildSync({
    entryPoints: [file],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    write: false
  })
  const compiled = { exports: {} }
  new Function('module', 'exports', 'require', result.outputFiles[0].text)(
    compiled,
    compiled.exports,
    require
  )
  return compiled.exports
}

function navigationMatches(result) {
  return [...result.dictionaries].map(([id, { groups, ...metadata }]) => [id, metadata])
}

function makeIndex(dictionaryId, terms) {
  return {
    dictionaryId,
    index: {
      exactBatch(queries) {
        return Promise.all(queries.map((query) => this.exact(query)))
      },
      exact: async (query) => {
        const keyText = terms.find((term) => term.toLowerCase() === query.toLowerCase())
        return keyText
          ? [
              {
                keyText,
                keyOrdinal: BigInt(terms.indexOf(keyText)),
                normalizedKey: keyText.toLowerCase()
              }
            ]
          : []
      }
    }
  }
}

test('candidates keep spelling, real base forms, whole-word phrases, prefixes and loose matches in order', async () => {
  const { searchDictionaryCandidates } = load('src/main/lookup-dictionary-headwords.ts')
  const indexes = [makeIndex(8, ['went', 'go']), makeIndex(2, ['Go', 'walk'])]
  const suggestions = [
    ['went', 'exact'],
    ['-went', 'loose'],
    ['wente', 'prefix'],
    ['went by', 'prefix'],
    ['went at', 'prefix']
  ]
  indexes[0].index.normalCandidates = async () =>
    suggestions.map(([keyText, matchKind], i) => ({
      keyText,
      normalizedKey: keyText,
      keyOrdinal: BigInt(i),
      matchKind
    }))
  indexes[1].index.normalCandidates = async () => []
  const resolve = async () => ['went', 'go', 'GO', 'missing', 'walk']
  const calls = []
  for (const { dictionaryId, index } of indexes) {
    const exact = index.exact
    index.exact = async (query, limit) => {
      assert.equal(limit, 1)
      calls.push([dictionaryId, query])
      return exact(query)
    }
  }
  const results = await searchDictionaryCandidates(indexes, 'went', 50, resolve)
  assert.deepEqual(
    results.map((m) => m.keyText),
    ['went', 'go', 'walk', 'went at', 'went by', 'wente', '-went']
  )
  assert.ok(results.every((m) => !('dictionaryIds' in m)))
  assert.deepEqual(
    results.filter((m) => m.isBaseForm).map((m) => m.dictionaryId),
    [8, 2]
  )
  assert.deepEqual(
    calls.filter(([, word]) => word === 'go'),
    [[8, 'go']]
  )
  for (const term of ['walk', 'missing']) {
    assert.deepEqual(
      calls.filter(([, word]) => word === term),
      [
        [8, term],
        [2, term]
      ]
    )
  }
  assert.deepEqual(
    (await searchDictionaryCandidates(indexes, 'went', 1, resolve)).map((m) => m.keyText),
    ['went']
  )
  assert.deepEqual(
    (await searchDictionaryCandidates(indexes, 'went', 50, async () => [])).map((m) => m.keyText),
    ['went', '-went', 'wente', 'went at', 'went by']
  )
})

test('a real base form overrides fuzzy or prefix suggestions and cancelled searches discard late forms', async () => {
  const { searchDictionaryCandidates } = load('src/main/lookup-dictionary-headwords.ts')
  const dictionary = makeIndex(8, ['go'])
  dictionary.index.normalCandidates = async () => []
  dictionary.index.fuzzy = async () => [
    { keyText: 'want', normalizedKey: 'want', matchKind: 'fuzzy', distance: 1 }
  ]
  const resolve = async () => ['go']
  assert.deepEqual(
    (await searchDictionaryCandidates([dictionary], 'went', 1, resolve)).map((m) => m.keyText),
    ['go']
  )
  dictionary.index.wildcard = async () => []
  assert.deepEqual(await searchDictionaryCandidates([dictionary], 'w*', 10, assert.fail), [])
  const controller = new AbortController()
  dictionary.index.exact = assert.fail
  const search = searchDictionaryCandidates([dictionary], 'went', 1, resolve, {
    signal: controller.signal
  })
  controller.abort()
  assert.deepEqual(await search, [])
})

test('an exact hit and distinct headwords survive together in the selected dictionaries', async () => {
  const { lookupDictionaryHeadwords } = load('src/main/lookup-dictionary-headwords.ts')
  const indexes = [makeIndex(8, ['семью', 'семья']), makeIndex(2, ['семь', 'семья'])]
  const result = await lookupDictionaryHeadwords(indexes, 'семью', async () => [
    'семью',
    'семь',
    'семья',
    'СЕМЬЯ',
    'unknown'
  ])
  assert.equal(result.word, 'семью')
  assert.equal(result.normalizedWord, 'семью')
  assert.deepEqual(navigationMatches(result), [
    [8, { exact: true, headwords: ['семью', 'семья'] }],
    [2, { exact: false, headwords: ['семь', 'семья'] }]
  ])
})

test('a lookup by form preserves the query and every actual headword', async () => {
  const { lookupDictionaryHeadwords } = load('src/main/lookup-dictionary-headwords.ts')
  const result = await lookupDictionaryHeadwords(
    [makeIndex(8, ['сталь', 'стать'])],
    'стали',
    async () => ['сталь', 'стать']
  )
  assert.equal(result.word, 'стали')
  assert.deepEqual(navigationMatches(result), [
    [8, { exact: false, headwords: ['сталь', 'стать'] }]
  ])
})

test('the normal exact route keeps its match contract when no headword is added', async () => {
  const { lookupDictionaryHeadwords } = load('src/main/lookup-dictionary-headwords.ts')
  const indexes = [makeIndex(8, ['Python'])]
  const result = await lookupDictionaryHeadwords(indexes, 'python', async () => ['python'])
  assert.equal(result.word, 'Python')
  assert.deepEqual(navigationMatches(result), [[8, { exact: true }]])
  assert.equal(await lookupDictionaryHeadwords(indexes, 'unknown'), null)
})

test('case-sensitive analysis preserves the input and exact groups use record identity', async () => {
  const { lookupDictionaryHeadwords } = load('src/main/lookup-dictionary-headwords.ts')
  const calls = []
  const index = {
    async exactBatch(words) {
      calls.push(words)
      return words.map((word) => {
        const keys = ['германии', 'германий']
        const index = keys.indexOf(word.toLowerCase())
        return [{ keyText: keys[index], keyOrdinal: BigInt(index), normalizedKey: 'германии' }]
      })
    }
  }
  const result = await lookupDictionaryHeadwords(
    [{ dictionaryId: 2, index }],
    'Германии',
    async (word) => {
      assert.equal(word, 'Германии')
      return ['германии', 'германий', 'Германий']
    }
  )
  assert.deepEqual(calls, [['Германии', 'германий']])
  assert.equal(result.word, 'Германии')
  assert.deepEqual(result.dictionaries.get(2).headwords, ['германии', 'германий'])
})

test('variants run in one ordered batch and equivalent exact hits keep the first spelling', async () => {
  const { lookupDictionaryHeadwords } = load('src/main/lookup-dictionary-headwords.ts')
  const batches = []
  const forms = ['Straße', 'STRASSE', 'c', 'd', 'e', 'f']
  const index = {
    async exactBatch(words) {
      batches.push(words)
      return words.map((word) => {
        if (word === 'query') return []
        const createMatch = (keyText) => ({ keyText, keyOrdinal: BigInt(forms.indexOf(keyText)) })
        if (word === 'Straße') return [createMatch(word), createMatch('STRASSE')]
        if (word === 'STRASSE') return [createMatch(word), createMatch('Straße')]
        return [createMatch(word)]
      })
    }
  }
  const result = await lookupDictionaryHeadwords(
    [{ dictionaryId: 2, index }],
    'query',
    async () => forms
  )
  assert.deepEqual(batches, [['query', ...forms]])
  assert.deepEqual(result.dictionaries.get(2).headwords, ['Straße', 'c', 'd', 'e', 'f'])
})

test('a single dictionary entry URL round-trips headwords and preserves the old exact URL', () => {
  const { createDictionaryEntryUrl, parseDictionaryEntryUrl } = load(
    'src/main/dictionary-entry-url.ts'
  )
  const exact = createDictionaryEntryUrl(8, 'семью')
  assert.deepEqual(parseDictionaryEntryUrl(exact), { dictionaryId: 8, term: 'семью' })
  const url = createDictionaryEntryUrl(8, 'стали', { headwords: ['сталь', 'стать'], anchor: '#a' })
  assert.deepEqual(parseDictionaryEntryUrl(url), {
    dictionaryId: 8,
    term: 'стали',
    headwords: ['сталь', 'стать']
  })
  assert.equal(new URL(url).hash, '#a')
  assert.equal(parseDictionaryEntryUrl(`${exact}&headword=`), null)
})

test('aggregate record requests reuse one ordered batch per dictionary', async () => {
  const { lookupDictionaryHeadwords } = load('src/main/lookup-dictionary-headwords.ts')
  const { buildRecordRequests } = load('src/main/dictionary-records.ts')
  const words = ['leaves', 'leaf', 'leave']
  const indexes = Array.from({ length: 20 }, (_, dictionaryId) => {
    const calls = []
    return {
      dictionaryId,
      calls,
      index: {
        async exactBatch(queries) {
          calls.push(queries)
          return queries.map((keyText, i) => [
            { keyText, normalizedKey: keyText, keyOrdinal: BigInt(i), locator: Buffer.from([i]) }
          ])
        }
      }
    }
  })
  const result = await lookupDictionaryHeadwords(indexes, words[0], async () => words.slice(1))
  for (const { dictionaryId, calls } of indexes) {
    const { groups } = result.dictionaries.get(dictionaryId)
    const { requests } = buildRecordRequests(groups)
    assert.deepEqual(calls, [words])
    assert.deepEqual(
      requests.map((item) => item.locator[0]),
      [0, 1, 2]
    )
    assert.deepEqual(
      requests.map((item) => item.headword),
      words
    )
  }
})

test('aggregate preserves all records in MDX order without changing the preferred spelling', async () => {
  const { lookupDictionaryHeadwords } = load('src/main/lookup-dictionary-headwords.ts')
  const { buildRecordRequests } = load('src/main/dictionary-records.ts')
  const matches = ['Go', 'go', 'go'].map((keyText, i) => ({
    keyText,
    normalizedKey: 'go',
    keyOrdinal: BigInt(i),
    locator: Buffer.from([i])
  }))
  const index = { exactBatch: async () => [[], [matches[1], matches[2], matches[0]]] }
  const result = await lookupDictionaryHeadwords([{ dictionaryId: 1, index }], 'went', async () => [
    'go'
  ])
  const { groups, headwords } = result.dictionaries.get(1)
  const { requests } = buildRecordRequests(groups)
  assert.deepEqual(
    requests.map(({ locator }) => locator[0]),
    [0, 1, 2]
  )
  assert.deepEqual(headwords, ['go'])
  assert.equal(groups[0][0].keyText, 'go')
})
