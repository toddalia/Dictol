/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { readFileSync } = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const { setTimeout: delay } = require('node:timers/promises')
const { transformSync } = require('esbuild')

const filename = path.resolve(__dirname, '../../src/main/action/double-copy-lookup.ts')
const { code } = transformSync(readFileSync(filename, 'utf8'), { loader: 'ts', format: 'cjs' })
const source = 'editor'
const group = { word: 'hello', dictionaries: [{ dictionaryId: '1' }] }
const context = { word: 'hello', sentence: 'Say hello.', context: 'Say hello. Next sentence.' }

function setup({ match = group, contextAvailable = true } = {}) {
  const events = new EventEmitter()
  const popups = []
  const query = []
  const contextReads = []
  let state = { source, sequence: 1 }
  let text = 'hello'
  let afterRead
  const mocks = {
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
  const compiled = new Module(filename, module)
  compiled.require = (id) => mocks[id] ?? require(id)
  compiled._compile(code, filename)
  const subscribe = (name) => (callback) => {
    events.on(name, callback)
    return () => events.off(name, callback)
  }
  const action = new compiled.exports.DoubleCopyLookupAction({
    selectionHookService: {
      getStatus: () => ({ running: true }),
      setCopySamplingEnabled: () => true,
      getCopyState: () => state,
      onKeyDown: subscribe('down'),
      onKeyUp: subscribe('up'),
      onMouseDown: subscribe('mouse')
    },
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
  const push = (timestampMs, copySource = state.source) => {
    events.emit('down', { uniKey: 'c', copySample: { ...state, source: copySource, timestampMs } })
  }
  const release = () => events.emit('up', { uniKey: 'c' })
  return {
    action,
    popups,
    query,
    contextReads,
    push,
    release,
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

test('fresh copies of identical text both open the matched group and use selection context', async () => {
  const testCase = setup()
  const { action, popups, query, contextReads, push, release, copy } = testCase
  action.setEnabled(true)
  for (const timestamp of [0, 600]) {
    push(timestamp)
    copy('“hello!”')
    release()
    push(timestamp + 300)
    copy('“hello!”')
    release()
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

test('one press, repeat events, slow pairs and a pair with no fresh write leave the old text alone', async () => {
  const { action, popups, query, push, release } = setup()
  action.setEnabled(true)
  push(0)
  push(75)
  release()
  push(301)
  release()
  assert.deepEqual(popups, [])
  push(400)
  release()
  await delay(180)
  assert.deepEqual(query, [])
  assert.deepEqual(popups, [])
})

test('uses complete text for translation on a miss or multiple words, without capturing context', async () => {
  const { action, popups, query, contextReads, push, release, copy } = setup({ match: null })
  action.setEnabled(true)
  for (const [timestamp, value] of [
    [0, 'unknown!'],
    [500, 'hello world']
  ]) {
    push(timestamp)
    release()
    push(timestamp + 100)
    copy(value)
    release()
    await nextTurn()
  }
  assert.deepEqual(query, [['unknown', 5]])
  assert.deepEqual(contextReads, [])
  assert.deepEqual(popups, [
    ['translation', 'unknown!'],
    ['translation', 'hello world']
  ])
})

test('rejects a changing read and cancels pending work when disabled', async () => {
  const { action, popups, push, release, copy, afterRead } = setup()
  action.setEnabled(true)
  push(0)
  release()
  push(100)
  copy('hello')
  afterRead(() => copy('different words'))
  release()
  await nextTurn()
  assert.deepEqual(popups, [])
  action.setEnabled(false)
  afterRead(undefined)
  await delay(20)
  assert.deepEqual(popups, [])
})

test('waits for a delayed copy and still shows a dictionary hit without readable context', async () => {
  const { action, popups, push, release, copy } = setup({ contextAvailable: false })
  action.setEnabled(true)
  push(0)
  release()
  push(100)
  release()
  await nextTurn()
  assert.deepEqual(popups, [])
  copy('hello')
  await delay(40)
  assert.deepEqual(popups, [['dictionary', 'hello', undefined, group]])
})
