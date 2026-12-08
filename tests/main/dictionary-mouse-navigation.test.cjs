/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { test } = require('node:test')
const esbuild = require('esbuild')

async function load(file, mocks = {}) {
  const filename = path.resolve(__dirname, '../../src', file)
  const output = await esbuild.transform(fs.readFileSync(filename, 'utf8'), {
    loader: 'ts',
    format: 'cjs',
    supported: { 'dynamic-import': false }
  })
  const compiled = new Module(filename, module)
  compiled.require = (id) => {
    if (Object.hasOwn(mocks, id)) return mocks[id]
    if (id.startsWith('node:')) return require(id)
    return {}
  }
  compiled._compile(output.code, filename)
  return compiled.exports
}

function createFakeDomTarget() {
  const listeners = new Map()
  return {
    addEventListener(type, listener, capture) {
      const key = `${type}:${Boolean(capture)}`
      const list = listeners.get(key) ?? []
      list.push(listener)
      listeners.set(key, list)
    },
    removeEventListener(type, listener, capture) {
      const key = `${type}:${Boolean(capture)}`
      const list = listeners.get(key)
      if (!list) return
      const index = list.indexOf(listener)
      if (index !== -1) list.splice(index, 1)
    },
    dispatch(type, button) {
      const event = {
        button,
        defaultPrevented: false,
        propagationStopped: false,
        preventDefault() {
          this.defaultPrevented = true
        },
        stopPropagation() {
          this.propagationStopped = true
        }
      }
      for (const listener of listeners.get(`${type}:true`) ?? []) listener(event)
      return event
    }
  }
}

function createFakeView(senderId, initialUrl) {
  let clearCount = 0
  let currentUrl = initialUrl
  const mainWindowMessages = []
  const webContents = new EventEmitter()
  webContents.id = senderId
  webContents.isDestroyed = () => false
  webContents.getURL = () => currentUrl
  webContents.setWindowOpenHandler = () => {}
  webContents.stopFindInPage = () => {}
  webContents.navigationHistory = {
    clear() {
      clearCount += 1
    }
  }

  return {
    webContents,
    isVisible: true,
    isDestroyed: false,
    mainWindowMessages,
    get clearCount() {
      return clearCount
    },
    setUrl(url) {
      currentUrl = url
    },
    getURL() {
      return currentUrl
    },
    show() {
      this.isVisible = true
    },
    hide() {
      this.isVisible = false
    },
    async loadURL(url) {
      currentUrl = url
      this.webContents.emit('dom-ready')
    },
    acceptsSender(id) {
      return !this.isDestroyed && this.webContents.id === id
    },
    acceptsHostSender() {
      return true
    },
    sendToMainWindow(channel, ...args) {
      mainWindowMessages.push({ channel, args })
    }
  }
}

test('installMouseNavigationGuard blocks side buttons and notifies once on mouseup', async () => {
  const { installMouseNavigationGuard } = await load('preload/mouse-navigation.ts')
  const target = createFakeDomTarget()
  const events = []
  const dispose = installMouseNavigationGuard((direction) => events.push(direction), target)

  for (const [button, expected] of [
    [3, 'back'],
    [4, 'forward']
  ]) {
    const down = target.dispatch('mousedown', button)
    assert.equal(down.defaultPrevented, true)
    assert.equal(down.propagationStopped, true)
    assert.deepEqual(events, [])

    const aux = target.dispatch('auxclick', button)
    assert.equal(aux.defaultPrevented, true)
    assert.equal(aux.propagationStopped, true)
    assert.deepEqual(events, [])

    const up = target.dispatch('mouseup', button)
    assert.equal(up.defaultPrevented, true)
    assert.equal(up.propagationStopped, true)
    assert.deepEqual(events, [expected])
    events.length = 0
  }

  for (const button of [0, 1, 2]) {
    for (const type of ['mousedown', 'auxclick', 'mouseup']) {
      const event = target.dispatch(type, button)
      assert.equal(event.defaultPrevented, false)
      assert.equal(event.propagationStopped, false)
    }
  }
  assert.deepEqual(events, [])

  dispose()
  const afterDispose = target.dispatch('mouseup', 3)
  assert.equal(afterDispose.defaultPrevented, false)
  assert.deepEqual(events, [])
})

