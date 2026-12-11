/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { transformSync } = require('esbuild')

const filename = path.resolve(__dirname, '../../src/main/action/double-copy-lookup.ts')
const source = 'editor'
const group = { word: 'hello', dictionaries: [{ dictionaryId: '1' }] }
const context = { word: 'hello', sentence: 'Say hello.', context: 'Say hello. Next sentence.' }

function setup({ match = group, contextAvailable = true, platform = 'darwin', ready = true } = {}) {
  const popups = []
  const query = []
  const contextReads = []
  const listeners = []
  let state = { source, sequence: 1 }
  let text = 'hello'
  let afterRead
  let stops = 0
  const mocks = {
    '@dictol/accessibility-native': {
      startDoubleCopyMonitor: (listener) => {
        listeners.push(listener)
        return ready
      },
      stopDoubleCopyMonitor: () => stops++,
      getCopyState: () => state
    },
    electron: {
      clipboard: {
        readText: async () => {
          const value = text
          afterRead?.()
          return value
        }
      }
    },
    '../../shared/selection-explanation': { SELECTION_EXPLANATION_MAX_WORD_LENGTH: 200 },
    '../../shared/translation': { TRANSLATION_MAX_TEXT_LENGTH: 10_000 },
    '../accessibility/selection-context': {
      captureCopiedSelectionContext: async (...args) => {
        contextReads.push(args)
        return contextAvailable ? context : undefined
      }
    },
    '../lib/selection-position': {
      createCursorAnchor: () => ({}),
      fitTranslationNearSelection: () => ({})
    }
  }
  const { code } = transformSync(readFileSync(filename, 'utf8'), {
    loader: 'ts',
    format: 'cjs',
    define: { 'process.platform': JSON.stringify(platform) }
  })
  const compiled = new Module(filename, module)
  compiled.require = (id) => mocks[id] ?? require(id)
  compiled._compile(code, filename)
  const action = new compiled.exports.DoubleCopyLookupAction({
    // No selectionHookService: double copy must work without the selection hook.
    dbService: {
      lookupDictionaryEntryGroup: async (...args) => {
        query.push(args)
        return match
      }
    },
    selectionDictionaryGroupId: 5,
    actions: {
      explanation: {
        lookupSelection: async (word, _anchor, selectionContext, isCurrent, matchedGroup) => {
          const result = await selectionContext
          if (isCurrent()) popups.push(['dictionary', word, result, matchedGroup])
        }
      },
      translation: { showSelection: (value) => popups.push(['translation', value]) }
    }
  })
  return {
    action,
    popups,
    query,
    contextReads,
    listeners,
    stops: () => stops,
    baseline: () => ({ ...state }),
    emit: (baseline) => listeners.at(-1)(baseline),
    copy: (value, copySource = state.source) => {
      state = { source: copySource, sequence: state.sequence + 1 }
      text = value
    },
    afterRead: (callback) => {
      afterRead = callback
    }
  }
}

const nextTurn = () => new Promise(setImmediate)

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: fresh copies of identical text open the matched group with context`, async () => {
    const { action, popups, query, contextReads, baseline, emit, copy } = setup({ platform })
    assert.equal(action.setEnabled(true), true)
    for (let i = 0; i < 2; i++) {
      const first = baseline()
      copy('“hello!”')
      emit(first)
      await nextTurn()
    }
    assert.deepEqual(query, [
      ['hello', 5],
      ['hello', 5]
    ])
    assert.deepEqual(contextReads, [
      ['“hello!”', 'hello'],
      ['“hello!”', 'hello']
    ])
    assert.deepEqual(popups, Array(2).fill(['dictionary', 'hello', context, group]))
  })

  test(`${platform}: no fresh write leaves the old clipboard alone`, async () => {
    const { action, popups, query, baseline, emit } = setup({ platform })
    action.setEnabled(true)
    emit(baseline())
    await delay(180)
    assert.deepEqual(query, [])
    assert.deepEqual(popups, [])
  })
}

test('uses complete text for translation on a miss or multiple words without reading context', async () => {
  const { action, popups, query, contextReads, baseline, emit, copy } = setup({ match: null })
  action.setEnabled(true)
  for (const value of ['unknown!', 'hello world']) {
    const first = baseline()
    copy(value)
    emit(first)
    await nextTurn()
  }
  assert.deepEqual(query, [['unknown', 5]])
  assert.deepEqual(contextReads, [])
  assert.deepEqual(popups, [
    ['translation', 'unknown!'],
    ['translation', 'hello world']
  ])
})

test('rejects changing clipboard reads and cancels pending work when disabled', async () => {
  const { action, popups, baseline, emit, copy, afterRead } = setup()
  action.setEnabled(true)
  const first = baseline()
  copy('hello')
  afterRead(() => copy('different words'))
  emit(first)
  await nextTurn()
  assert.deepEqual(popups, [])
  action.setEnabled(false)
  afterRead(undefined)
  await delay(20)
  assert.deepEqual(popups, [])
})

test('waits for a delayed copy and shows dictionary hits without readable context', async () => {
  const { action, popups, baseline, emit, copy } = setup({ contextAvailable: false })
  action.setEnabled(true)
  emit(baseline())
  await nextTurn()
  assert.deepEqual(popups, [])
  copy('hello')
  await delay(40)
  assert.deepEqual(popups, [['dictionary', 'hello', undefined, group]])
})

test('Windows delayed rendering can advance the clipboard sequence during the first read', async () => {
  const { action, popups, baseline, emit, copy, afterRead } = setup({ platform: 'win32' })
  action.setEnabled(true)
  afterRead(() => {
    afterRead(undefined)
    copy('hello')
  })
  emit(baseline())
  await delay(40)
  assert.equal(popups.length, 1)
})

test('foreground changes cancel a pending lookup', async () => {
  const { action, popups, query, baseline, emit, copy } = setup()
  action.setEnabled(true)
  emit(baseline())
  copy('hello', 'another editor')
  await delay(40)
  assert.deepEqual(query, [])
  assert.deepEqual(popups, [])
})

test('suspending stops the native session and rejects queued callbacks after resuming', async () => {
  const { action, popups, listeners, stops, baseline, emit, copy } = setup()
  action.setEnabled(true)
  const previous = listeners[0]
  const first = baseline()
  action.setSuspended(true)
  assert.equal(stops(), 1)
  copy('hello')
  previous(first)
  action.setSuspended(false)
  previous(first)
  await nextTurn()
  assert.deepEqual(popups, [])
  emit(first)
  await nextTurn()
  assert.equal(popups.length, 1)
  action.setEnabled(false)
  action.setSuspended(true)
  action.setSuspended(false)
  assert.equal(listeners.length, 2)
  assert.equal(stops(), 2)
})

test('reports native startup failure and ignores its callbacks', async () => {
  const { action, popups, baseline, emit, copy } = setup({ ready: false })
  assert.equal(action.setEnabled(true), false)
  const first = baseline()
  copy('hello')
  emit(first)
  await nextTurn()
  assert.deepEqual(popups, [])
})

test('empty, non-word and oversized text do not open a popup', async () => {
  const { action, popups, baseline, emit, copy } = setup()
  action.setEnabled(true)
  for (const value of ['', '...', 'a'.repeat(10_001)]) {
    const first = baseline()
    copy(value)
    emit(first)
    await nextTurn()
  }
  action.setEnabled(false)
  assert.deepEqual(popups, [])
})
