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

function makeIndex(dictionaryId, terms) {
  const exact = async (query) => {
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
  return {
    dictionaryId,
    index: {
      exact,
      async exactMany(queries) {
        return Promise.all(queries.map((query) => this.exact(query)))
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
  const results = await searchDictionaryCandidates(indexes, 'went', 50, resolve)
  assert.deepEqual(
    results.map((m) => m.keyText),
    ['went', 'go', 'walk', 'went at', 'went by', 'wente', '-went']
  )
  assert.deepEqual(
    results.filter((m) => m.isBaseForm).map((m) => m.dictionaryIds),
    [[8, 2], [2]]
  )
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
  assert.deepEqual(
    [...result.dictionaries],
    [
      [8, { exact: true, headwords: ['семью', 'семья'] }],
      [2, { exact: false, headwords: ['семь', 'семья'] }]
    ]
  )
})

test('a phrase query can resolve a phrasal verb headword', async () => {
  const { lookupDictionaryHeadwords } = load('src/main/lookup-dictionary-headwords.ts')
  const indexes = [makeIndex(8, ['go on'])]
  const resolve = async (query) => {
    assert.equal(query, 'went on')
    return ['go on']
  }
  const result = await lookupDictionaryHeadwords(indexes, 'went on', resolve)
  assert.equal(result.word, 'went on')
  assert.deepEqual([...result.dictionaries], [[8, { exact: false, headwords: ['go on'] }]])
  assert.equal(await lookupDictionaryHeadwords(indexes, 'went on!', assert.fail), null)
})

test('a lookup by form preserves the query and every actual headword', async () => {
  const { lookupDictionaryHeadwords } = load('src/main/lookup-dictionary-headwords.ts')
  const result = await lookupDictionaryHeadwords(
    [makeIndex(8, ['сталь', 'стать'])],
    'стали',
    async () => ['сталь', 'стать']
  )
  assert.equal(result.word, 'стали')
  assert.deepEqual([...result.dictionaries], [[8, { exact: false, headwords: ['сталь', 'стать'] }]])
})

test('the normal exact route keeps its match contract when no headword is added', async () => {
  const { lookupDictionaryHeadwords } = load('src/main/lookup-dictionary-headwords.ts')
  const indexes = [makeIndex(8, ['Python'])]
  const result = await lookupDictionaryHeadwords(indexes, 'python', async () => ['python'])
  assert.equal(result.word, 'Python')
  assert.deepEqual([...result.dictionaries], [[8, { exact: true }]])
  assert.equal(await lookupDictionaryHeadwords(indexes, 'unknown'), null)
})

test('case-sensitive analysis preserves the input and exact groups use record identity', async () => {
  const { lookupDictionaryHeadwords } = load('src/main/lookup-dictionary-headwords.ts')
  const calls = []
  const index = {
    async exact(word) {
      calls.push(word)
      const keys = ['германии', 'германий']
      const index = keys.indexOf(word.toLowerCase())
      return [{ keyText: keys[index], keyOrdinal: BigInt(index), normalizedKey: 'германии' }]
    },
    async exactMany(words) {
      return Promise.all(words.map((word) => this.exact(word)))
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
  assert.deepEqual(calls, ['Германии', 'германий'])
  assert.equal(result.word, 'Германии')
  assert.deepEqual(result.dictionaries.get(2).headwords, ['германии', 'германий'])
})

test('variants are queried in batches of 32, up to 64 forms, and equivalent exact hits keep the first spelling', async () => {
  const { lookupDictionaryHeadwords } = load('src/main/lookup-dictionary-headwords.ts')
  const forms = ['Straße', 'STRASSE', ...Array.from({ length: 33 }, (_, i) => `w${i}`)]
  const batches = []
  const createMatch = (keyText) => ({ keyText, keyOrdinal: BigInt(forms.indexOf(keyText)) })
  const index = {
    async exact() {
      return []
    },
    async exactMany(queries) {
      batches.push([...queries])
      return queries.map((word) => {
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
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [32, 3]
  )
  const headwords = result.dictionaries.get(2).headwords
  assert.equal(headwords[0], 'Straße')
  assert.equal(headwords.includes('STRASSE'), false)
  assert.equal(headwords.includes('w32'), true)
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
