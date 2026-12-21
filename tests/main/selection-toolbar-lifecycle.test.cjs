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

async function setup(
  platform,
  contextEnabled = false,
  readContext = async () => undefined,
  explanationMocks = {}
) {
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
  class TestBrowserWindow extends EventEmitter {
    static getFocusedWindow() {
      return undefined
    }
    setIgnoreMouseEvents(ignore) {
      this.ignoresMouseEvents = ignore
    }
    setOpacity(value) {
      this.opacity = value
    }
  }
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
        const window =
          platform === 'darwin' ? new TestNativeSelectionPanel() : new TestBrowserWindow()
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
      BrowserWindow: TestBrowserWindow,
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
      }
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
        containsPoint: (bounds, point) =>
          point.x >= bounds.x &&
          point.x < bounds.x + bounds.width &&
          point.y >= bounds.y &&
          point.y < bounds.y + bounds.height,
        createCursorAnchor: () => ({ centerX: 400, top: 250, bottom: 250, gap: 16, posLevel: 0 })
      },
      '../selection-window-behavior': {
        showSelectionWindowInactive: (window) => window.showInactive()
      },
      ...explanationMocks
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

test('darwin: dismissing the native toolbar preserves other windows’ focusability', async () => {
  const { toolbar, select, show, windows } = await setup('darwin')
  select()
  const window = windows[0]
  show(window)
  assert.equal(window.isVisible(), true)
  toolbar.hideToolbar()
  assert.equal(window.isVisible(), false)
})

test('win32: toolbar accepts mouse input only while visually shown', async () => {
  const { toolbar, select, show, windows } = await setup('win32')
  select()
  const window = windows[0]
  show(window)
  assert.equal(window.opacity, 1)
  assert.equal(window.ignoresMouseEvents, false)
  toolbar.hideToolbar()
  assert.equal(window.opacity, 0)
  assert.equal(window.ignoresMouseEvents, true)
})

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

