/* eslint-disable @typescript-eslint/no-empty-function */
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
const source = load('src/main/lib/dictionary-note-source.ts')
const headwords = ['сталь', 'стать']
const exactUrl = createDictionaryEntryUrl(8, 'сталь')
const headwordsUrl = createDictionaryEntryUrl(8, 'стали', { headwords })

test('entry documents expose escaped Record headwords including LINK without Hunspell', async () => {
  const protocols = new Map()
  const batches = []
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
            exactBatch: async (words) =>
              words.map((keyText) => [
                {
                  keyText,
                  locator: Buffer.from(keyText),
                  normalizedKey: 'shared',
                  keyOrdinal: keyText === 'сталь' ? 1n : 2n
                }
              ])
          }
        })
      },
      mdictResourceManager: {
        readRecords: async (id, requests) => {
          assert.equal(id, 8)
          batches.push(requests)
          return requests.map(({ headword }) => ({
            headword: headword === 'went' ? 'go' : headword,
            html: '<p>definition</p>'
          }))
        }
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
  assert.deepEqual(batches, [
    ['сталь', second].map((headword) => ({ headword, locator: Buffer.from(headword) }))
  ])
  assert.deepEqual(
    sections.map(({ nodeName }) => nodeName),
    ['section', 'hr', 'section']
  )
  assert.deepEqual(sections[1].attrs, [
    { name: 'class', value: 'dictol-entry-separator' },
    { name: 'data-headword-change', value: '' }
  ])
  assert.deepEqual(sections[2].attrs, [
    { name: 'class', value: 'dictol-headword dictol-body-8' },
    { name: 'data-dictol-headword', value: second }
  ])
  assert.deepEqual(
    (await readEntry(exactUrl)).map(({ nodeName }) => nodeName),
    ['p']
  )
  const response = await protocols.get('dictol-entry')(
    new Request(createDictionaryEntryUrl(8, 'went'))
  )
  assert.match(await response.text(), /<body data-dictol-headword="go">/)
})

