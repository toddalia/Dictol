/* eslint-disable @typescript-eslint/no-empty-function */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { test } = require('node:test')
const esbuild = require('esbuild')

async function load(file, mocks, platform = process.platform) {
  const filename = path.resolve(__dirname, '../../src', file)
  const output = await esbuild.transform(fs.readFileSync(filename, 'utf8'), {
    loader: 'ts',
    define: { 'process.platform': JSON.stringify(platform) },
    format: 'cjs',
    supported: { 'dynamic-import': false }
  })
  const compiled = new Module(filename, module)
  compiled.require = (id) => mocks[id] ?? {}
  compiled._compile(output.code, filename)
  return compiled.exports
}

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

const selection = {
  word: 'world',
  sentence: 'Hello world.',
  context: 'Hello world. Next sentence.'
}
const nextTurn = () => new Promise(setImmediate)

async function setup(platform = process.platform) {
  const captureCalls = []
  const { SelectionExplanationAction } = await load(
    'main/action/selection-explanation.ts',
    {
      '../../shared/selection-explanation': { SELECTION_EXPLANATION_MAX_WORD_LENGTH: 200 },
      '../lib/dictionary-note-source': { loadDictionaryNotePage: (view, url) => view.loadURL(url) },
      '../dictionary-entry-url': { createDictionaryEntryUrl: (id, word) => `${id}/${word}` },
      '@dictol/macos-native': { isNativeWindowVisible: (handle) => handle.visible },
      '../output-path': { resolveRendererUrl: (path) => path },
      '../lib/selection-position': {
        createCursorAnchor: () => ({}),
        createWordAnchor: (bounds) => bounds
      },
      '../ocr/ocr': {
        captureTextUnderCursor: async (...args) => {
          captureCalls.push(args)
          args[1]?.()
          return { selection, wordBounds: {} }
        }
      }
    },
    platform
  )
  const requests = [],
    streams = [],
    cancellations = [],
    history = [],
    loads = []
  const config = {
    aiLookup: { enabled: true },
    ocr: { recognitionMode: 'fast' },
    tts: { autoPronounceOnLookup: false }
  }
  const window = {
    webContents: { id: 1 },
    isDestroyed: () => false,
    isVisible: () => true,
    hide() {}
  }
  const view = {
    visible: false,
    webContents: new EventEmitter(),
    hide() {
      this.visible = false
    },
    show() {
      this.visible = true
    },
    async loadURL(url) {
      this.url = url
      loads.push(url)
      this.webContents.emit('dom-ready')
    }
  }
  view.webContents.getURL = () => view.url
  let pinned = true
  const hookRefreshes = []
  const runtime = {
    refreshSelectionHook: () => hookRefreshes.push(pinned),
    appConfig: { load: () => config },
    dbService: {
      lookupDictionaryEntryGroup: async () => ({
        dictionaries: [
          { dictionaryId: '1', dictionaryName: 'First', dictionaryIconUrl: null },
          { dictionaryId: '2', dictionaryName: 'Second', dictionaryIconUrl: null }
        ]
      }),
      listReadyDictionaries: async () => [],
      recordQueryHistory: async (word) => history.push(word)
    },
    windowManager: {
      selectionExplanationWindow: window,
      selectionExplanationView: view,
      hideOcrHighlight() {},
      showOcrHighlight() {},
      setSelectionExplanationSwitcherVisible(visible) {
        this.switcher = visible
      },
      isSelectionExplanationPinned: () => pinned,
      toggleSelectionExplanationPinned: () => (pinned = !pinned),
      resetSelectionExplanationPinned: () => (pinned = false)
    },
    aiLookupService: {
      start(id, messages, target, onEvent) {
        streams.push({ id, messages, target, onEvent })
      },
      explainOcrContext(id, input) {
        const result = deferred()
        requests.push({ id, input, ...result })
        return result.promise
      },
      cancel: (id) => cancellations.push(id)
    }
  }
  const action = new SelectionExplanationAction(runtime)
  action.initializeExplanationWindow = () => window
  action.positionExplanation = () => {}
  action.flushExplanationPayload = () => {
    const payload = action.explanationPayload
    if (payload?.mode === 'dictionary' && payload.state === 'loading') {
      queueMicrotask(() => action.markLoadingReady(payload.requestId))
    }
  }
  const lookup = (context = selection) =>
    action.showExplanation('world', undefined, undefined, true, context)
  return {
    action,
    runtime,
    config,
    requests,
    streams,
    cancellations,
    view,
    history,
    loads,
    captureCalls,
    hookRefreshes,
    lookup
  }
}

