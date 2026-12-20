/* eslint-disable @typescript-eslint/no-empty-function */
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { runInNewContext } = require('node:vm')
const { buildSync, transformSync } = require('esbuild')

const root = path.resolve(__dirname, '../..')

function load(entry, globals) {
  const { outputFiles } = buildSync({
    absWorkingDir: root,
    entryPoints: [entry],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    packages: 'external',
    write: false
  })
  const module = { exports: {} }
  runInNewContext(outputFiles[0].text, { module, require, process, ...globals })
  return module.exports
}

function createRenderer() {
  const { useAutoPronounce, resetAutoPronounce } = load(
    'src/renderer/src/hooks/use-auto-pronounce.ts',
    {
      require: (id) => (id === 'react' ? { useEffect: (effect) => effect() } : require(id))
    }
  )
  const spoken = []
  const canceled = []
  const tts = {
    speak(word, _listener, options) {
      assert.equal(options.trigger, 'auto')
      spoken.push(word)
      return () => canceled.push(word)
    }
  }
  return {
    spoken,
    canceled,
    resetAutoPronounce,
    render: ({ word, autoPronounce, requestId }) =>
      useAutoPronounce(tts, word, autoPronounce, requestId)
  }
}

test('route remounts keep pronunciation history and popup hide resets only the popup', () => {
  const main = createRenderer()
  const popup = createRenderer()
  const apple = { word: 'apple', autoPronounce: true }
  main.render(apple)
  popup.render(apple)
  popup.resetAutoPronounce()
  popup.render(apple)
  main.render({ ...apple, autoPronounce: false })
  main.render(apple)
  assert.deepEqual(main.spoken, ['apple'])
  assert.deepEqual(main.canceled, [])
  assert.deepEqual(popup.spoken, ['apple', 'apple'])
  assert.deepEqual(popup.canceled, ['apple'])
  main.render({ word: 'pear', autoPronounce: false })
  assert.deepEqual(main.canceled, ['apple'])
  main.render({ word: 'pear', autoPronounce: true })
  main.render(apple)
  assert.deepEqual(main.spoken, ['apple', 'pear', 'apple'])
})

test('context AI and dictionary return do not replay or interrupt the same word', async () => {
  const { action, lookup, requests, updates } = createPopupFixture()
  await lookup()
  action.showContextLookup(updates.at(-1).requestId)
  requests[0].resolve({ wordMeaning: '苹果' })
  await nextTurn()
  action.returnToDictionary(updates.at(-1).requestId)
  const renderer = createRenderer()
  updates.forEach(renderer.render)
  assert.deepEqual(renderer.spoken, ['apple'])
  assert.deepEqual(renderer.canceled, [])
})

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

const selection = {
  word: 'apple',
  sentence: 'An apple fell.',
  context: 'An apple fell. The basket was full.'
}
const nextTurn = () => new Promise(setImmediate)