async function connectSelectionHook(runtime, platform) {
  const { AppRuntime } = await loadController('../app-runtime.ts', platform, {})
  const { SelectionHookService } = await loadController('../selection-hook-service.ts', platform, {
    'node:events': { EventEmitter },
    'selection-hook': class extends EventEmitter {
      isRunning = () => true
      setGlobalFilterMode = () => true
      setSelectionPassiveMode = () => true
      getCurrentSelection = () => ({ text: 'shortcut', programName: 'Test' })
    }
  })
  runtime.selectionHookService = new SelectionHookService()
  runtime.initSelectionHook = AppRuntime.prototype.initSelectionHook
  runtime.refreshSelectionHook = AppRuntime.prototype.refreshSelectionHook
  runtime.restartInputServices = runtime.refreshSelectionHook
  runtime.appConfig.load().shortcuts.lookupWordOnShortcut = 'Alt+D'
  return runtime.selectionHookService
}

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: pinned selection updates bypass the toolbar and stop after unpinning`, async () => {
    const first = Promise.withResolvers()
    const second = Promise.withResolvers()
    const { runtime, toolbar, explanation, windows, toggle, contextCaptures } = await setup(
      platform,
      true,
      ({ text }) => {
        if (text === 'first') return first.promise
        if (text === 'second') return second.promise
      }
    )
    const service = await connectSelectionHook(runtime, platform)
    let pinned = false
    let focused = false
    runtime.windowManager.isSelectionExplanationPinned = () => pinned
    runtime.windowManager.toggleSelectionExplanationPinned = () => (pinned = !pinned)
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
    assert.equal(toggle(false).ok, true)
    explanation.togglePin()
    const select = (text) => service.hook.emit('text-selection', { text, programName: 'Test' })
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
    explanation.togglePin()
    select('unpinned')
    await new Promise(setImmediate)
    assert.equal(lookups.length, 1)
    assert.equal(windows.length, 0)
    assert.deepEqual(
      contextCaptures.map(({ text }) => text),
      ['first', 'second']
    )

    service.handleShortcut()
    await new Promise(setImmediate)
    assert.deepEqual(lookups[1], { word: 'shortcut', context: undefined })
    assert.equal(windows.length, 0)

    assert.equal(toggle(true).ok, true)
    select('enabled')
    assert.equal(windows.length, 1)
    toggle(false)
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

function createPopup(x = 10) {
  const window = new EventEmitter()
  return Object.assign(window, {
    visible: false,
    isDestroyed: () => false,
    isVisible: () => window.visible,
    isFocused: () => false,
    getBounds: () => ({ x, y: 10, width: 100, height: 100 }),
    showInactive: () => {
      window.visible = true
    },
    hide: () => {
      window.visible = false
      window.emit('hide')
    }
  })
}

function attachExplanation(runtime, explanation) {
  const window = createPopup()
  Object.assign(runtime.windowManager, {
    hideOcrHighlight: () => {},
    resetSelectionExplanationPinned: () => {},
    setSelectionExplanationSwitcherVisible: () => {},
    selectionExplanationWindow: window
  })
  window.on('hide', () => explanation.onVisibilityChange())
  return window
}

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: popup subscriptions never reconfigure or restart the resident hook`, async () => {
    const { runtime, toolbar, explanation, windows } = await setup(platform)
    const service = await connectSelectionHook(runtime, platform)
    const hook = service.getHook()
    let running = false
    hook.isRunning = () => running
    let starts = 0
    hook.start = () => {
      starts++
      return (running = true)
    }
    hook.stop = () => {
      running = false
    }
    const config = runtime.appConfig.load()
    config.featureFlags.lookupWordOnSelection = false
    config.shortcuts.lookupWordOnShortcut = ''
    config.shortcuts.translateSelection = ''
    const window = attachExplanation(runtime, explanation)
    const translation = createPopup(200)
    Object.assign(translation, {
      webContents: Object.assign(new EventEmitter(), {
        id: 11,
        setWindowOpenHandler: () => {},
        send: () => {}
      }),
      setBounds: () => {},
      loadURL: async () => {}
    })
    runtime.windowManager.createSelectionTranslationWindow = () => translation
    runtime.windowManager.selectionTranslationWindow = translation
    runtime.translationService = { resolveTargetLanguage: () => 'zh' }
    const { TranslationActions } = await loadController('../action/translation.ts', platform, {
      '../lib/selection-position': await loadController(
        '../lib/selection-position.ts',
        platform,
        {}
      ),
      '../output-path': { resolveRendererUrl: () => 'about:blank' },
      '../selection-window-behavior': {
        showSelectionWindowInactive: (target) => target.showInactive()
      }
    })
    toolbar.translation = new TranslationActions(runtime)
    toolbar.mount()
    runtime.refreshSelectionHook()
    assert.equal(running, true)
    runtime.appConfig.load = () => assert.fail('popup visibility must not read settings')

    explanation.showExplanationWindow(window)
    assert.deepEqual(service.getStatus(), { running: true, passiveMode: true })
    assert.equal(hook.listenerCount('mouse-down'), 1)
    hook.emit('text-selection', { text: 'word', programName: 'Test' })
    assert.equal(windows.length, 0)
    hook.emit('mouse-down', { x: 20, y: 20 })
    assert.equal(window.isVisible(), true)
    assert.equal(running, true)

    hook.emit('mouse-down', { x: 500, y: 500 })
    assert.equal(window.isVisible(), false)
    assert.equal(hook.listenerCount('mouse-down'), 0)
    toolbar.translation.showSelection('translated text', { x: 200, y: 10 })
    translation.webContents.emit('did-finish-load')
    explanation.showExplanationWindow(window)
    assert.equal(hook.listenerCount('mouse-down'), 1)
    hook.emit('mouse-down', { x: 220, y: 20 })
    assert.equal(window.isVisible(), false)
    assert.equal(translation.isVisible(), true)
    toolbar.translation.togglePin()
    hook.emit('mouse-down', { x: 500, y: 500 })
    assert.equal(translation.isVisible(), true)
    toolbar.translation.togglePin()
    hook.emit('mouse-down', { x: 500, y: 500 })
    assert.equal(translation.isVisible(), false)

    const cancelled = []
    runtime.translationService.cancel = (id) => cancelled.push(id)
    toolbar.translation.showSelection('another text', { x: 200, y: 10 })
    toolbar.translation.togglePin()
    toolbar.translation.trackPopupRequest('pending')
    translation.webContents.emit(
      'before-input-event',
      { preventDefault: () => {} },
      { type: 'keyDown', key: 'Escape' }
    )
    assert.equal(translation.isVisible(), false)
    assert.deepEqual(cancelled, ['pending'])
    assert.equal(toolbar.translation.togglePin(), true)
    assert.equal(running, true)
    assert.equal(starts, 1)
    assert.equal(hook.listenerCount('mouse-wheel'), 0)
    assert.equal(hook.listenerCount('mouse-down'), 0)
  })
}

