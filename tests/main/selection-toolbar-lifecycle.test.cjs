/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const esbuild = require('esbuild')

async function loadController(file, platform, mocks) {
  const source = fs.readFileSync(path.join(__dirname, '../../src/main/controller', file), 'utf8')
  const output = await esbuild.transform(source, {
    loader: 'ts',
    format: 'cjs',
    define: { 'process.platform': JSON.stringify(platform) }
  })
  const compiled = new Module(__filename, module)
  compiled.require = (id) => {
    if (id === './base-controller') {
      return {
        BaseController: class {
          constructor(runtime) {
            this.runtime = runtime
          }
        }
      }
    }
    return mocks[id] ?? {}
  }
  compiled._compile(output.code, __filename)
  return compiled.exports
}

async function setup(platform, contextEnabled = false, readContext = async () => undefined) {
  let config = {
    featureFlags: { lookupWordOnSelection: true },
    shortcuts: {},
    selection: { excludedPrograms: [] },
    aiLookup: { enabled: contextEnabled }
  }
  const subscriptions = new EventEmitter()
  const subscribe = (event) => (listener) => {
    subscriptions.on(event, listener)
    return () => subscriptions.off(event, listener)
  }
  const windows = []
  const contextCaptures = []
  const ipcMain = new EventEmitter()
  ipcMain.handle = () => {}
  class TestNativeSelectionPanel extends EventEmitter {}
  const runtime = {
    mainWindow: { isDestroyed: () => false, webContents: { id: 1 } },
    appConfig: {
      load: () => config,
      save: (next) => {
        config = next
      }
    },
    restartInputServices: () => {},
    refreshSelectionHook: () => {},
    shortcutRegister: { isRegistered: () => false },
    selectionHookService: {
      getStatus: () => ({ running: true }),
      getCapabilities: () => ({ supported: true, limitation: null }),
      onSelection: () => {},
      onSelectionUnavailable: () => {},
      onKeyDown: subscribe('keyboard'),
      onMouseWheel: subscribe('wheel'),
      onMouseDown: subscribe('mouse')
    },
    windowManager: {
      isSelectionExplanationPinned: () => false,
      createSelectionToolbarWindow() {
        if (this.selectionToolbarWindow) return this.selectionToolbarWindow
        const window = platform === 'darwin' ? new TestNativeSelectionPanel() : new EventEmitter()
        const webContents = new EventEmitter()
        Object.assign(webContents, {
          id: 10 + windows.length,
          setWindowOpenHandler: () => {},
          send: (_channel, payload) => {
            window.payload = payload
          },
          isDestroyed: () => window.destroyed
        })
        Object.assign(window, {
          webContents,
          destroyed: false,
          visible: false,
          isDestroyed: () => window.destroyed,
          isVisible: () => window.visible,
          isFocused: () => false,
          getSize: () => [300, 44],
          setSize: () => {},
          setBounds: () => {},
          setIgnoreMouseEvents: () => {},
          setOpacity: () => {},
          hide: () => {
            window.visible = false
            window.emit('hide')
          },
          loadURL: () => Promise.resolve(),
          finishLoad: () => {
            if (!window.destroyed) webContents.emit('did-finish-load')
          },
          destroy: () => {
            window.destroyed = true
            window.visible = false
            window.emit('closed')
          }
        })
        window.once('closed', () => {
          this.selectionToolbarWindow = undefined
        })
        this.selectionToolbarWindow = window
        windows.push(window)
        return window
      }
    }
  }
  const { WordCaptureController } = await loadController('word-capture.ts', platform, {
    electron: { systemPreferences: { isTrustedAccessibilityClient: () => true } },
    '@dictol/ocr-native': { getPermissionStatus: () => 'granted' }
  })
  const { SelectionToolbarController } = await loadController('selection-toolbar.ts', platform, {
    '../accessibility/selection-context': {
      captureSelectionContext: async (selection) => {
        contextCaptures.push(selection)
        return readContext(selection)
      }
    },
    electron: {
      BrowserWindow: { getFocusedWindow: () => undefined },
      ipcMain
    },
    '../native-selection-panel': { NativeSelectionPanel: TestNativeSelectionPanel },
    '../output-path': { resolveRendererUrl: (name) => name },
    '../../shared/selection-toolbar': {
      getSelectionToolbarWindowSize: () => ({ width: 300, height: 44 })
    },
    '../../shared/selection-explanation': { SELECTION_EXPLANATION_MAX_WORD_LENGTH: 200 },
    '../selection-window-behavior': {
      showSelectionWindowInactive: (window) => {
        window.visible = true
      },
      hideSelectionWindow: (window) => window.hide()
    },
    '../lib/selection-position': {
      toDisplayAnchor: () => ({ x: 10, y: 20 }),
      toDisplayPoint: (event) => event,
      fitNearSelection: () => ({ x: 10, y: 20, width: 300, height: 44 })
    }
  })
  const { SelectionExplanationAction } = await loadController(
    '../action/selection-explanation.ts',
    platform,
    {
      '../lib/selection-position': {
        createCursorAnchor: () => ({ centerX: 400, top: 250, bottom: 250, gap: 16, posLevel: 0 })
      }
    }
  )
  const explanation = new SelectionExplanationAction(runtime)
  runtime.actions = { explanation }
  const toolbar = new SelectionToolbarController(runtime, {
    isVisible: false,
    hideIfOutside: () => {},
    setOnVisibilityChange: () => {}
  })
  const settings = new WordCaptureController(runtime)
  const toggle = (enabled) => settings.setSelectionEnabled({ sender: { id: 1 } }, enabled)
  const select = () =>
    toolbar.handleSelection({
      source: 'selection',
      selection: { text: 'word', programName: 'Test' }
    })
  const show = (window) => {
    window.finishLoad()
    if (platform === 'win32')
      toolbar.handleToolbarRendered({ sender: window.webContents }, window.payload.requestId)
  }
  return {
    runtime,
    settings,
    explanation,
    toolbar,
    windows,
    subscriptions,
    ipcMain,
    toggle,
    select,
    show,
    contextCaptures
  }
}

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: only a toolbar lookup or shortcut reads context before showing the explanation`, async () => {
    let resolveContext
    const readContext = () => new Promise((resolve) => (resolveContext = resolve))
    const {
      toolbar,
      explanation,
      ipcMain,
      windows,
      select,
      show,
      contextCaptures,
      subscriptions,
      toggle
    } = await setup(platform, true, readContext)
    const lookups = []
    explanation.showExplanation = async (word, _dictionary, _options, _open, context) => {
      lookups.push({ word, context })
    }
    toolbar.mount()
    try {
      select()
      show(windows[0])
      assert.equal(subscriptions.listenerCount('keyboard'), 0)
      subscriptions.emit('keyboard')
      assert.equal(toolbar.toolbarVisible, true)
      assert.deepEqual(contextCaptures, [])
      assert.deepEqual(lookups, [])

      const event = { sender: windows[0].webContents }
      ipcMain.emit('selection-toolbar:explain', event)
      ipcMain.emit('selection-toolbar:explain', event)
      assert.equal(subscriptions.listenerCount('keyboard'), 0)
      subscriptions.emit('keyboard', { uniKey: 'x' })
      assert.deepEqual(
        contextCaptures.map(({ text }) => text),
        ['word']
      )
      await new Promise(setImmediate)
      assert.deepEqual(lookups, [])
      const context = {
        word: 'word',
        sentence: 'A word in context.',
        context: 'A word in context.'
      }
      resolveContext(context)
      await new Promise(setImmediate)
      assert.deepEqual(lookups, [{ word: 'word', context }])

      toolbar.handleSelection({
        source: 'shortcut',
        selection: { text: 'shortcut', programName: 'Test' }
      })
      assert.equal(subscriptions.listenerCount('keyboard'), 0)
      subscriptions.emit('keyboard', { uniKey: 'd' })
      assert.deepEqual(
        contextCaptures.map(({ text }) => text),
        ['word', 'shortcut']
      )
      await new Promise(setImmediate)
      assert.equal(lookups.length, 1)
      const shortcutContext = {
        word: 'shortcut',
        sentence: 'A shortcut in context.',
        context: 'A shortcut in context.'
      }
      resolveContext(shortcutContext)
      await new Promise(setImmediate)
      assert.deepEqual(lookups[1], { word: 'shortcut', context: shortcutContext })
      assert.equal(subscriptions.eventNames().length, 0)
    } finally {
      toggle(false)
    }
  })
}

test('consecutive shortcut lookups show only the latest captured selection', async () => {
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const { toolbar, explanation } = await setup('darwin', true, ({ text }) =>
    text === 'first' ? first.promise : second.promise
  )
  const lookups = []
  explanation.showExplanation = async (word) => lookups.push(word)
  for (const text of ['first', 'second']) {
    toolbar.handleSelection({ source: 'shortcut', selection: { text, programName: 'Test' } })
  }

  second.resolve(undefined)
  await new Promise(setImmediate)
  first.resolve(undefined)
  await new Promise(setImmediate)
  assert.deepEqual(lookups, ['second'])
})

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: pinned selection updates bypass the toolbar and stop after unpinning`, async () => {
    const first = Promise.withResolvers()
    const second = Promise.withResolvers()
    const { runtime, toolbar, explanation, windows, toggle } = await setup(
      platform,
      true,
      ({ text }) => (text === 'first' ? first.promise : second.promise)
    )
    let pinned = true
    let focused = false
    runtime.windowManager.isSelectionExplanationPinned = () => pinned
    runtime.windowManager.selectionExplanationWindow = {
      isDestroyed: () => false,
      isVisible: () => true,
      isFocused: () => focused
    }
    const lookups = []
    explanation.showExplanation = async (word, _dictionary, _options, _open, context) => {
      lookups.push({ word, context })
    }
    toolbar.mount()
    toggle(false)
    const select = (text) =>
      toolbar.handleSelection({ source: 'selection', selection: { text, programName: 'Test' } })
    select('first')
    select('second')
    const context = { word: 'second', sentence: 'The second word.', context: 'The second word.' }
    second.resolve(context)
    await new Promise(setImmediate)
    first.resolve(undefined)
    await new Promise(setImmediate)
    assert.deepEqual(lookups, [{ word: 'second', context }])
    assert.equal(windows.length, 0)
    focused = true
    select('inside')
    focused = false
    pinned = false
    select('unpinned')
    await new Promise(setImmediate)
    assert.equal(lookups.length, 1)
    assert.equal(windows.length, 0)
  })
}

