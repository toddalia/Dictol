/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { DidxCancelToken, DidxIndex } from '@dictol/mdict-native'

const require = createRequire(import.meta.url)
const ts = require('typescript')

async function loadDidxQueryService() {
  const filename = path.resolve(import.meta.dirname, '../../../src/main/didx-query-service.ts')
  const source = await readFile(filename, 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const mod = { exports: {} }
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', compiled)
  fn(mod.exports, require, mod, filename, path.dirname(filename))
  return mod.exports
}

test('normalCandidates matches independent exact + loose + prefix through N-API', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dictol-didx-opt-'))
  try {
    const indexPath = path.join(dir, 'index.didx')
    const words = [
      'apple',
      'Apple',
      'apple',
      'ápple',
      'app-le',
      'app',
      'apply',
      'application',
      'café',
      'cafe',
      'a-b',
      'ab',
      '中文',
      '中文词典'
    ]
    await DidxIndex.build(
      words.map((keyText, ordinal) => ({ keyText, locator: Buffer.from(`loc:${ordinal}`) })),
      100n,
      indexPath
    )
    const index = DidxIndex.open(indexPath)
    try {
      for (const query of ['apple', 'Apple', 'café', 'cafe', 'a-b', 'app', '中文', 'missing']) {
        for (const limit of [0, 1, 3, 50]) {
          const [exact, loose, prefix, combined] = await Promise.all([
            index.exact(query).then((m) => m.slice(0, limit)),
            index.loose(query, limit),
            index.prefix(query, limit),
            index.normalCandidates(query, limit)
          ])
          assert.deepEqual(combined, [...exact, ...loose, ...prefix], `${query}:${limit}`)
        }
      }
    } finally {
      assert.equal(index.close(), true)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('DidxCancelToken cancels native queries cleanly and allows immediate close', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dictol-didx-cancel-'))
  try {
    const indexPath = path.join(dir, 'index.didx')
    const entries = []
    for (let i = 0; i < 4000; i++) {
      entries.push({ keyText: `word${String(i).padStart(5, '0')}`, locator: Buffer.from([1, 2]) })
    }
    await DidxIndex.build(entries, 101n, indexPath)
    const index = DidxIndex.open(indexPath)
    try {
      const token = new DidxCancelToken()
      assert.equal(token.isCancelled, false)
      token.cancel()
      assert.equal(token.isCancelled, true)

      await assert.rejects(
        () => index.exact('word00010', 10, token),
        (error) => error && error.code === 'Cancelled'
      )
      await assert.rejects(
        () => index.loose('word00010', 10, token),
        (error) => error && error.code === 'Cancelled'
      )
      await assert.rejects(
        () => index.prefix('word', 10, token),
        (error) => error && error.code === 'Cancelled'
      )
      await assert.rejects(
        () => index.normalCandidates('word', 50, token),
        (error) => error && error.code === 'Cancelled'
      )
      await assert.rejects(
        () => index.fuzzy('wxyz', 2, 50, token),
        (error) => error && error.code === 'Cancelled'
      )
      await assert.rejects(
        () => index.wildcard('w*999', 50, token),
        (error) => error && error.code === 'Cancelled'
      )

      const fresh = new DidxCancelToken()
      const hits = await index.normalCandidates('word00010', 10, fresh)
      assert.equal(hits[0]?.keyText, 'word00010')
    } finally {
      assert.equal(index.close(), true)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('DidxQueryService stops dispatching remaining dictionaries and skips fuzzy on abort', async () => {
  const { DidxQueryService, withDidxAbortSignal } = await loadDidxQueryService()
  const controller = new AbortController()
  let normalCalls = 0
  let fuzzyCalls = 0
  const dictionaries = Array.from({ length: 12 }, (_, i) => ({
    dictionaryId: i + 1,
    index: {
      async exact() {
        return []
      },
      async loose() {
        return []
      },
      async prefix() {
        return []
      },
      async normalCandidates(_query, _limit, cancelToken) {
        normalCalls += 1
        if (normalCalls === 1) controller.abort()
        await new Promise((resolve) => setTimeout(resolve, 5))
        if (cancelToken?.isCancelled) {
          const err = new Error('DIDX query cancelled')
          err.code = 'Cancelled'
          throw err
        }
        return []
      },
      async fuzzy() {
        fuzzyCalls += 1
        return []
      },
      async wildcard() {
        return []
      },
      async candidates() {
        return []
      }
    }
  }))

  const service = new DidxQueryService(dictionaries, 2)
  const result = await withDidxAbortSignal(
    controller.signal,
    () => new DidxCancelToken(),
    (options) => service.candidate('missing', 50, options)
  )
  assert.deepEqual(result, [])
  assert.equal(fuzzyCalls, 0)
  assert.ok(normalCalls < dictionaries.length, `expected early stop, got ${normalCalls} calls`)
})

test('fuzzy and wildcard hot paths preserve exact match semantics and ordering', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'dictol-didx-fw-'))
  try {
    const indexPath = path.join(dir, 'index.didx')
    const words = [
      'apple',
      'Apple',
      'ápple',
      'app-le',
      'apply',
      'ample',
      'application',
      'a-b',
      'a.b',
      'ab',
      'a?b',
      'a*b',
      'café',
      'cafe',
      'hello',
      'help',
      'zebra',
      'zenith',
      'zoology',
      '中文',
      '中心',
      '中文词典'
    ]
    await DidxIndex.build(
      words.map((keyText, ordinal) => ({ keyText, locator: Buffer.from(`loc:${ordinal}`) })),
      102n,
      indexPath
    )
    const index = DidxIndex.open(indexPath)
    try {
      const fuzzyApplf = await index.fuzzy('applf', 2, 10)
      assert.deepEqual(
        fuzzyApplf.map((m) => [m.keyText, m.distance]),
        [
          ['apple', 1],
          ['apply', 1]
        ]
      )
      const fuzzyZoolgy = await index.fuzzy('zoolgy', 2, 10)
      assert.deepEqual(
        fuzzyZoolgy.map((m) => [m.keyText, m.distance]),
        [['zoology', 1]]
      )
      assert.deepEqual(await index.fuzzy('zzqvx', 2, 10), [])

      const wcQuestion = await index.wildcard('a?b', 20)
      assert.deepEqual(
        wcQuestion.map((m) => m.keyText),
        ['a*b', 'a-b', 'a.b', 'a?b']
      )
      const wcEscapedQ = await index.wildcard('a\\?b', 20)
      assert.deepEqual(
        wcEscapedQ.map((m) => m.keyText),
        ['a?b']
      )
      const wcEscapedStar = await index.wildcard('a\\*b', 20)
      assert.deepEqual(
        wcEscapedStar.map((m) => m.keyText),
        ['a*b']
      )
      const wcSuffix = await index.wildcard('a*tion', 20)
      assert.deepEqual(
        wcSuffix.map((m) => m.keyText),
        ['application']
      )
      assert.deepEqual(await index.wildcard('a*zzqx', 20), [])
      const wcCjk = await index.wildcard('中*', 20)
      assert.deepEqual(
        wcCjk.map((m) => m.keyText),
        ['中心', '中文', '中文词典']
      )
    } finally {
      assert.equal(index.close(), true)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