test('macOS: opening in main hides the popup without suppressing main window focus', async () => {
  const { action, runtime, lookup } = await setup('darwin')
  const events = []
  runtime.windowManager.selectionExplanationWindow.hide = () => events.push('hide')
  runtime.lookupSelectionInMainWindow = (word, id) => events.push([word, id])
  await lookup()
  action.openInMainWindow()
  assert.deepEqual(events, ['hide', ['world', '1']])
})

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: only real hides reset explanation state and show refreshes subscriptions`, async () => {
    const { action, runtime } = await setup(platform)
    const manager = runtime.windowManager
    const handle = { visible: true }
    const events = []
    const window = Object.assign(new EventEmitter(), manager.selectionExplanationWindow, {
      loadURL: async () => {},
      getNativeWindowHandle() {
        assert.equal(platform, 'darwin')
        return handle
      },
      webContents: Object.assign(new EventEmitter(), {
        id: 1,
        send(channel) {
          events.push(channel)
        },
        setWindowOpenHandler() {}
      })
    })
    manager.createSelectionExplanationWindow = () => window
    manager.hideOcrHighlight = () => events.push('clear')
    delete action.initializeExplanationWindow
    action.configureExplanationView = () => {}
    action.cancelExplanationMove = () => events.push('cancel')
    action.setOnVisibilityChange(() => events.push('refresh'))
    action.initializeExplanationWindow()
    action.beginModalInteraction()
    if (platform === 'darwin') {
      window.emit('hide')
      assert.deepEqual(events, [])
      assert.equal(action.modalInteractions.count, 1)
      window.emit('show')
      assert.deepEqual(events, ['refresh'])
      events.length = 0
    }
    handle.visible = false
    window.emit('hide')
    assert.equal(action.modalInteractions.count, 0)
    assert.deepEqual(events, ['selection-explanation:hide', 'cancel', 'clear', 'refresh'])
    events.length = 0
    window.emit('show')
    assert.deepEqual(events, ['refresh'])
    manager.selectionExplanationWindow.hide = () => events.push('hide')
    action.hideExplanation()
    assert.equal(events.at(-1), 'hide')
    assert.equal(events.filter((event) => event === 'clear').length, 1)
  })
}

test('ordinary AI uses the same dictionary return while preserving the current context', async () => {
  const { action, streams, requests, lookup, loads } = await setup()
  await lookup()
  action.showAiForCurrentWord()
  assert.equal(streams.length, 1)
  assert.equal(action.explanationPayload.mode, 'ai')
  action.returnToDictionary(action.explanationPayload.requestId)
  assert.equal(action.explanationPayload.canShowContextLookup, true)
  assert.deepEqual(loads, ['1/world'])
  streams[0].onEvent({ type: 'delta', text: 'stale' })
  assert.equal(action.explanationPayload.mode, 'dictionary')
  action.showContextLookup(action.explanationPayload.requestId)
  assert.deepEqual(requests[0].input, selection)
  requests[0].resolve({ wordMeaning: 'world' })
  await nextTurn()
})

test('context uses the selected dictionary and restores its loaded view without another lookup', async () => {
  const { action, runtime, requests, cancellations, view, history, loads, lookup } = await setup()
  await lookup()
  const switchLoad = deferred()
  const loadURL = view.loadURL.bind(view)
  view.loadURL = async (url) => {
    await switchLoad.promise
    await loadURL(url)
  }
  action.selectExplanationDictionary('2')
  assert.equal(action.explanationPayload.state, 'refreshing')
  assert.equal(action.explanationPayload.canShowContextLookup, true)
  action.showContextLookup(action.explanationPayload.requestId)
  assert.equal(requests.length, 0)
  switchLoad.resolve()
  await nextTurn()
  assert.equal(action.explanationPayload.canShowContextLookup, true)
  assert.equal(requests.length, 0)
  const id = action.explanationPayload.requestId
  action.showContextLookup(id)
  action.showContextLookup(id)
  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0].input, selection)
  assert.equal(view.visible, false)
  assert.equal(runtime.windowManager.switcher, false)
  assert.equal(action.explanationPayload.canReturnToDictionary, true)
  assert.equal(action.explanationPayload.ocrContext, selection.context)
  action.returnToDictionary(action.explanationPayload.requestId)
  assert.equal(view.visible, true)
  assert.equal(action.explanationPayload.activeDictionaryId, '2')
  assert.equal(action.explanationPayload.pinned, true)
  assert.equal(runtime.windowManager.switcher, true)
  assert.deepEqual(loads, ['1/world', '2/world'])
  assert.deepEqual(history, ['world'])
  assert.deepEqual(cancellations, [requests[0].id])
  requests[0].resolve({ wordMeaning: 'stale' })
  await nextTurn()
  assert.equal(action.explanationPayload.mode, 'dictionary')
})

test('direct context lookup can open the dictionary and switch back with the same context', async () => {
  const { action, requests, cancellations, loads, history, captureCalls } = await setup()
  const firstLookup = action.lookupUnderCursor('ai')
  assert.equal(action.explanationPayload.word, '')
  assert.equal(action.explanationPayload.canReturnToDictionary, false)
  await nextTurn()
  assert.equal(action.explanationPayload.state, 'loading')
  assert.equal(action.explanationPayload.canReturnToDictionary, true)
  assert.deepEqual(loads, [])
  const contextId = action.explanationPayload.requestId
  action.returnToDictionary(contextId)
  action.returnToDictionary(contextId)
  await nextTurn()

  assert.equal(action.explanationPayload.mode, 'dictionary')
  assert.equal(action.explanationPayload.state, 'content')
  assert.equal(action.explanationPayload.canShowContextLookup, true)
  assert.deepEqual(loads, ['1/world'])
  assert.deepEqual(history, ['world'])
  assert.deepEqual(cancellations, [requests[0].id])
  requests[0].resolve({ wordMeaning: 'stale' })
  await firstLookup
  assert.equal(action.explanationPayload.mode, 'dictionary')

  action.showContextLookup(action.explanationPayload.requestId)
  assert.deepEqual(requests[1].input, selection)
  assert.equal(captureCalls.length, 1)
  requests[1].resolve({ wordMeaning: '世界' })
  await nextTurn()
  assert.equal(action.explanationPayload.state, 'content')
})

for (const outcome of ['success', 'error']) {
  test(`empty dictionary can enter context and return after ${outcome}`, async () => {
    const { action, runtime, requests, lookup, view } = await setup()
    runtime.dbService.lookupDictionaryEntryGroup = async () => null
    await lookup()
    assert.equal(action.explanationPayload.state, 'empty')
    action.showContextLookup(action.explanationPayload.requestId)
    if (outcome === 'success') requests[0].resolve({ wordMeaning: '世界' })
    else requests[0].reject(new Error('模型不可用'))
    await nextTurn()
    assert.equal(action.explanationPayload.state, outcome === 'success' ? 'content' : 'error')
    action.returnToDictionary(action.explanationPayload.requestId)
    assert.equal(action.explanationPayload.state, 'empty')
    assert.equal(action.explanationPayload.canShowContextLookup, true)
    assert.equal(view.visible, false)
  })
}

test('same word in a new lookup replaces context and rejects old actions and AI results', async () => {
  const { action, requests, lookup } = await setup()
  await lookup()
  action.showContextLookup(action.explanationPayload.requestId)
  const oldId = action.explanationPayload.requestId
  const other = { ...selection, sentence: 'Another world.', context: 'Another world. New context.' }
  await lookup(other)
  action.returnToDictionary(oldId)
  requests[0].resolve({ wordMeaning: 'old' })
  await nextTurn()
  assert.equal(action.explanationPayload.ocrSentence, other.sentence)
  action.showContextLookup(action.explanationPayload.requestId)
  assert.deepEqual(requests[1].input, other)
  requests[1].resolve({ wordMeaning: 'new' })
  await nextTurn()
  await action.showExplanation('world')
  assert.equal(action.explanationPayload.canShowContextLookup, false)
  assert.equal(action.explanationPayload.ocrContext, undefined)
})

test('new capture, close and disabled AI reject the previous context action', async () => {
  const { action, config, requests, lookup } = await setup()
  await lookup()
  let id = action.explanationPayload.requestId
  action.prepareForOcrCapture()
  action.showContextLookup(id)
  await lookup()
  id = action.explanationPayload.requestId
  action.hideExplanation()
  action.showContextLookup(id)
  await lookup()
  config.aiLookup.enabled = false
  action.showContextLookup(action.explanationPayload.requestId)
  assert.equal(requests.length, 0)
})

test('late selection context cannot replace a newer lookup or a changed selection', async () => {
  const { action, lookup } = await setup()
  const capture = deferred()
  const pending = action.lookupSelection('world', {}, capture.promise, () => true)
  await lookup({ ...selection, sentence: 'New world.' })
  capture.resolve(selection)
  await pending
  assert.equal(action.explanationPayload.ocrSentence, 'New world.')
  await action.lookupSelection('old', {}, Promise.resolve(selection), () => false)
  assert.equal(action.explanationPayload.word, 'world')
})

for (const mode of ['dictionary', 'ai', 'ocr-ai']) {
  test(`pinned selection keeps ${mode} mode and uses the new text and context`, async () => {
    const { action, requests, streams, loads, lookup } = await setup()
    await lookup()
    if (mode === 'ai') action.showAiForCurrentWord()
    if (mode === 'ocr-ai') action.showContextLookup(action.explanationPayload.requestId)
    const oldRequest = requests[0]
    const oldStream = streams[0]
    const context = { word: 'next', sentence: 'The next word.', context: 'The next word. After.' }
    const pending = action.lookupSelection(
      'next',
      {},
      Promise.resolve(context),
      () => true,
      undefined,
      {
        preserveMode: true
      }
    )
    await nextTurn()
    assert.equal(action.explanationPayload.mode, mode)
    assert.equal(action.explanationPayload.word, 'next')
    assert.equal(action.explanationPayload.pinned, true)
    assert.equal(action.explanationPayload.ocrContext, context.context)
    if (mode === 'ocr-ai') {
      assert.deepEqual(requests.at(-1).input, context)
      requests.at(-1).resolve({ wordMeaning: 'new meaning' })
    }
    if (mode === 'ai') {
      assert.equal(streams.at(-1).messages[0].content, 'next')
      streams.at(-1).onEvent({ type: 'delta', text: 'new meaning' })
    }
    await pending
    oldRequest?.resolve({ wordMeaning: 'stale meaning' })
    oldStream?.onEvent({ type: 'delta', text: 'stale meaning' })
    await nextTurn()
    assert.equal(action.explanationPayload.word, 'next')
    assert.notEqual(action.explanationPayload.content, 'stale meaning')
    if (mode !== 'dictionary') {
      action.returnToDictionary(action.explanationPayload.requestId)
      await nextTurn()
      assert.equal(action.explanationPayload.mode, 'dictionary')
      assert.equal(action.explanationPayload.word, 'next')
      assert.equal(action.explanationPayload.ocrContext, context.context)
    }
    assert.deepEqual(loads, ['1/world', '1/next'])
  })
}

test('pinned context mode refreshes the same word in a new range and reports missing context', async () => {
  const { action, requests, lookup } = await setup()
  await lookup()
  action.showContextLookup(action.explanationPayload.requestId)
  const context = {
    ...selection,
    sentence: 'Another world.',
    context: 'Another world. New context.'
  }
  const pending = action.lookupSelection(
    'world',
    {},
    Promise.resolve(context),
    () => true,
    undefined,
    {
      preserveMode: true
    }
  )
  await nextTurn()
  assert.deepEqual(requests[1].input, context)
  requests[1].resolve({ wordMeaning: 'updated' })
  await pending
  await action.lookupSelection('missing', {}, Promise.resolve(undefined), () => true, undefined, {
    preserveMode: true
  })
  assert.equal(action.explanationPayload.mode, 'ocr-ai')
  assert.equal(action.explanationPayload.word, 'missing')
  assert.equal(action.explanationPayload.state, 'error')
  assert.equal(action.explanationPayload.ocrContext, undefined)
  assert.equal(action.explanationPayload.canReturnToDictionary, true)
  assert.equal(requests.length, 2)
  requests[0].resolve({ wordMeaning: 'stale' })
  await nextTurn()
  assert.equal(action.explanationPayload.state, 'error')
})

test('closing a pinned popup restores selection monitoring settings', async () => {
  const { action, hookRefreshes } = await setup()
  action.hideExplanation()
  assert.deepEqual(hookRefreshes, [false])
})

for (const enabled of [true, false]) {
  test(`hover dictionary passes includeContext=${enabled} to the existing capture path`, async () => {
    const { action, config, captureCalls } = await setup()
    config.aiLookup.enabled = enabled
    await action.lookupUnderCursor('dictionary')
    assert.equal(captureCalls[0][0], 'dictionary')
    assert.equal(captureCalls[0][3], enabled)
  })
}

test('optional hover context preserves a word when context is unavailable', async () => {
  const result = { word: 'world', bounds: {} }
  const { captureAccessibleText } = await load('main/ocr/accessibility.ts', {
    '../accessibility/platforms/macos': { readAccessibleTextAtCursor: async () => ({ result }) },
    './ocr-text': { sentenceContextAt: () => null }
  })
  assert.deepEqual((await captureAccessibleText('dictionary', true)).selection, {
    word: 'world',
    sentence: '',
    context: ''
  })
  assert.equal(await captureAccessibleText('ai'), null)
})

for (const platform of ['macos', 'windows']) {
  test(`${platform} forwards optional dictionary context through the existing native parameter`, async () => {
    const calls = []
    const { readAccessibleTextAtCursor } = await load(
      `main/accessibility/platforms/${platform}.ts`,
      {
        '@dictol/accessibility-native': {
          readAccessibleText: async (...args) => {
            calls.push(args)
            return { failure: 'no-text-at-point' }
          }
        },
        electron: {
          screen: {
            getCursorScreenPoint: () => ({ x: 10, y: 20 }),
            dipToScreenPoint: (point) => point
          }
        }
      }
    )
    await readAccessibleTextAtCursor('dictionary', true)
    await readAccessibleTextAtCursor('dictionary', false)
    assert.deepEqual(calls, [
      [10, 20, true],
      [10, 20, false]
    ])
  })
}

test('selection context validates source and the actual range, including repeated words and UTF-16', async () => {
  const { sentenceContextAt } = await load('main/ocr/ocr-text.ts', {})
  const text = '😀 world is here. Another world is there.'
  const start = text.lastIndexOf('world')
  const result = { text, start, end: start + 5, programName: 'Browser' }
  const positions = []
  const { captureSelectionContext } = await load('main/accessibility/selection-context.ts', {
    '@dictol/accessibility-native': {
      readAccessibleSelection: async (...args) => {
        positions.push(args)
        return { result }
      }
    },
    '../ocr/ocr-text': { sentenceContextAt }
  })
  const capture = { text: 'world', programName: 'Browser' }
  assert.equal((await captureSelectionContext(capture)).sentence, 'Another world is there.')
  assert.deepEqual(positions.at(-1), [])
  await captureSelectionContext({ ...capture, posLevel: 1, mousePosEnd: { x: 35, y: 40 } })
  assert.deepEqual(positions.at(-1), process.platform === 'darwin' ? [[{ x: 35, y: 40 }]] : [])
  await captureSelectionContext({
    ...capture,
    posLevel: 3,
    startTop: { x: 12, y: 20 },
    startBottom: { x: 12, y: 40 }
  })
  assert.deepEqual(positions.at(-1), process.platform === 'darwin' ? [[{ x: 12, y: 30 }]] : [])
  await captureSelectionContext({
    ...capture,
    posLevel: 3,
    startTop: { x: 12, y: 0 },
    startBottom: { x: 12, y: 60 },
    mousePosEnd: { x: 30, y: 50 },
    mousePosStart: { x: 20, y: 10 }
  })
  assert.deepEqual(
    positions.at(-1),
    process.platform === 'darwin'
      ? [
          [
            { x: 30, y: 50 },
            { x: 20, y: 10 },
            { x: 12, y: 30 }
          ]
        ]
      : []
  )
  assert.equal(await captureSelectionContext({ ...capture, programName: 'Editor' }), undefined)
  assert.equal(await captureSelectionContext({ ...capture, text: 'other' }), undefined)
  Object.assign(result, { text: 'A world \r\nOther text.', start: 1, end: 10 })
  assert.equal((await captureSelectionContext(capture)).sentence, 'A world')
  result.end = result.text.length + 1
  await assert.rejects(() => captureSelectionContext(capture), /无效的无障碍选区范围/)
  assert.match(
    sentenceContextAt('Before. First\nsecond. After.', 8, 20).sentence,
    /First\nsecond\./
  )
})