test('DictionaryViewController clears history and routes mouse navigation by layout mode', async () => {
  const ipcListeners = new Map()
  const { BaseController } = await load('main/controller/base-controller.ts')
  const { DictionaryViewController } = await load('main/controller/dictionary-view.ts', {
    electron: {
      Menu: {},
      clipboard: {},
      shell: {},
      ipcMain: {
        handle: () => {},
        on: (channel, listener) => ipcListeners.set(channel, listener)
      }
    },
    './base-controller': { BaseController },
    '../dictionary-entry-url': {
      parseDictionaryEntryUrl: (url) => {
        const match = /^dictol-entry:\/\/dictionary-(\d+)\.dictol\/_dictol-lookup/.exec(url)
        return match ? { dictionaryId: Number(match[1]), term: 'apple' } : null
      }
    },
    './search-popover': { dismissSearchPopover: () => {} }
  })

  const view = createFakeView(101, 'dictol-entry://dictionary-12.dictol/_dictol-lookup?term=apple')
  const runtime = {
    dictionaryLayout: 'single',
    activeDictionaryView: view
  }
  const controller = new DictionaryViewController(runtime)
  controller.mount()

  // Main-frame navigation and in-page navigation clear WebContentsView history.
  view.webContents.emit('did-navigate', {}, view.getURL())
  assert.equal(view.clearCount, 1)
  view.webContents.emit('did-navigate-in-page', {}, `${view.getURL()}#pos`, true)
  assert.equal(view.clearCount, 2)
  view.webContents.emit('did-navigate-in-page', {}, `${view.getURL()}#frame`, false)
  assert.equal(view.clearCount, 2)

  const handleMouseNavigate = ipcListeners.get('dictionary-view:mouse-navigate')
  assert.equal(typeof handleMouseNavigate, 'function')

  // Single-dictionary mode switches dictionaries via existing channel.
  handleMouseNavigate({ sender: { id: 101 } }, 'back')
  handleMouseNavigate({ sender: { id: 101 } }, 'forward')
  assert.deepEqual(view.mainWindowMessages, [
    {
      channel: 'dictionary-view:switch-dictionary',
      args: [{ direction: 'left', dictionaryId: '12' }]
    },
    {
      channel: 'dictionary-view:switch-dictionary',
      args: [{ direction: 'right', dictionaryId: '12' }]
    }
  ])
  view.mainWindowMessages.length = 0

  // Aggregate mode forwards navigation to the main window history.
  runtime.dictionaryLayout = 'aggregate'
  view.setUrl('dictol-entry://app.dictol/__dictol_aggregate?term=apple')
  handleMouseNavigate({ sender: { id: 101 } }, 'back')
  handleMouseNavigate({ sender: { id: 101 } }, 'forward')
  assert.deepEqual(view.mainWindowMessages, [
    { channel: 'app:menu-action', args: ['back'] },
    { channel: 'app:menu-action', args: ['forward'] }
  ])
  view.mainWindowMessages.length = 0

  // Unrelated senders and hidden views are ignored.
  handleMouseNavigate({ sender: { id: 999 } }, 'back')
  view.hide()
  handleMouseNavigate({ sender: { id: 101 } }, 'back')
  assert.deepEqual(view.mainWindowMessages, [])

  // Invalid direction throws at the IPC boundary.
  assert.throws(() => handleMouseNavigate({ sender: { id: 101 } }, 'left'), TypeError)
  assert.throws(() => handleMouseNavigate({ sender: { id: 101 } }, 3), TypeError)
})