test('DIDX requests preserve word priority, sort each word and limit each separately', async () => {
  const { collectRecordRequests } = load('src/main/dictionary-records.ts')
  const hit = (keyText, ordinal) => ({
    keyText,
    keyOrdinal: BigInt(ordinal),
    locator: Buffer.from([ordinal])
  })
  const matches = {
    went: [hit('Went', 30), hit('went', 29)],
    go: Array.from({ length: 11 }, (_, i) => hit('go', 11 - i))
  }
  const { requests, isTruncated } = await collectRecordRequests(
    {
      exactBatch: async (words) => {
        assert.deepEqual(words, ['missing', 'went', 'go'])
        return words.map((word) => matches[word] ?? [])
      }
    },
    ['missing', 'went', 'go']
  )
  assert.equal(isTruncated, true)
  assert.deepEqual(
    requests.map((r) => r.locator[0]),
    [29, 30, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  )
  assert.deepEqual(
    requests.slice(0, 2).map((r) => r.headword),
    ['went', 'Went']
  )
})

test('resource manager forwards one ordered batch and retains identical HTML at distinct locations', async () => {
  const { MdictResourceManager } = load('src/main/mdict-resource-manager.ts')
  const { MdictResourceFiles } = load('src/main/mdict-resource-files.ts')
  const requests = ['went', 'go', 'go'].map((headword, i) => ({
    headword,
    locator: Buffer.from([i])
  }))
  const records = [
    { headword: 'go', html: 'same' },
    { headword: 'go', html: 'same' }
  ]
  let calls = 0
  const manager = new MdictResourceManager({})
  manager.acquire = async (id) =>
    new MdictResourceFiles(
      id,
      {
        async readRecords(batch) {
          calls++
          assert.equal(id, 8)
          assert.deepEqual(batch, requests)
          return records
        }
      },
      null
    )
  assert.deepEqual(await manager.readRecords(8, []), [])
  assert.equal(await manager.readRecords(8, requests), records)
  assert.equal(calls, 1)
})

function noteFixture() {
  const notes = new EventEmitter()
  const db = {
    createDictionaryNote: async (note) => notes.emit('note', note),
    lookupDictionaryEntryGroup: async () => assert.fail('unexpected second lookup')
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
    async loadURL(nextUrl, { extraHeaders }) {
      url = nextUrl
      const term = new URL(url).searchParams.get('term')
      const words = term === 'went' ? ['went', 'go'] : term === 'стали' ? headwords : [term]
      source.registerDictionaryNoteRecords(
        new Request(url, { headers: { 'x-dictol-note-page': extraHeaders.split(':')[1].trim() } }),
        [{ dictionaryId: 8, records: words.map((headword) => ({ headword })) }]
      )
    },
    webContents: new EventEmitter()
  }
  view.webContents.setWindowOpenHandler = () => {}
  view.webContents.executeJavaScript = async (source) => {
    scripts.push(source)
    const term = new URL(url).searchParams.get('term')
    return [
      url.includes('/__dictol_aggregate') ? '8' : null,
      term === 'сталь' ? 0 : 1,
      term === 'went' ? 'go' : term === 'сталь' ? term : 'стать'
    ]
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
    '../lib/dictionary-note-source': source,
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
  assert.equal(scripts.length, 1)
  await controller.show({ sender: { id: 11 } }, { dictionaryId: '8', term: 'went' })
  const linked = once(notes, 'note')
  await controller.createTextNote(view, 'linked')
  assert.deepEqual((await linked)[0].relatedTerms, ['went', 'go'])
  view.webContents.executeJavaScript = async () => [null, 0, 'went']
  const direct = once(notes, 'note')
  await controller.createTextNote(view, 'direct')
  assert.deepEqual((await direct)[0].relatedTerms, ['went'])
  notes.on('note', () => assert.fail('unexpected note'))
  for (const invalid of [
    [null, 1, 'went'],
    [null, 1, 'fake'],
    [null, 2, 'go']
  ]) {
    view.webContents.executeJavaScript = async () => invalid
    assert.equal(await source.readDictionaryNoteLocation(view, 8), undefined)
  }
  view.webContents.executeJavaScript = async () => {
    await source.loadDictionaryNotePage(view, view.getURL())
    return [null, 1, 'go']
  }
  assert.equal(await source.readDictionaryNoteLocation(view, 8), undefined)
})

test('aggregate image excerpts use the clicked headword and reject conflicting resource IDs', async () => {
  let menuItems
  let duringConversion
  const { DictionaryViewController } = load('src/main/controller/dictionary-view.ts', {
    electron: {
      Menu: {
        buildFromTemplate: (items) => {
          menuItems = items
          return { popup() {} }
        }
      }
    },
    '../lib/dictionary-note-source': source,
    '../lib/dictionary-context-image': {
      readDictionaryContextImage: async () => ({
        bytes: Buffer.from('fixture'),
        mimeType: 'image/png'
      }),
      convertDictionaryContextImageToPng: async ({ bytes }) => {
        await duringConversion?.()
        return bytes
      }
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
  let saved = false
  notes.on('note', () => {
    saved = true
  })
  await controller.createImageNote(view, {
    srcURL: 'dictol-entry://dictionary-4.dictol/image.png',
    x: 13,
    y: 21
  })
  assert.equal(saved, false)
  duringConversion = () => source.loadDictionaryNotePage(view, view.getURL())
  await controller.createImageNote(view, {
    srcURL: 'dictol-entry://dictionary-8.dictol/image.png',
    x: 13,
    y: 21
  })
  duringConversion = undefined
  assert.equal(saved, false)
  menuItems.find((item) => item.label === '摘抄').click()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(saved, false)
})

test('selection explanation validates text and image sources with and without Hunspell', async () => {
  const { SelectionExplanationAction } = load('src/main/action/selection-explanation.ts', {
    electron: {},
    '../ocr/ocr': {},
    '../lib/dictionary-note-source': source,
    '../lib/dictionary-context-image': {
      readDictionaryContextImage: async () => ({ bytes: Buffer.from('fixture') }),
      convertDictionaryContextImageToPng: async ({ bytes }) => bytes
    },
    '../service/dictionary-note-image': {
      createDictionaryNoteWithImages: (db, note) => db.createDictionaryNote(note)
    },
    '../selection-window-behavior': {}
  })
  const { runtime, view, notes } = noteFixture()
  await source.loadDictionaryNotePage(view, headwordsUrl)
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
  await source.loadDictionaryNotePage(view, createDictionaryEntryUrl(8, 'went'))
  explanation.explanationPayload.word = 'went'
  const linked = once(notes, 'note')
  await explanation.createTextNote('linked')
  assert.deepEqual((await linked)[0].relatedTerms, ['went', 'go'])
  const image = once(notes, 'note')
  await explanation.createImageNote(view, {
    x: 5,
    y: 6,
    srcURL: 'dictol-entry://dictionary-8.dictol/image.png'
  })
  const [saved] = await image
  assert.equal(saved.sourceEntryTerm, 'go')
  assert.deepEqual(saved.relatedTerms, ['went', 'go'])
})
