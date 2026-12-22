// Run with Electron and a temporary --user-data-dir.
const assert = require('node:assert/strict')
const { app, BrowserWindow, protocol, session } = require('electron')
const { resolve } = require('node:path')
const esbuild = require('esbuild')

protocol.registerSchemesAsPrivileged([
  { scheme: 'dictol-entry', privileges: { standard: true, secure: true, supportFetchAPI: true } }
])

async function run() {
  app.setAppPath(resolve(__dirname, '../..'))
  const build = esbuild.buildSync({
    stdin: {
      contents: ['lib/dictionary-note-source', 'resource-protocol-handlers', 'dictionary-entry-url']
        .map((file) => 'export * from "./src/main/' + file + '"')
        .join('\n'),
      resolveDir: resolve(__dirname, '../..')
    },
    bundle: true,
    write: false,
    platform: 'node',
    packages: 'external',
    external: [
      './app-runtime',
      './dictionary-index-manager',
      './service/dictionary-note-image',
      './resource-protocol'
    ]
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', build.outputFiles[0].text)(
    mod,
    mod.exports,
    (name) => (name.startsWith('./') ? {} : require(name))
  )
  const {
    DictionaryResourceProtocolHandlers,
    loadDictionaryNotePage,
    readDictionaryNoteLocation,
    createDictionaryEntryUrl,
    createDictionaryAggregateUrl
  } = mod.exports
  const partition = 'notes-test'
  const runtime = {
    dbService: {
      getDictionary: async () => ({ name: 'Fixture', customCss: '' }),
      lookupDictionaryMatches: async (term) => ({
        dictionaries: [8, 9].map((id) => ({
          dictionary: { id, name: 'Fixture', customCss: '' },
          match: { groups: [[{ keyText: term, keyOrdinal: 0n, locator: Buffer.from(term) }]] }
        }))
      })
    },
    appConfig: { load: () => ({ aggregateLayout: 'vertical' }) },
    dictionarySearchScope: { get: () => 1 },
    dictionaryIndexManager: {
      acquire: async () => ({
        index: {
          exactBatch: async (words) =>
            words.map((keyText) => [{ keyText, locator: Buffer.from(keyText) }])
        }
      })
    },
    mdictResourceManager: {
      readRecords: async (id, requests) =>
        (id === 9 ? ['other'] : requests[0].headword === 'alias' ? ['go'] : ['went', 'go']).map(
          (headword) => ({
            headword,
            html:
              '<p class="' +
              headword +
              '"><span data-dictol-headword="fake">definition</span><img width="20" height="20"></p>'
          })
        )
    }
  }
  new DictionaryResourceProtocolHandlers(runtime, session.fromPartition(partition)).register()
  function makeView() {
    const window = new BrowserWindow({ show: false, webPreferences: { partition } })
    return {
      webContents: window.webContents,
      loadURL: (...args) => window.loadURL(...args),
      getURL: () => window.webContents.getURL(),
      isVisible: true,
      isDestroyed: false
    }
  }
  const view = makeView()
  const other = makeView()
  const url = createDictionaryEntryUrl(8, 'went', { anchor: 'example' })
  await Promise.all([view, other].map((v) => loadDictionaryNotePage(v, url)))
  async function check(v, id, word) {
    const point = await v.webContents.executeJavaScript(`(()=>{
      const p=document.querySelector('p.${word}')
      window.getSelection().selectAllChildren(p.querySelector('span'))
      const rect=p.querySelector('img').getBoundingClientRect()
      return {x:rect.x+1,y:rect.y+1}
    })()`)
    for (const target of [undefined, point]) {
      assert.deepEqual(await readDictionaryNoteLocation(v, id, target), {
        dictionaryId: word === 'other' ? 9 : 8,
        headword: word
      })
    }
  }
  await check(view, 8, 'went')
  await loadDictionaryNotePage(view, createDictionaryEntryUrl(8, 'went', { anchor: 'next' }))
  await check(view, 8, 'go')
  await check(other, 8, 'go')
  await loadDictionaryNotePage(view, createDictionaryEntryUrl(8, 'alias'))
  await check(view, 8, 'go')
  runtime.dictionaryIndexManager.acquire = assert.fail
  await loadDictionaryNotePage(view, createDictionaryAggregateUrl('went'))
  await check(view, undefined, 'go')
  await check(view, undefined, 'other')
  await view.webContents.executeJavaScript(
    "document.querySelector('p.other').closest('section').dataset.dictolHeadword='go'"
  )
  assert.equal(await readDictionaryNoteLocation(view), undefined)
  await check(other, 8, 'went')
  console.log('Electron note sources passed')
}
app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error)
      app.exit(1)
    }
  )