test('SelectionExplanation clears entry history and switches dictionaries on mouse navigation', async () => {
  const ipcListeners = new Map()
  const { BaseController } = await load('main/controller/base-controller.ts')
  const { SelectionExplanationAction } = await load('main/action/selection-explanation.ts', {
    electron: {
      BrowserWindow: class {},
      Menu: {},
      clipboard: {},
      shell: {}
    },
    '../../shared/selection-explanation': { SELECTION_EXPLANATION_MAX_WORD_LENGTH: 200 },
    '../dictionary-entry-url': {
      createDictionaryEntryUrl: (id, word) =>
        `dictol-entry://dictionary-${id}.dictol/_dictol-lookup?term=${encodeURIComponent(word)}`,
      parseDictionaryEntryUrl: (url) => {
        const match = /^dictol-entry:\/\/dictionary-(\d+)\.dictol\/_dictol-lookup/.exec(url)
        return match ? { dictionaryId: Number(match[1]), term: 'world' } : null
      }
    },
    '../selection-window-behavior': {
      hideSelectionWindow: () => {},
      showSelectionWindowInactive: () => {}
    },
    '../lib/selection-position': {
      createCursorAnchor: () => ({}),
      createWordAnchor: (bounds) => bounds
    }
  })
  const { SelectionExplanationController } = await load(
    'main/controller/selection-explanation.ts',
    {
      electron: {
        ipcMain: {
          handle: () => {},
          on: (channel, listener) => ipcListeners.set(channel, listener)
        }
      },
      '../../shared/selection-explanation': { SELECTION_EXPLANATION_MAX_WORD_LENGTH: 200 },
      './base-controller': { BaseController }
    }
  )

  const entryView = createFakeView(
    202,
    'dictol-entry://dictionary-1.dictol/_dictol-lookup?term=world'
  )
  const explanationWindow = {
    webContents: { id: 201, send: () => {} },
    isDestroyed: () => false,
    isVisible: () => true
  }
  const runtime = {
    appConfig: { load: () => ({ aiLookup: { enabled: false } }) },
    dbService: {
      lookupDictionaryEntryGroup: async () => ({
        dictionaries: [
          { dictionaryId: '1', dictionaryName: 'First', dictionaryIconUrl: null },
          { dictionaryId: '2', dictionaryName: 'Second', dictionaryIconUrl: null }
        ]
      }),
      recordQueryHistory: async () => {}
    },
    windowManager: {
      selectionExplanationWindow: explanationWindow,
      selectionExplanationView: entryView,
      getOrCreateSelectionExplanationWindow: () => explanationWindow,
      isSelectionExplanationPinned: () => false,
      setSelectionExplanationSwitcherVisible: () => {}
    }
  }

  const action = new SelectionExplanationAction(runtime)
  action.configureExplanationView()
  runtime.actions = { explanation: action }

  const controller = new SelectionExplanationController(runtime)
  controller.mount()

  // Main-frame navigation clears selection explanation view history.
  entryView.webContents.emit('did-navigate', {}, entryView.getURL())
  assert.equal(entryView.clearCount, 1)
  entryView.webContents.emit('did-navigate-in-page', {}, `${entryView.getURL()}#a`, true)
  assert.equal(entryView.clearCount, 2)
  entryView.webContents.emit('did-navigate-in-page', {}, `${entryView.getURL()}#b`, false)
  assert.equal(entryView.clearCount, 2)

  // Seed dictionary explanation state with two dictionaries, currently on #1.
  action.explanationDictionaryMatches = [
    { dictionaryId: '1', dictionaryName: 'First', dictionaryIconUrl: null },
    { dictionaryId: '2', dictionaryName: 'Second', dictionaryIconUrl: null }
  ]
  action.explanationPayload = {
    mode: 'dictionary',
    requestId: 1,
    word: 'world',
    dictionaryName: 'First',
    activeDictionaryId: '1',
    state: 'content'
  }
  action.loadedExplanationDictionaryId = '1'

  const switchedTo = []
  action.showExplanationDictionary = async (match) => {
    switchedTo.push(match.dictionaryId)
    action.explanationPayload = {
      ...action.explanationPayload,
      activeDictionaryId: match.dictionaryId
    }
    action.loadedExplanationDictionaryId = match.dictionaryId
    entryView.setUrl(
      `dictol-entry://dictionary-${match.dictionaryId}.dictol/_dictol-lookup?term=world`
    )
  }

  const handleMouseNavigate = ipcListeners.get('selection-explanation:mouse-navigate')
  assert.equal(typeof handleMouseNavigate, 'function')

  // Boundary back at first dictionary does not wrap.
  handleMouseNavigate({ sender: { id: 202 } }, 'back')
  assert.deepEqual(switchedTo, [])

  // Forward moves to second dictionary; boundary forward does not wrap.
  handleMouseNavigate({ sender: { id: 202 } }, 'forward')
  assert.deepEqual(switchedTo, ['2'])
  handleMouseNavigate({ sender: { id: 202 } }, 'forward')
  assert.deepEqual(switchedTo, ['2'])

  // Back moves back to first dictionary.
  handleMouseNavigate({ sender: { id: 202 } }, 'back')
  assert.deepEqual(switchedTo, ['2', '1'])

  // Non-entry sender (e.g. explanation shell) and AI mode are ignored.
  handleMouseNavigate({ sender: { id: 201 } }, 'forward')
  assert.deepEqual(switchedTo, ['2', '1'])
  action.explanationPayload = { mode: 'ai', requestId: 1, word: 'world', state: 'content' }
  handleMouseNavigate({ sender: { id: 202 } }, 'forward')
  assert.deepEqual(switchedTo, ['2', '1'])

  // Invalid direction throws at the IPC boundary.
  assert.throws(() => handleMouseNavigate({ sender: { id: 202 } }, 'right'), TypeError)
  assert.throws(() => handleMouseNavigate({ sender: { id: 202 } }, null), TypeError)
})
