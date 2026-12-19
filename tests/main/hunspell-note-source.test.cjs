/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type, @typescript-eslint/no-empty-function */
const assert = require('node:assert/strict')
const { once, EventEmitter } = require('node:events')
const Module = require('node:module')
const path = require('node:path')
const { test } = require('node:test')
const esbuild = require('esbuild')
const { parse } = require('parse5')

const root = path.resolve(__dirname, '../..')

function load(entry, mocks = {}) {
  mocks = { '@electron-toolkit/utils': {}, ...mocks }
  const file = path.join(root, entry)
  const bundled = esbuild.buildSync({
    entryPoints: [file],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    external: Object.keys(mocks),
    write: false
  })
  const compiled = new Module(file, module)
  compiled.filename = file
  compiled.paths = module.paths
  const originalRequire = compiled.require.bind(compiled)
  compiled.require = (name) => (Object.hasOwn(mocks, name) ? mocks[name] : originalRequire(name))
  compiled._compile(bundled.outputFiles[0].text, file)
  return compiled.exports
}

const { createDictionaryAggregateUrl, createDictionaryEntryUrl } = load(
  'src/main/dictionary-entry-url.ts'
)
const headwords = ['сталь', 'стать']
const exactUrl = createDictionaryEntryUrl(8, 'сталь')
const headwordsUrl = createDictionaryEntryUrl(8, 'стали', { headwords })

test('entry documents expose escaped source headwords only when showing distinct forms', async () => {
  const protocols = new Map()
  const { DictionaryResourceProtocolHandlers } = load('src/main/resource-protocol-handlers.ts', {
    electron: { session: { defaultSession: { protocol: { handle() {} } } } },
    './app-runtime': {},
    './dictionary-index-manager': {},
    './service/dictionary-note-image': {},
    './resource-protocol': {}
  })
  const handlers = new DictionaryResourceProtocolHandlers(
    {
      dbService: { getDictionary: async () => ({ name: 'Fixture', customCss: '' }) },
      dictionaryIndexManager: {
        acquire: async () => ({
          index: {
            exact: async (keyText) => [
              { keyText, normalizedKey: 'shared', keyOrdinal: keyText === 'сталь' ? 1n : 2n }
            ]
          }
        })
      },
      mdictResourceManager: {
        getEntryByLocators: async (id, word) => ({
          dictionaryId: String(id),
          word,
          html: '<p>definition</p>'
        })
      }
    },
    {
      protocol: { handle: (scheme, handler) => protocols.set(scheme, handler) },
      webRequest: { onBeforeRequest() {}, onBeforeSendHeaders() {} }
    }
  )
  handlers.register()
  async function readEntry(url) {
    const response = await protocols.get('dictol-entry')(new Request(url))
    assert.equal(response.status, 200)
    const document = parse(await response.text())
    return document.childNodes
      .find(({ nodeName }) => nodeName === 'html')
      .childNodes.find(({ nodeName }) => nodeName === 'body').childNodes
  }

  const second = 'word" onclick="wrong & <extra>\''
  const sections = await readEntry(
    createDictionaryEntryUrl(8, 'стали', { headwords: ['сталь', second] })
  )
  assert.deepEqual(
    sections.map(({ nodeName }) => nodeName),
    ['section', 'hr', 'section']
  )
  assert.deepEqual(sections[1].attrs, [{ name: 'class', value: 'dictol-entry-separator' }])
  assert.deepEqual(sections[2].attrs, [
    { name: 'class', value: 'dictol-headword' },
    { name: 'data-dictol-headword', value: second }
  ])
  assert.deepEqual(
    (await readEntry(exactUrl)).map(({ nodeName }) => nodeName),
    ['p']
  )
})

test('resolved MDX links only suppress duplicate records in the same dictionary document', async () => {
  const { MdictResourceManager } = load('src/main/mdict-resource-manager.ts')
  const manager = new MdictResourceManager({})
  manager.acquire = async () => ({
    readIndexRecords: async (records) =>
      records.map((record) => (record === '@@@LINK=go' ? 'go definition' : record))
  })
  const seen = new Set()
  const original = await manager.getEntryByLocators(8, 'went', ['past tense', '@@@LINK=go'], seen)
  assert.match(original.html, /past tense.*go definition/)
  assert.equal(await manager.getEntryByLocators(8, 'go', ['go definition'], seen), null)
  const partial = await manager.getEntryByLocators(
    8,
    'going',
    ['go definition', 'extra', 'extra'],
    seen
  )
  assert.equal(partial.html, 'extra')
  assert.equal((await manager.getEntryByLocators(8, 'go', ['go definition'])).html, 'go definition')
})

