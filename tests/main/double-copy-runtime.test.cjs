/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const { transformSync } = require('esbuild')

const filename = path.resolve(__dirname, '../../src/main/app-runtime.ts')
const { code } = transformSync(readFileSync(filename, 'utf8'), { loader: 'ts', format: 'cjs' })
const compiled = new Module(filename, module)
compiled.require = () => ({})
compiled._compile(code, filename)

function setup() {
  const calls = []
  const runtime = Object.create(compiled.exports.AppRuntime.prototype)
  const config = {
    featureFlags: { lookupWordOnSelection: false, lookupOnDoubleCopy: true },
    shortcuts: {},
    selection: { excludedPrograms: [] }
  }
  runtime.appConfig = { load: () => config }
  runtime.windowManager = { isSelectionExplanationPinned: () => false }
  runtime.selectionHookService = {
    stop: () => calls.push('stop selection'),
    getCapabilities: () => {
      throw new Error('Selection hook must remain unused')
    }
  }
  runtime.actions = {
    doubleCopyLookup: {
      setEnabled: (enabled) => {
        calls.push(['double copy', enabled])
        return true
      }
    }
  }
  return { runtime, config, calls }
}

test('enabling only double copy does not start the selection hook', () => {
  const { runtime, config, calls } = setup()
  runtime.initSelectionHook(config)
  assert.equal(runtime.restartDoubleCopyLookup(), true)
  assert.deepEqual(calls, ['stop selection', ['double copy', true]])
})

test('restarting double copy neither stops nor restarts selection monitoring', () => {
  const { runtime, config, calls } = setup()
  config.featureFlags.lookupWordOnSelection = true
  runtime.restartDoubleCopyLookup()
  config.featureFlags.lookupOnDoubleCopy = false
  runtime.restartDoubleCopyLookup()
  assert.deepEqual(calls, [
    ['double copy', true],
    ['double copy', false]
  ])
})

for (const shortcut of ['', 'Alt+D']) {
  test(`pinning enables live selection and unpinning restores ${shortcut ? 'passive mode' : 'a stopped hook'}`, () => {
    const { runtime, config, calls } = setup()
    config.shortcuts.lookupWordOnShortcut = shortcut
    config.selection.excludedPrograms = ['Excluded']
    let pinned = true
    runtime.windowManager.isSelectionExplanationPinned = () => pinned
    runtime.selectionHookService.getCapabilities = () => ({ supported: true })
    runtime.selectionHookService.start = (options) => {
      calls.push(options)
      return { running: true }
    }
    runtime.refreshSelectionHook()
    assert.deepEqual(calls[0], { passiveMode: false, excludedPrograms: ['Excluded'] })
    pinned = false
    runtime.refreshSelectionHook()
    assert.deepEqual(
      calls[1],
      shortcut ? { passiveMode: true, excludedPrograms: ['Excluded'] } : 'stop selection'
    )
    assert.equal(config.featureFlags.lookupWordOnSelection, false)
    runtime.disposed = true
    runtime.refreshSelectionHook()
    assert.equal(calls.length, 2)
  })
}