function createPopupFixture() {
  const filename = path.join(root, 'src/main/action/selection-explanation.ts')
  const { code } = transformSync(readFileSync(filename, 'utf8'), { loader: 'ts', format: 'cjs' })
  const imports = {
    '../../shared/selection-explanation': { SELECTION_EXPLANATION_MAX_WORD_LENGTH: 200 },
    '../lib/dictionary-note-source': { loadDictionaryNotePage: (view, url) => view.loadURL(url) },
    '../dictionary-entry-url': { createDictionaryEntryUrl: (id, word) => `${id}/${word}` }
  }
  const compiled = { exports: {} }
  new Function('module', 'exports', 'require', code)(
    compiled,
    compiled.exports,
    (id) => imports[id] ?? {}
  )

  const updates = []
  const requests = []
  const streams = []
  const entryLoads = []
  const config = { aiLookup: { enabled: true }, tts: { autoPronounceOnLookup: true } }

  const window = {
    isDestroyed: () => false,
    isVisible: () => true,
    webContents: {
      send(channel, payload) {
        if (channel !== 'selection-explanation:update') return
        updates.push(payload)
        if (payload.mode === 'dictionary' && payload.state === 'loading') {
          queueMicrotask(() => action.markLoadingReady(payload.requestId))
        }
      }
    }
  }
  const view = {
    webContents: new EventEmitter(),
    hide() {},
    show() {},
    async loadURL(url) {
      entryLoads.push(url)
      this.url = url
      this.webContents.emit('dom-ready')
    }
  }
  view.webContents.getURL = () => view.url
  const result = {
    dictionaries: [
      { dictionaryId: '1', dictionaryName: 'First', dictionaryIconUrl: null },
      { dictionaryId: '2', dictionaryName: 'Second', dictionaryIconUrl: null }
    ]
  }
  const runtime = {
    appConfig: { load: () => config },
    dbService: {
      lookupDictionaryEntryGroup: async () => result,
      listReadyDictionaries: async () => [],
      recordQueryHistory: async () => {}
    },
    windowManager: {
      selectionExplanationWindow: window,
      selectionExplanationView: view,
      hideOcrHighlight() {},
      setSelectionExplanationSwitcherVisible() {},
      isSelectionExplanationPinned: () => true
    },
    aiLookupService: {
      start(_id, messages, _target, onEvent) {
        streams.push({ word: messages[0].content, onEvent })
      },
      explainOcrContext(_id, input) {
        const response = deferred()
        requests.push({ input, ...response })
        return response.promise
      },
      cancel() {}
    }
  }
  const action = new compiled.exports.SelectionExplanationAction(runtime)
  action.initializeExplanationWindow = () => window
  action.explanationLoaded = true
  const lookup = (word = selection.word) =>
    action.showExplanation(
      word,
      undefined,
      undefined,
      false,
      word === selection.word ? selection : undefined
    )

  return { action, config, entryLoads, lookup, requests, result, runtime, streams, updates, view }
}

test('older settings default to silence and preserve the saved pronunciation choice', (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'dictol-pronunciation-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const configPath = path.join(directory, 'config.json')
  const { AppConfigStore } = load('src/main/app-config.ts', {
    require: (id) => (id === 'electron' ? {} : require(id))
  })
  const store = new AppConfigStore(configPath)
  assert.equal(store.load().tts.autoPronounceOnLookup, false)

  writeFileSync(configPath, JSON.stringify({ tts: { engine: 'system', systemVoiceUri: 'voice' } }))
  const config = store.load()

  assert.equal(config.tts.autoPronounceOnLookup, false)
  store.save({ ...config, tts: { ...config.tts, autoPronounceOnLookup: true } })
  const saved = new AppConfigStore(configPath).load().tts
  assert.equal(saved.autoPronounceOnLookup, true)
  assert.equal(saved.systemVoiceUri, 'voice')

  store.save({ ...config, tts: { ...saved, autoPronounceOnLookup: false } })
  assert.equal(new AppConfigStore(configPath).load().tts.autoPronounceOnLookup, false)
})

test('only automatic system speech waits and pending speech can be canceled', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const spoken = []
  const window = new EventTarget()
  window.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text
    }
  }
  window.speechSynthesis = Object.assign(new EventTarget(), {
    getVoices: () => [{ localService: true, lang: 'en', default: true }],
    speak: ({ text }) => spoken.push(text),
    cancel() {}
  })
  let engine = 'system'
  const ipcRenderer = {
    invoke(channel, id, text) {
      if (channel === 'tts:get-config') return Promise.resolve({ engine })
      assert.equal(channel, 'tts:synthesize')
      spoken.push(text)
      return deferred().promise
    }
  }
  const { createTtsPlayback } = load('src/preload/tts.ts', {
    require: (id) => (id === 'electron' ? { ipcRenderer } : require(id)),
    window,
    document: new EventTarget(),
    SpeechSynthesisUtterance: window.SpeechSynthesisUtterance,
    crypto,
    setTimeout,
    clearTimeout
  })
  const playback = createTtsPlayback()
  const auto = async (word) => {
    playback.speak(word, () => {}, { trigger: 'auto' })
    await nextTurn()
  }
  await auto('old')
  t.mock.timers.tick(100)
  await auto('new')
  t.mock.timers.tick(149)
  await nextTurn()
  assert.deepEqual(spoken, [])
  t.mock.timers.tick(1)
  await nextTurn()
  assert.deepEqual(spoken, ['new'])

  await auto('pending')
  playback.speak('manual', () => {})
  await nextTurn()
  assert.deepEqual(spoken, ['new', 'manual'])
  await auto('hidden')
  window.dispatchEvent(new Event('pagehide'))
  t.mock.timers.tick(150)
  await nextTurn()
  assert.deepEqual(spoken, ['new', 'manual'])

  engine = 'elevenlabs'
  await auto('online')
  assert.deepEqual(spoken, ['new', 'manual', 'online'])
})