function noteFixture() {
  const notes = new EventEmitter()
  const db = {
    createDictionaryNote: async (note) => notes.emit('note', note),
    lookupDictionaryEntryGroup: async () => ({ dictionaries: [{ dictionaryId: '8', headwords }] })
  }
  let url = ''
  const scripts = []
  const view = {
    isVisible: true,
    isDestroyed: false,
    getURL: () => url,
    acceptsSender: (id) => id === 9,
    acceptsHostSender: (id) => id === 11,
    show() {},
    sendToMainWindow() {},
    async loadURL(nextUrl) {
      url = nextUrl
    },
    webContents: new EventEmitter()
  }
  view.webContents.setWindowOpenHandler = () => {}
  view.webContents.executeJavaScript = async (source) => {
    scripts.push(source)
    return [url.includes('/__dictol_aggregate') ? '8' : null, 'СТАТЬ']
  }
  const runtime = {
    dbService: db,
    activeDictionaryView: view,
    dictionarySearchScope: { get: () => 2 },
    windowManager: {
      selectionExplanationView: view,
      selectionExplanationWindow: { isVisible: () => true, isDestroyed: () => false }
    },
    mainWindow: { webContents: { send: (channel, value) => notes.emit(channel, value) } },
    appConfig: { load: () => ({ aiLookup: { enabled: false } }) }
  }
  return { runtime, view, notes, scripts }
}

test('text excerpts use the second selected headword and an exact page keeps its original term', async () => {
  const { DictionaryViewController } = load('src/main/controller/dictionary-view.ts', {
    electron: { ipcMain: { handle() {}, on() {} } },
    '../lib/dictionary-context-image': {},
    '../service/dictionary-note-image': {}
  })
  const { runtime, view, notes, scripts } = noteFixture()
  const controller = new DictionaryViewController(runtime)
  await controller.show({ sender: { id: 11 } }, { dictionaryId: '8', term: 'стали', headwords })
  const nextNote = once(notes, 'note')
  const notification = once(notes, 'note-creation-result')
  controller.createNote({ sender: { id: 9 } }, 'second definition', 8)
  const [note] = await nextNote
  assert.equal(view.getURL(), headwordsUrl)
  assert.equal(note.sourceEntryTerm, 'стать')
  assert.deepEqual(note.relatedTerms, ['стали', 'стать'])
  assert.deepEqual((await notification)[0], { status: 'success', relatedTerms: ['стали', 'стать'] })
  assert.equal(note.sourceDictionaryId, '8')

  scripts.length = 0
  await controller.show({ sender: { id: 11 } }, { dictionaryId: '8', term: 'сталь' })
  const exactNote = once(notes, 'note')
  controller.createNote({ sender: { id: 9 } }, 'exact definition', 8)
  assert.equal((await exactNote)[0].sourceEntryTerm, 'сталь')
  assert.equal(view.getURL(), exactUrl)
  assert.deepEqual(scripts, [])
})

test('aggregate image excerpts use the clicked headword and keep rewritten resource ID precedence', async () => {
  let menuItems
  const { DictionaryViewController } = load('src/main/controller/dictionary-view.ts', {
    electron: {
      Menu: {
        buildFromTemplate: (items) => {
          menuItems = items
          return { popup() {} }
        }
      }
    },
    '../lib/dictionary-context-image': {
      readDictionaryContextImage: async () => ({
        bytes: Buffer.from('fixture'),
        mimeType: 'image/png'
      }),
      convertDictionaryContextImageToPng: async ({ bytes }) => bytes
    },
    '../service/dictionary-note-image': {
      createDictionaryNoteWithImages: (db, note) => db.createDictionaryNote(note)
    }
  })
  const { runtime, view, notes } = noteFixture()
  const controller = new DictionaryViewController(runtime)
  await controller.showAggregate({ sender: { id: 11 } }, { term: 'стали' })
  assert.equal(view.getURL(), createDictionaryAggregateUrl('стали'))

  async function extractImage(srcURL) {
    controller.showContextMenu(view, { hasImageContents: true, srcURL, x: 13, y: 21 })
    const nextNote = once(notes, 'note')
    menuItems.find((item) => item.label === '摘抄').click()
    return (await nextNote)[0]
  }

  const note = await extractImage('dictol-entry://dictionary-8.dictol/image.png')
  assert.deepEqual(note.relatedTerms, ['стали', 'стать'])
  assert.equal(note.sourceEntryTerm, 'стать')
  assert.equal(note.sourceDictionaryId, '8')
  const crossDictionary = await extractImage('dictol-entry://dictionary-4.dictol/image.png')
  assert.equal(crossDictionary.sourceEntryTerm, 'стали')
  assert.equal(crossDictionary.sourceDictionaryId, '4')
})

test('selection explanation excerpts use the second selected headword', async () => {
  const { SelectionExplanationAction } = load('src/main/action/selection-explanation.ts', {
    electron: {},
    '../ocr/ocr': {},
    '../lib/dictionary-context-image': {},
    '../service/dictionary-note-image': {},
    '../selection-window-behavior': {}
  })
  const { runtime, view, notes } = noteFixture()
  await view.loadURL(headwordsUrl)
  const explanation = new SelectionExplanationAction(runtime)
  explanation.explanationPayload = {
    mode: 'dictionary',
    state: 'content',
    word: 'стали',
    activeDictionaryId: '8'
  }
  explanation.loadedExplanationDictionaryId = '8'
  const nextNote = once(notes, 'note')
  await explanation.createTextNote('second definition')
  const [note] = await nextNote
  assert.deepEqual(note.relatedTerms, ['стали', 'стать'])
  assert.equal(note.sourceEntryTerm, 'стать')
  assert.equal(note.sourceDictionaryId, '8')
})