for (const dismiss of ['mouse', 'wheel']) {
  test(`${dismiss} cancels a selected lookup while context is pending and no explanation is visible`, async () => {
    let resolveContext
    const readContext = () => new Promise((resolve) => (resolveContext = resolve))
    const { toolbar, explanation, windows, subscriptions, select, show, toggle } = await setup(
      'darwin',
      true,
      readContext
    )
    const lookups = []
    explanation.showExplanation = async (word) => lookups.push(word)
    try {
      select()
      show(windows[0])
      toolbar.explain({ sender: windows[0].webContents })
      assert.ok(toolbar.pendingLookup)
      assert.equal(subscriptions.eventNames().length, 2)
      windows[0].emit('hide')
      assert.equal(subscriptions.eventNames().length, 2)
      subscriptions.emit(dismiss, { x: 0, y: 0 })
      assert.equal(toolbar.pendingLookup, undefined)
      resolveContext(undefined)
      await new Promise(setImmediate)
      assert.deepEqual(lookups, [])
      assert.equal(subscriptions.eventNames().length, 0)
    } finally {
      toggle(false)
    }
  })
}

for (const platform of ['win32', 'darwin']) {
  for (const state of ['loading', 'visible', 'hidden']) {
    test(`${platform}: disable destroys ${state} toolbar; re-enable waits for a new selection`, async () => {
      const { runtime, toolbar, windows, subscriptions, toggle, select, show } =
        await setup(platform)
      select()
      const previous = windows[0]
      if (state !== 'loading') show(previous)
      if (state === 'hidden') toolbar.hideToolbar()
      try {
        assert.equal(toggle(false).ok, true)
        assert.equal(previous.isDestroyed(), true)
        assert.equal(previous.webContents.isDestroyed(), true)
        assert.equal(runtime.windowManager.selectionToolbarWindow, undefined)
        assert.equal(toolbar.toolbarLoaded, false)
        assert.equal(toolbar.toolbarWebContentsId, undefined)
        assert.equal(toolbar.currentCapture, undefined)
        assert.equal(toolbar.pendingToolbarCapture, undefined)
        assert.equal(toolbar.pendingToolbarRenderRequestId, undefined)
        assert.equal(toolbar.inactivityTimer, undefined)
        assert.equal(subscriptions.eventNames().length, 0)

        assert.equal(toggle(true).ok, true)
        assert.equal(windows.length, 1)
        assert.equal(runtime.windowManager.selectionToolbarWindow, undefined)
        select()
        const recreated = windows[1]
        assert.notEqual(recreated.webContents.id, previous.webContents.id)
        assert.equal(toolbar.toolbarLoaded, false)
        previous.finishLoad()
        assert.equal(toolbar.toolbarLoaded, false)
        show(recreated)
        assert.equal(toolbar.toolbarLoaded, true)
        assert.equal(toolbar.toolbarVisible, true)
        assert.equal(recreated.payload.word, 'word')
        assert.equal(subscriptions.eventNames().length, 2)
      } finally {
        toggle(false)
      }
    })
  }
}