test('cleanup for an old lookup leaves the newer playback active', async () => {
  const config = deferred()
  const { createTtsPlayback } = load('src/preload/tts.ts', {
    require: (id) =>
      id === 'electron' ? { ipcRenderer: { invoke: () => config.promise } } : require(id),
    window: new EventTarget(),
    document: new EventTarget()
  })
  const states = []
  const playback = createTtsPlayback()
  const cancelOld = playback.speak('first', (state) => states.push(['first', state]))
  const cancelNew = playback.speak('second', (state) => states.push(['second', state]))

  assert.equal(typeof cancelOld, 'function')
  assert.equal(typeof cancelNew, 'function')
  cancelOld()
  assert.deepEqual(states, [
    ['first', 'waiting'],
    ['first', 'aborted'],
    ['second', 'waiting']
  ])

  cancelNew()
  config.resolve(null)
  await nextTurn()
  assert.deepEqual(states.at(-1), ['second', 'aborted'])
  assert.equal(states.length, 4)
})

test('a newly loaded popup dictionary pronounces only once and switching dictionaries stays silent', async () => {
  const { action, config, lookup, updates } = createPopupFixture()
  config.tts.autoPronounceOnLookup = false
  await lookup()
  assert.deepEqual(
    updates.filter(({ autoPronounce }) => autoPronounce),
    []
  )

  config.tts.autoPronounceOnLookup = true
  await lookup('pear')
  action.selectExplanationDictionary('2')
  await nextTurn()
  assert.equal(updates.at(-1).activeDictionaryId, '2')
  assert.equal(updates.at(-1).state, 'content')
  assert.deepEqual(
    updates
      .filter(({ autoPronounce }) => autoPronounce)
      .map(({ word, activeDictionaryId }) => [word, activeDictionaryId]),
    [['pear', '1']]
  )
})

test('restoring a cached dictionary after AI stays silent', async () => {
  const { action, entryLoads, lookup, streams, updates } = createPopupFixture()
  await lookup()
  action.showAiForCurrentWord()
  streams[0].onEvent({ type: 'delta', text: 'A fruit.' })
  streams[0].onEvent({ type: 'done' })
  const ai = updates.at(-1)
  assert.equal(ai.mode, 'ai')
  assert.equal(ai.complete, true)
  assert.ok(!ai.autoPronounce)

  action.returnToDictionary(ai.requestId)
  const restored = updates.at(-1)
  assert.equal(restored.mode, 'dictionary')
  assert.equal(restored.state, 'content')
  assert.ok(!restored.autoPronounce)
  assert.deepEqual(entryLoads, ['1/apple'])
  assert.deepEqual(
    updates.filter(({ autoPronounce }) => autoPronounce).map(({ word }) => word),
    ['apple']
  )
})

