/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const assert = require('node:assert/strict')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const esbuild = require('esbuild')

async function loadController() {
  const root = path.resolve(__dirname, '../..')
  const handles = new Map()
  const listeners = new Map()
  const result = await esbuild.build({
    stdin: {
      contents:
        "export { DictionaryEntryController } from './src/main/controller/dictionary-entry'",
      resolveDir: root,
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['@dictol/mdict-native'],
    write: false,
    plugins: [
      {
        name: 'mock-electron',
        setup(build) {
          build.onResolve({ filter: /^electron$/ }, () => ({
            path: 'electron',
            namespace: 'mock-electron'
          }))
          build.onLoad({ filter: /.*/, namespace: 'mock-electron' }, () => ({
            contents: `
              export const ipcMain = globalThis.__dictolTestIpcMain;
              export const app = { getPath: () => '/tmp' };
            `,
            loader: 'js'
          }))
        }
      }
    ]
  })

  globalThis.__dictolTestIpcMain = {
    handle(channel, fn) {
      handles.set(channel, fn)
    },
    on(channel, fn) {
      listeners.set(channel, fn)
    }
  }
  const filename = path.join(root, 'dictionary-entry-controller-test.cjs')
  const mod = new Module(filename, module)
  mod.filename = filename
  mod.paths = Module._nodeModulePaths(root)
  mod._compile(result.outputFiles[0].text, filename)
  delete globalThis.__dictolTestIpcMain
  return { DictionaryEntryController: mod.exports.DictionaryEntryController, handles, listeners }
}

function createDeferred() {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}

test('concurrent candidate searches and Enter submit queries in the same window do not cancel each other', async () => {
  const { DictionaryEntryController, handles, listeners } = await loadController()
  const calls = []
  const db = {
    async searchDictionaryEntries(prefix, limit, _groupId, _onUnavailable, signal) {
      const gate = createDeferred()
      const call = { prefix, limit, signal, gate }
      calls.push(call)
      await gate.promise
      if (signal?.aborted) return []
      return [{ word: `${prefix}:${limit}`, normalizedWord: prefix, dictionaryIds: ['1'] }]
    }
  }
  const runtime = {
    dbService: db,
    dictionarySearchScope: { subscribe: () => () => {}, get: () => undefined, set: () => {} },
    notifyUnavailableDictionaries: () => {}
  }

  const controller = new DictionaryEntryController(runtime)
  controller.mount()

  const searchHandler = handles.get('dictionary-entries:search')
  const cancelListener = listeners.get('dictionary-entries:cancel-search')
  assert.equal(typeof searchHandler, 'function')
  assert.equal(typeof cancelListener, 'function')

  const senderEvent = { sender: { id: 1 } }

  // 1. Simulate CompactTitleBarSearch (limit=10) and collapsed SearchPanel (limit=50)
  // firing concurrently in the same window, plus an Enter submit query (limit=1, no requestId).
  const compactPromise = searchHandler(senderEvent, 'app', 10, null, 'search-1')
  const panelPromise = searchHandler(senderEvent, 'app', 50, null, 'search-2')
  const enterPromise = searchHandler(senderEvent, 'app', 1, null)

  assert.equal(calls.length, 3)
  assert.equal(calls[0].signal?.aborted, false)
  assert.equal(calls[1].signal?.aborted, false)
  assert.equal(calls[2].signal, undefined)

  // Release all three and verify none were cancelled by each other.
  for (const call of calls) call.gate.resolve()
  const [compactResult, panelResult, enterResult] = await Promise.all([
    compactPromise,
    panelPromise,
    enterPromise
  ])
  assert.equal(compactResult[0]?.word, 'app:10')
  assert.equal(panelResult[0]?.word, 'app:50')
  assert.equal(enterResult[0]?.word, 'app:1')

  // 2. Explicit cancelSearch cancels only the targeted requestId, leaving sibling requests intact.
  calls.length = 0
  const stalePromise = searchHandler(senderEvent, 'ap', 10, null, 'search-3')
  const freshPromise = searchHandler(senderEvent, 'app', 10, null, 'search-4')
  cancelListener(senderEvent, 'search-3')

  assert.equal(calls[0].signal?.aborted, true)
  assert.equal(calls[1].signal?.aborted, false)

  for (const call of calls) call.gate.resolve()
  assert.deepEqual(await stalePromise, [])
  assert.equal((await freshPromise)[0]?.word, 'app:10')

  // 3. Invalid requestId throws at the input boundary.
  await assert.rejects(() => searchHandler(senderEvent, 'app', 10, null, ''), /无效的搜索请求 ID/)
})