test('toggling before first use never creates a toolbar window', async () => {
  const { toggle, windows } = await setup('win32')
  assert.equal(toggle(false).ok, true)
  assert.equal(toggle(true).ok, true)
  assert.equal(windows.length, 0)
})

test('main window lookup anchors the explanation to the cursor and dismisses the toolbar', async () => {
  const { runtime, explanation, toolbar, ipcMain, windows, select, show, toggle } =
    await setup('darwin')
  const { SelectionExplanationController } = await loadController(
    'selection-explanation.ts',
    'darwin',
    {
      electron: { ipcMain },
      '../../shared/selection-explanation': { SELECTION_EXPLANATION_MAX_WORD_LENGTH: 200 }
    }
  )
  const calls = []
  explanation.setAnchor = (anchor) => calls.push(anchor)
  explanation.showExplanation = async (word) => calls.push(word)
  toolbar.mount()
  new SelectionExplanationController(runtime).mount()
  try {
    select()
    show(windows[0])
    ipcMain.emit('selection-explanation:show-from-main', { sender: { id: 99 } }, 'foreign')
    assert.equal(windows[0].isVisible(), true)
    ipcMain.emit('selection-explanation:show-from-main', { sender: { id: 1 } }, ' lookup ')
    assert.deepEqual(calls, [
      { centerX: 400, top: 250, bottom: 250, gap: 16, posLevel: 0 },
      'lookup'
    ])
    assert.equal(windows[0].isVisible(), false)
  } finally {
    toggle(false)
  }
})