test('AI context lookup requests pronunciation only for a successful current result with the setting on', async () => {
  const { action, config, lookup, requests, updates } = createPopupFixture()
  for (const { enabled, outcome } of [
    { enabled: false, outcome: 'success' },
    { enabled: true, outcome: 'error' },
    { enabled: true, outcome: 'stale' },
    { enabled: true, outcome: 'success' }
  ]) {
    config.tts.autoPronounceOnLookup = enabled
    await lookup()
    action.showContextLookup(updates.at(-1).requestId)
    const request = requests.at(-1)
    assert.ok(request)
    assert.deepEqual(request.input, selection)
    if (outcome === 'error') {
      request.reject(new Error('AI failed'))
    } else {
      if (outcome === 'stale') await lookup('pear')
      request.resolve({ wordMeaning: '苹果' })
    }
    await nextTurn()
  }

  const contextUpdates = updates.filter(({ mode }) => mode === 'ocr-ai')
  assert.ok(contextUpdates.some(({ state }) => state === 'error'))
  assert.deepEqual(
    contextUpdates
      .filter(({ autoPronounce }) => autoPronounce)
      .map(({ word, state }) => [word, state]),
    [['apple', 'content']]
  )
})

test('an old dictionary lookup and a miss do not pronounce stale or missing words', async () => {
  const { lookup, result, runtime, updates } = createPopupFixture()
  const old = deferred()
  runtime.dbService.lookupDictionaryEntryGroup = async (word) => {
    if (word === 'apple') return old.promise
    return word === 'missing' ? null : result
  }

  const pending = lookup()
  await nextTurn()
  await lookup('pear')
  old.resolve(result)
  await pending
  await lookup('missing')

  assert.equal(updates.at(-1).state, 'empty')
  assert.deepEqual(
    updates.filter(({ autoPronounce }) => autoPronounce).map(({ word }) => word),
    ['pear']
  )
})

test('pinned ordinary AI pronounces new selections at done and ignores stale or failed streams', async () => {
  const { action, lookup, streams, updates } = createPopupFixture()
  await lookup()
  action.showAiForCurrentWord()

  const select = (word) =>
    action.lookupSelection(word, {}, Promise.resolve(undefined), () => true, undefined, {
      preserveMode: true
    })

  await select('pear')
  await select('orange')
  assert.deepEqual(
    streams.map(({ word }) => word),
    ['apple', 'pear', 'orange']
  )
  streams[1].onEvent({ type: 'done' })
  streams[2].onEvent({ type: 'delta', text: 'An orange is citrus.' })
  assert.ok(!updates.at(-1).autoPronounce)
  streams[2].onEvent({ type: 'done' })
  await select('plum')
  streams[3].onEvent({ type: 'error', message: 'AI failed' })
  assert.equal(updates.at(-1).state, 'error')
  assert.deepEqual(
    updates
      .filter(({ mode, autoPronounce }) => mode === 'ai' && autoPronounce)
      .map(({ word, complete }) => [word, complete]),
    [['orange', true]]
  )
})

test('returning to an uncached dictionary after ordinary AI keeps the lookup silent', async () => {
  const { action, entryLoads, lookup, result, runtime, streams, updates } = createPopupFixture()
  const searchedWords = []
  const recordedWords = []
  runtime.dbService.lookupDictionaryEntryGroup = async (word) => {
    searchedWords.push(word)
    return result
  }
  runtime.dbService.recordQueryHistory = async (word) => {
    recordedWords.push(word)
  }

  await lookup()
  action.showAiForCurrentWord()
  await action.lookupSelection('pear', {}, Promise.resolve(undefined), () => true, undefined, {
    preserveMode: true
  })
  const stream = streams.at(-1)
  assert.equal(stream.word, 'pear')
  stream.onEvent({ type: 'delta', text: 'A fruit.' })
  stream.onEvent({ type: 'done' })

  const ai = updates.at(-1)
  assert.equal(ai.mode, 'ai')
  assert.equal(ai.word, 'pear')
  assert.equal(ai.autoPronounce, true)

  action.returnToDictionary(ai.requestId)
  await nextTurn()

  const restored = updates.at(-1)
  assert.equal(restored.mode, 'dictionary')
  assert.equal(restored.state, 'content')
  assert.equal(restored.word, 'pear')
  assert.deepEqual(entryLoads, ['1/apple', '1/pear'])
  assert.deepEqual(searchedWords, ['apple', 'pear'])
  assert.deepEqual(recordedWords, ['apple', 'pear'])
  const renderer = createRenderer()
  updates.forEach(renderer.render)
  assert.deepEqual(renderer.spoken, ['apple', 'pear'])
})