for (const platform of ['darwin', 'win32']) {
  test(`${platform}: the explanation owns its text and image menus and save dialogs`, async () => {
    let menu
    let failPopup = false
    let dialogResult
    const writes = []
    const images = await loadController('../lib/dictionary-context-image.ts', platform, {
      'node:path': path,
      'node:fs/promises': { writeFile: async (file) => writes.push(file) },
      electron: { dialog: { showSaveDialog: () => dialogResult.promise } }
    })
    const { runtime, toolbar, explanation, subscriptions } = await setup(
      platform,
      false,
      undefined,
      {
        electron: {
          BrowserWindow: EventEmitter,
          Menu: {
            buildFromTemplate: (items) => ({
              popup(options) {
                if (failPopup) throw new Error('menu failed')
                menu = { items, close: options.callback }
              }
            })
          }
        },
        '../lib/dictionary-note-source': { currentNotePage: () => undefined },
        '../lib/dictionary-context-image': images,
        '../../shared/selection-explanation': { SELECTION_EXPLANATION_MAX_WORD_LENGTH: 200 }
      }
    )
    const window = attachExplanation(runtime, explanation)
    toolbar.mount()
    const view = { getBounds: () => ({ x: 0, y: 0 }), webContents: {} }
    const outside = () => subscriptions.emit('mouse', { x: 140, y: 130 })
    const open = (params) => {
      explanation.showExplanationWindow(window)
      explanation.showContextMenu(view, { x: 98, y: 95, ...params })
    }
    open({ selectionText: 'word' })
    outside()
    assert.equal(window.visible, true)
    let copied
    explanation.copyText = async (text) => {
      copied = text
    }
    menu.items.find((item) => item.label === '复制').click()
    assert.equal(copied, 'word')
    menu.close()
    outside() // The menu click can reach Node after the native menu closes.
    assert.equal(window.visible, true)
    await new Promise(setImmediate)
    outside()
    assert.equal(window.visible, false)

    for (const result of ['cancel', 'save', 'error']) {
      dialogResult = Promise.withResolvers()
      open({ hasImageContents: true, srcURL: 'data:image/png;base64,YQ==' })
      outside()
      assert.equal(window.visible, true)
      const download = menu.items.find((item) => item.label === '下载图片')
      if (result === 'save') menu.close()
      const completion = download.click()
      if (result !== 'save') menu.close()
      await new Promise(setImmediate)
      outside()
      assert.equal(window.visible, true)
      if (result === 'error') dialogResult.reject(new Error('dialog failed'))
      else dialogResult.resolve({ canceled: result === 'cancel', filePath: 'saved.png' })
      await completion
      await new Promise(setImmediate)
      outside()
      assert.equal(window.visible, false)
    }
    assert.deepEqual(writes, ['saved.png'])

    dialogResult = Promise.withResolvers()
    open({ hasImageContents: true, srcURL: 'data:image/png;base64,YQ==' })
    const previous = menu.items.find((item) => item.label === '下载图片').click()
    menu.close()
    await new Promise(setImmediate)
    explanation.hideExplanation()
    assert.equal(window.visible, false)
    open({ selectionText: 'reopened' })
    dialogResult.resolve({ canceled: true })
    await previous
    await new Promise(setImmediate)
    outside()
    assert.equal(window.visible, true)
    menu.close()
    await new Promise(setImmediate)
    outside()
    assert.equal(window.visible, false)

    open({ selectionText: 'dismiss menu' })
    outside()
    assert.equal(window.visible, true)
    menu.close()
    await new Promise(setImmediate)
    outside()
    assert.equal(window.visible, false)

    failPopup = true
    open({ selectionText: 'cannot show menu' })
    await new Promise(setImmediate)
    outside()
    assert.equal(window.visible, false)
  })
}