for (const selected of [true, false]) {
  test(`macOS native menu ${selected ? 'applies a selection' : 'dismisses'} after tracking ends`, async () => {
    const { runtime, toolbar, windows, toggle, select, show } = await setup('darwin')
    const calls = []
    runtime.appConfig.addExcludedProgram = (program) => calls.push(program)
    runtime.restartInputServices = () => calls.push('restart')
    try {
      select()
      const window = windows[0]
      show(window)
      window.on('hide', () => calls.push('hide'))
      window.showDisableSelectionMenu = (enabled) => {
        assert.equal(enabled, true)
        // A selection arriving during tracking must not change the menu's target.
        toolbar.currentCapture = { selection: { programName: 'Different app' } }
        calls.push('menu closed')
        return selected
      }
      toolbar.openNativeMenu({ sender: window.webContents })
      assert.deepEqual(
        calls,
        selected ? ['menu closed', 'Test', 'restart', 'hide'] : ['menu closed', 'hide']
      )
      assert.equal(toolbar.nativeMenuOpen, false)
    } finally {
      toggle(false)
    }
  })
}

test('failed setting update preserves the existing toolbar and restores the setting', async () => {
  const { runtime, toolbar, toggle, select, windows } = await setup('win32')
  select()
  let fail = true
  runtime.restartInputServices = () => {
    if (fail) {
      fail = false
      throw new Error('input service failed')
    }
  }
  const originalError = console.error
  console.error = () => {}
  try {
    assert.equal(toggle(false).ok, false)
    assert.equal(runtime.appConfig.load().featureFlags.lookupWordOnSelection, true)
    assert.equal(windows[0].isDestroyed(), false)
    assert.notEqual(toolbar.pendingToolbarCapture, undefined)
  } finally {
    console.error = originalError
    toggle(false)
  }
})
