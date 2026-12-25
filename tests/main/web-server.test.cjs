const assert = require('node:assert/strict')
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { test } = require('node:test')
const BetterSqlite3 = require('better-sqlite3')
const esbuild = require('esbuild')

async function loadModules() {
  const root = path.resolve(__dirname, '../..')
  const result = await esbuild.build({
    stdin: {
      contents: [
        "export { parseWebServerConfigInput, DEFAULT_WEB_SERVER_CONFIG } from './src/shared/web-server'",
        "export { AppConfigStore } from './src/main/app-config'",
        "export { createConcatenatedEntryDocument } from './src/main/aggregate-entry-rewriter'",
        "export { rewriteDictionaryCss } from './src/main/entry-css-rewriter'",
        "export { createWebEntryDocument } from './src/main/entry-document'",
        "export { isLocalCompanionPath } from './src/main/local-companion'",
        "export { createWebDictionaryApp } from './src/main/web-server-app'",
        "export { WebServerManager } from './src/main/web-server-manager'"
      ].join('\n'),
      resolveDir: root,
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['better-sqlite3'],
    write: false,
    plugins: [
      {
        name: 'mock-electron-and-mdict-native',
        setup(build) {
          build.onResolve({ filter: /^(electron|@dictol\/mdict-native)$/ }, ({ path: id }) => ({
            path: id,
            namespace: 'mock'
          }))
          build.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path: id }) => {
            if (id === 'electron') {
              return {
                contents: [
                  'export const app = { getPath: () => "", getAppPath: () => process.cwd(), isPackaged: false }',
                  'export const session = {}',
                  'export const ipcMain = {}',
                  'export class BrowserWindow {}'
                ].join('\n'),
                loader: 'js'
              }
            }
            return {
              contents: `
                const getState = () => globalThis.__webServerNativeMock;
                export class DidxIndex {
                  constructor(indexPath, mdxPath) {
                    this.indexPath = indexPath;
                    this.mdxPath = mdxPath;
                    this.closed = false;
                    getState().openedIndexes.push(this);
                  }
                  static async openForMdx(indexPath, mdxPath) {
                    return new DidxIndex(indexPath, mdxPath);
                  }
                  async exactBatch(queries) {
                    return Promise.all(queries.map(query => this.exact(query)));
                  }
                  async exact(query) {
                    const dict = getState().dictionariesByMdx.get(this.mdxPath);
                    if (!dict) return [];
                    const lower = query.trim().toLowerCase();
                    return dict.entries
                      .map((item, idx) => ({
                        keyText: item.word,
                        normalizedKey: item.word.toLowerCase(),
                        locator: Buffer.from(String(idx)),
                        keyOrdinal: BigInt(idx + 1),
                        matchKind: 'exact'
                      })).filter((item) => item.normalizedKey === lower);
                  }
                  async loose() { return []; }
                  async prefix(query) {
                    const dict = getState().dictionariesByMdx.get(this.mdxPath);
                    if (!dict) return [];
                    const lower = query.trim().toLowerCase();
                    return dict.entries
                      .filter((item) => item.word.toLowerCase().startsWith(lower))
                      .map((item, idx) => ({
                        keyText: item.word,
                        normalizedKey: item.word.toLowerCase(),
                        locator: Buffer.from(item.word, 'utf8'),
                        keyOrdinal: BigInt(idx + 1),
                        matchKind: 'prefix'
                      }));
                  }
                  async normalCandidates(query, limit) {
                    return [
                      ...(await this.exact(query)).slice(0, limit),
                      ...(await this.loose(query, limit)),
                      ...(await this.prefix(query, limit))
                    ];
                  }
                  async fuzzy(query) {
                    const dict = getState().dictionariesByMdx.get(this.mdxPath);
                    const words = dict?.fuzzyByQuery?.get(query.trim().toLowerCase()) ?? [];
                    return words.map((word, idx) => ({
                      keyText: word,
                      normalizedKey: word.toLowerCase(),
                      locator: Buffer.from(String(idx)),
                      keyOrdinal: BigInt(idx + 1),
                      matchKind: 'fuzzy',
                      distance: 1
                    }));
                  }
                  async wildcard() { return []; }
                  async candidates(query) { return this.prefix(query); }
                  close() {
                    this.closed = true;
                    return true;
                  }
                }
                export class DidxCancelToken {
                  constructor() {
                    this.isCancelled = false;
                  }
                  cancel() {
                    this.isCancelled = true;
                  }
                }
                export class Mdx {
                  constructor(filePath) {
                    this.filePath = filePath;
                    this.closed = false;
                    getState().openedMdx.push(this);
                  }
                  static open(filePath) {
                    return new Mdx(filePath);
                  }
                  async readRecords(requests) {
                    const dict = getState().dictionariesByMdx.get(this.filePath);
                    return requests.map(({ headword, locator }) => ({
                      headword, html: dict.entries[Number(locator.toString())].html
                    }));
                  }
                  close() {
                    this.closed = true;
                    return true;
                  }
                }
                export class MddList {
                  constructor(paths) {
                    this.paths = paths;
                    this.closed = false;
                    getState().openedMdd.push(this);
                  }
                  static open(paths) {
                    return new MddList(paths);
                  }
                  async findKey(candidate) {
                    const normalized = candidate.replace(/^\\\\+/, '').replaceAll('\\\\', '/').toLowerCase();
                    for (const p of this.paths) {
                      const map = getState().mddByPath.get(p);
                      if (map && map.has(normalized)) {
                        const buf = map.get(normalized);
                        return { keyText: candidate, volume: 0, recordStart: 0n, recordEnd: BigInt(buf.length), _buf: buf };
                      }
                    }
                    return null;
                  }
                  async readRecord(_vol, _start, _end) {
                    return Buffer.alloc(0);
                  }
                  close() {
                    this.closed = true;
                    return true;
                  }
                }
                // Patch readRecord to return exact bytes stored on findKey lookup
                const origFindKey = MddList.prototype.findKey;
                MddList.prototype.findKey = async function(candidate) {
                  const res = await origFindKey.call(this, candidate);
                  if (res) this._lastBuf = res._buf;
                  return res;
                };
                MddList.prototype.readRecord = async function() {
                  return this._lastBuf || Buffer.alloc(0);
                };
              `,
              loader: 'js'
            }
          })
        }
      }
    ]
  })
  const compiled = new Module(path.join(root, 'test-web-server-bundle.cjs'), module)
  compiled.filename = path.join(root, 'test-web-server-bundle.cjs')
  compiled.paths = module.paths
  compiled._compile(result.outputFiles[0].text, compiled.filename)
  return compiled.exports
}

function createTestDatabase(dbPath) {
  const db = new BetterSqlite3(dbPath)
  db.pragma('journal_mode = WAL')
  db.exec(`
    CREATE TABLE dictionary (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT,
      record_count INTEGER,
      dict_path TEXT,
      external INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      custom_css TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ready',
      created_at TEXT NOT NULL DEFAULT '2026-11-30T00:00:00.000Z',
      updated_at TEXT NOT NULL DEFAULT '2026-11-30T00:00:00.000Z'
    );
    CREATE TABLE dictionary_index (
      dictionary_id INTEGER PRIMARY KEY REFERENCES dictionary(id) ON DELETE CASCADE,
      format_version INTEGER NOT NULL DEFAULT 3,
      source_fingerprint TEXT,
      normalization_version INTEGER NOT NULL DEFAULT 2,
      comparison_version INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'ready',
      entry_count INTEGER,
      term_count INTEGER,
      file_size INTEGER,
      built_at TEXT,
      created_at TEXT NOT NULL DEFAULT '2026-11-30T00:00:00.000Z',
      updated_at TEXT NOT NULL DEFAULT '2026-11-30T00:00:00.000Z'
    );
    CREATE TABLE dictionary_file (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dictionary_id INTEGER NOT NULL REFERENCES dictionary(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      file_path TEXT NOT NULL UNIQUE,
      file_type TEXT NOT NULL,
      file_size INTEGER,
      last_modified INTEGER,
      checksum TEXT,
      format_version TEXT,
      is_encrypted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT '2026-11-30T00:00:00.000Z',
      updated_at TEXT NOT NULL DEFAULT '2026-11-30T00:00:00.000Z'
    );
    CREATE TABLE dictionary_group (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT '2026-11-30T00:00:00.000Z',
      updated_at TEXT NOT NULL DEFAULT '2026-11-30T00:00:00.000Z'
    );
    CREATE TABLE dictionary_group_member (
      group_id INTEGER NOT NULL REFERENCES dictionary_group(id) ON DELETE CASCADE,
      dictionary_id INTEGER NOT NULL REFERENCES dictionary(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT '2026-11-30T00:00:00.000Z',
      updated_at TEXT NOT NULL DEFAULT '2026-11-30T00:00:00.000Z',
      PRIMARY KEY (group_id, dictionary_id)
    );
    CREATE TABLE online_dictionary (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      favicon_url TEXT NOT NULL,
      url_template TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT '2026-11-30T00:00:00.000Z',
      updated_at TEXT NOT NULL DEFAULT '2026-11-30T00:00:00.000Z'
    );
  `)
  return db
}

test('web server config validation and AppConfigStore persistence', async () => {
  const { parseWebServerConfigInput, AppConfigStore } = await loadModules()

  assert.throws(
    () =>
      parseWebServerConfigInput({
        port: 80,
        allowLan: false,
        authEnabled: false,
        authToken: ''
      }),
    /1024/
  )

  assert.throws(
    () =>
      parseWebServerConfigInput({
        port: 8765,
        allowLan: true,
        authEnabled: true,
        authToken: '   '
      }),
    /访问密码/
  )

  const parsed = parseWebServerConfigInput({
    port: 9090,
    allowLan: true,
    dictionaryGroupId: 2,
    authEnabled: true,
    authToken: '  SECRET-123  '
  })
  assert.deepEqual(parsed, {
    port: 9090,
    allowLan: true,
    dictionaryGroupId: 2,
    authEnabled: true,
    authToken: 'SECRET-123'
  })

  const dir = mkdtempSync(path.join(tmpdir(), 'dictol-web-cfg-'))
  try {
    const store = new AppConfigStore(path.join(dir, 'config.json'))
    const initial = store.load()
    assert.equal(initial.webServer.port, 8765)
    assert.equal(initial.webServer.allowLan, false)
    assert.equal(initial.webServer.authEnabled, false)

    store.save({ ...initial, webServer: parsed })
    const reloaded = store.load()
    assert.deepEqual(reloaded.webServer, parsed)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('concatenated-entry web target rewrites CSS, media, sound://, file://, and entry:// URLs', async () => {
  const { createConcatenatedEntryDocument, createWebEntryDocument, rewriteDictionaryCss } =
    await loadModules()

  const html = createConcatenatedEntryDocument(
    [
      {
        dictionaryId: 7,
        dictionaryName: 'Oxford Test',
        records: [
          {
            headword: 'word',
            html: `
          <link rel="stylesheet" href="oald.css" />
          <style>body { background: url(bg.png); min-height: 100vh; }</style>
          <div style="min-height: 50dvh; padding-top: 2vh;">content</div>
          <img src="file:///pics/bird.png" />
          <a href="sound://uk/wren.mp3">UK</a>
          <a href="entry://ephemera#s1">See ephemera</a>
        `
          }
        ],
        customCss: '.hw { color: #356a4d; background: url(icon.svg); }'
      }
    ],
    'vertical',
    { target: 'web' }
  )

  assert.match(html, /href="\/api\/dict\/7\/oald\.css\?dictol-aggregate=1&amp;v=4"/)
  assert.match(html, /src="\/api\/dict\/7\/pics\/bird\.png"/)
  assert.match(html, /href="\/api\/dict\/7\/uk\/wren\.mp3"/)
  assert.match(html, /data-dictol-audio="1"/)
  assert.match(html, /href="entry:\/\/dictionary-7\/ephemera#s1"/)
  assert.match(html, /\.dictol-dictionary-7 \.hw/)
  assert.match(html, /url\(\/api\/dict\/7\/icon\.svg\)/)
  assert.match(html, /url\(\/api\/dict\/7\/bg\.png\)/)
  assert.match(html, /min-height:\s*calc\(100 \* var\(--dictol-vh, 8px\)\)/)
  assert.match(
    html,
    /style="min-height: calc\(50 \* var\(--dictol-vh, 8px\)\); padding-top: calc\(2 \* var\(--dictol-vh, 8px\)\);"/
  )

  const doc = createWebEntryDocument(html, 'abc12345')
  assert.match(doc, /^<!DOCTYPE html>/i)
  assert.match(doc, /\/api\/assets\/dictionary-entry\.css\?v=abc12345/)
  assert.match(doc, /\/api\/assets\/web-entry\.css\?v=abc12345/)
  assert.match(doc, /\/api\/assets\/web-entry\.js\?v=abc12345/)

  const scopedExternal = rewriteDictionaryCss(
    '@import "sub.css"; body .title { font-size: 16px; }',
    7,
    { target: 'web' }
  )
  assert.match(scopedExternal, /sub\.css\?dictol-aggregate=1&v=4/)
  assert.match(scopedExternal, /\.dictol-body-7 \.title/)

  const viewportCssInput = `
    .wrap { min-height: 100vh; max-height: calc(100dvh - 20px); padding: 2svh 4vmin; width: 50vmax; }
    .icon { background: url(100vh.png); }
  `
  const electronCss = rewriteDictionaryCss(viewportCssInput, 7)
  assert.match(electronCss, /min-height:\s*100vh/)
  assert.doesNotMatch(electronCss, /--dictol-vh/)

  const webCss = rewriteDictionaryCss(viewportCssInput, 7, { target: 'web' })
  assert.match(webCss, /min-height:\s*calc\(100 \* var\(--dictol-vh, 8px\)\)/)
  assert.match(webCss, /max-height:\s*calc\(calc\(100 \* var\(--dictol-vh, 8px\)\) - 20px\)/)
  assert.match(
    webCss,
    /padding:\s*calc\(2 \* var\(--dictol-vh, 8px\)\) min\(calc\(4 \* 1vw\), calc\(4 \* var\(--dictol-vh, 8px\)\)\)/
  )
  assert.match(webCss, /width:\s*max\(calc\(50 \* 1vw\), calc\(50 \* var\(--dictol-vh, 8px\)\)\)/)
  assert.match(webCss, /url\(100vh\.png\)/)
})

test('Hono web app reads SQLite readonly, live-updates groups, enforces startup snapshot, serves companion/MDD/Range, and protects auth', async () => {
  const { createWebDictionaryApp } = await loadModules()
  const rootDir = mkdtempSync(path.join(tmpdir(), 'dictol-web-app-'))
  const dbPath = path.join(rootDir, 'dictol.db')
  const dict1Dir = path.join(rootDir, 'dict1')
  const dict2Dir = path.join(rootDir, 'dict2')
  const dict3Dir = path.join(rootDir, 'dict3')
  const indexRoot = path.join(rootDir, 'indexes')
  const cacheRoot = path.join(rootDir, 'cache')
  const rendererRoot = path.join(rootDir, 'renderer')
  const resourcesRoot = path.resolve(__dirname, '../../resources')

  mkdirSync(dict1Dir, { recursive: true })
  mkdirSync(dict2Dir, { recursive: true })
  mkdirSync(dict3Dir, { recursive: true })
  mkdirSync(rendererRoot, { recursive: true })
  writeFileSync(path.join(rendererRoot, 'web.html'), '<!doctype html><title>Dictol Web</title>')
  writeFileSync(path.join(rendererRoot, 'favicon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  writeFileSync(path.join(rendererRoot, 'favicon.ico'), Buffer.from([0x00, 0x00, 0x01, 0x00]))
  writeFileSync(path.join(dict1Dir, 'style.css'), '.sense { color: green; }')
  writeFileSync(path.join(dict1Dir, 'local.js'), 'window.loaded = true')
  writeFileSync(path.join(dict1Dir, 'uk'), 'not a directory')
  writeFileSync(path.join(dict1Dir, 'override.txt'), 'companion-override')

  const mdx1 = path.join(dict1Dir, 'dict1.mdx')
  const mdd1 = path.join(dict1Dir, 'dict1.mdd')
  const mdx2 = path.join(dict2Dir, 'dict2.mdx')
  const mdx3 = path.join(dict3Dir, 'dict3.mdx')

  const audioBytes = Buffer.from('0123456789ABCDEF', 'utf8')
  globalThis.__webServerNativeMock = {
    openedIndexes: [],
    openedMdx: [],
    openedMdd: [],
    dictionariesByMdx: new Map([
      [
        mdx1,
        {
          entries: [
            {
              word: 'ephemeral',
              html: '<link rel="stylesheet" href="style.css" /><a href="sound://uk/ephemeral.mp3">UK</a><p>short-lived</p>'
            }
          ]
        }
      ],
      [
        mdx2,
        {
          entries: [
            { word: 'ephemeral', html: '<p>lasting a very short time</p>' },
            { word: 'wren', html: '<p>small brown bird</p>' },
            { word: 'ephemeral', html: '<p>lasting a very short time</p>' }
          ]
        }
      ],
      [
        mdx3,
        {
          entries: [{ word: 'ephemeral', html: '<p>newly imported after startup</p>' }]
        }
      ]
    ]),
    mddByPath: new Map([
      [
        mdd1,
        new Map([
          ['override.txt', Buffer.from('mdd-version')],
          ['uk/ephemeral.mp3', audioBytes],
          ['sound/a:b?#100%.mp3', audioBytes]
        ])
      ]
    ])
  }

  const db = createTestDatabase(dbPath)
  db.prepare(
    `INSERT INTO dictionary (id, uuid, name, dict_path, enabled, custom_css, sort_order, status)
     VALUES (1, 'uuid-1', 'Oxford', ?, 1, '.custom { opacity: 1; }', 0, 'ready'),
            (2, 'uuid-2', 'Longman', ?, 1, '', 1, 'ready')`
  ).run(dict1Dir, dict2Dir)
  db.prepare(
    `INSERT INTO dictionary_index (dictionary_id, status) VALUES (1, 'ready'), (2, 'ready')`
  ).run()
  db.prepare(
    `INSERT INTO dictionary_file (dictionary_id, file_name, file_path, file_type)
     VALUES (1, 'dict1.mdx', ?, 'mdx'),
            (1, 'dict1.mdd', ?, 'mdd'),
            (2, 'dict2.mdx', ?, 'mdx')`
  ).run(mdx1, mdd1, mdx2)
  db.prepare(
    `INSERT INTO dictionary_group (id, name, sort_order) VALUES (10, '英语学习组', 0)`
  ).run()
  db.prepare(
    `INSERT INTO dictionary_group_member (group_id, dictionary_id, sort_order) VALUES (10, 1, 0)`
  ).run()

  const handle = createWebDictionaryApp({
    databasePath: dbPath,
    indexRoot,
    resourceCacheRoot: cacheRoot,
    resourcesRoot,
    rendererRoot,
    initialConfig: {
      dictionaryGroupId: 10,
      authEnabled: true,
      authToken: 'PASS-2026'
    }
  })

  try {
    // 1. Auth required blocks /api/search, /api/info, /api/dict
    const unauthStatus = await (await handle.app.request('/api/auth/status')).json()
    assert.deepEqual(unauthStatus, { authRequired: true, authenticated: false })

    const blockedSearch = await handle.app.request('/api/search?q=eph')
    assert.equal(blockedSearch.status, 401)

    // Wrong password rejected
    const badLogin = await handle.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'WRONG' })
    })
    assert.equal(badLogin.status, 401)

    // QR auto-login redirect sets HttpOnly cookie and strips ?token=
    const qrRedirect = await handle.app.request('/?q=ephemeral&token=PASS-2026')
    assert.equal(qrRedirect.status, 302)
    assert.equal(qrRedirect.headers.get('location'), '/?q=ephemeral')
    const setCookieHeader = qrRedirect.headers.get('set-cookie')
    assert.ok(setCookieHeader && setCookieHeader.includes('dictol_web_auth='))
    assert.ok(setCookieHeader.includes('HttpOnly'))
    const cookiePair = setCookieHeader.split(';')[0]

    // 2. Authenticated requests respect group 10 (only dictionary 1 initially)
    const info1 = await (
      await handle.app.request('/api/info', { headers: { cookie: cookiePair } })
    ).json()
    assert.deepEqual(info1, { groupName: '英语学习组', dictionaryCount: 1 })

    const lookup1 = await (
      await handle.app.request('/api/lookup?term=ephemeral', { headers: { cookie: cookiePair } })
    ).json()
    assert.equal(lookup1.entry.dictionaries.length, 1)
    assert.equal(lookup1.entry.dictionaries[0].dictionaryId, '1')

    // Dictionary 2 is outside group 10 -> resource blocked with 404
    const blockedDict2 = await handle.app.request('/api/dict/2/style.css', {
      headers: { cookie: cookiePair }
    })
    assert.equal(blockedDict2.status, 404)

    // 3. Live group update in main SQLite takes effect WITHOUT restarting worker
    db.prepare(
      `INSERT INTO dictionary_group_member (group_id, dictionary_id, sort_order) VALUES (10, 2, 1)`
    ).run()
    const lookup2 = await (
      await handle.app.request('/api/lookup?term=ephemeral', { headers: { cookie: cookiePair } })
    ).json()
    assert.equal(lookup2.entry.dictionaries.length, 2)
    assert.deepEqual(
      lookup2.entry.dictionaries.map((d) => d.dictionaryId),
      ['1', '2']
    )

    // 4. Newly imported dictionary after startup is NOT exposed until server restart
    db.prepare(
      `INSERT INTO dictionary (id, uuid, name, dict_path, enabled, custom_css, sort_order, status)
       VALUES (3, 'uuid-3', 'Collins', ?, 1, '', 2, 'ready')`
    ).run(dict3Dir)
    db.prepare(`INSERT INTO dictionary_index (dictionary_id, status) VALUES (3, 'ready')`).run()
    db.prepare(
      `INSERT INTO dictionary_file (dictionary_id, file_name, file_path, file_type)
       VALUES (3, 'dict3.mdx', ?, 'mdx')`
    ).run(mdx3)
    db.prepare(
      `INSERT INTO dictionary_group_member (group_id, dictionary_id, sort_order) VALUES (10, 3, 2)`
    ).run()
    const lookupAfterImport = await (
      await handle.app.request('/api/lookup?term=ephemeral', { headers: { cookie: cookiePair } })
    ).json()
    assert.deepEqual(
      lookupAfterImport.entry.dictionaries.map((d) => d.dictionaryId),
      ['1', '2']
    )

    // Post-startup dictionary resource is also blocked with 404
    const blockedDict3 = await handle.app.request('/api/dict/3/style.css', {
      headers: { cookie: cookiePair }
    })
    assert.equal(blockedDict3.status, 404)

    // Disabling a dictionary immediately blocks its resource route, re-enabling restores it
    db.prepare(`UPDATE dictionary SET enabled = 0 WHERE id = 1`).run()
    const disabledDict1 = await handle.app.request('/api/dict/1/override.txt', {
      headers: { cookie: cookiePair }
    })
    assert.equal(disabledDict1.status, 404)
    db.prepare(`UPDATE dictionary SET enabled = 1 WHERE id = 1`).run()
    const reenabledDict1 = await handle.app.request('/api/dict/1/override.txt', {
      headers: { cookie: cookiePair }
    })
    assert.equal(reenabledDict1.status, 200)

    // Missing configured group falls back to all ready dictionaries for resource requests
    db.prepare(
      `DELETE FROM dictionary_group_member WHERE group_id = 10 AND dictionary_id = 2`
    ).run()
    writeFileSync(path.join(dict2Dir, 'group-fallback.txt'), 'fallback-ok')
    const outsideGroupDict2 = await handle.app.request('/api/dict/2/group-fallback.txt', {
      headers: { cookie: cookiePair }
    })
    assert.equal(outsideGroupDict2.status, 404)
    handle.updateConfig({ dictionaryGroupId: 999, authEnabled: true, authToken: 'PASS-2026' })
    const fallbackDict2 = await handle.app.request('/api/dict/2/group-fallback.txt', {
      headers: { cookie: cookiePair }
    })
    assert.equal(fallbackDict2.status, 200)
    assert.equal(await fallbackDict2.text(), 'fallback-ok')
    handle.updateConfig({ dictionaryGroupId: 10, authEnabled: true, authToken: 'PASS-2026' })
    db.prepare(
      `INSERT INTO dictionary_group_member (group_id, dictionary_id, sort_order) VALUES (10, 2, 1)`
    ).run()

    // 5. Companion file overrides MDD, scoped CSS works, MDD audio supports Range 206 & 416
    const companionResp = await handle.app.request('/api/dict/1/override.txt', {
      headers: { cookie: cookiePair }
    })
    assert.equal(companionResp.status, 200)
    assert.equal(await companionResp.text(), 'companion-override')

    const localOnly = await handle.app.request('/api/dict/1/local.js', {
      headers: { cookie: cookiePair }
    })
    assert.equal(localOnly.status, 200)
    assert.equal(await localOnly.text(), 'window.loaded = true')

    const cssResp = await handle.app.request('/api/dict/1/style.css?dictol-aggregate=1', {
      headers: { cookie: cookiePair }
    })
    assert.equal(cssResp.status, 200)
    assert.match(await cssResp.text(), /\.dictol-dictionary-1 \.sense/)

    const specialAudio = await handle.app.request('/api/dict/1/sound/a%3Ab%3F%23100%25.mp3', {
      headers: { cookie: cookiePair }
    })
    assert.equal(specialAudio.status, 200)
    assert.deepEqual(Buffer.from(await specialAudio.arrayBuffer()), audioBytes)

    const rangeResp = await handle.app.request('/api/dict/1/uk/ephemeral.mp3', {
      headers: { cookie: cookiePair, range: 'bytes=0-3' }
    })
    assert.equal(rangeResp.status, 206)
    assert.equal(rangeResp.headers.get('content-range'), 'bytes 0-3/16')
    assert.equal(Buffer.from(await rangeResp.arrayBuffer()).toString('utf8'), '0123')

    const badRange = await handle.app.request('/api/dict/1/uk/ephemeral.mp3', {
      headers: { cookie: cookiePair, range: 'bytes=999-1000' }
    })
    assert.equal(badRange.status, 416)

    // Path traversal rejected
    const traversal = await handle.app.request('/api/dict/1/..%2Fdictol.db', {
      headers: { cookie: cookiePair }
    })
    assert.equal(traversal.status, 400)

    // Aggregate document renders both dictionaries & versioned web entry assets
    const aggResp = await handle.app.request('/api/aggregate?term=ephemeral', {
      headers: { cookie: cookiePair }
    })
    assert.equal(aggResp.status, 200)
    const aggHtml = await aggResp.text()
    assert.match(aggHtml, /dictol-dictionary-section-1/)
    assert.match(aggHtml, /dictol-dictionary-section-2/)
    assert.equal(aggHtml.match(/lasting a very short time/g)?.length, 2)
    assert.equal(aggHtml.match(/dictol-entry-separator/g)?.length, 1)
    assert.match(aggHtml, /\/api\/dict\/1\/uk\/ephemeral\.mp3/)
    const assetMatch = aggHtml.match(/\/api\/assets\/web-entry\.js\?v=[a-f0-9]+/)
    assert.ok(assetMatch, 'expected versioned web-entry.js asset URL')

    const assetResp = await handle.app.request(assetMatch[0], {
      headers: { cookie: cookiePair }
    })
    assert.equal(assetResp.status, 200)
    assert.match(assetResp.headers.get('cache-control') ?? '', /immutable/)

    // 5.5 suspendDictionary closes handles temporarily and resumeDictionary reloads without restart
    const openedIndexesBeforeSuspend = globalThis.__webServerNativeMock.openedIndexes.filter(
      (idx) => idx.mdxPath === mdx1
    ).length
    const openedMdxBeforeSuspend = globalThis.__webServerNativeMock.openedMdx.filter(
      (m) => m.filePath === mdx1
    ).length
    await handle.suspendDictionary(1)
    assert.ok(
      globalThis.__webServerNativeMock.openedIndexes.some(
        (idx) => idx.mdxPath === mdx1 && idx.closed
      )
    )
    assert.ok(
      globalThis.__webServerNativeMock.openedMdx.some((m) => m.filePath === mdx1 && m.closed)
    )
    const whileSuspended = await (
      await handle.app.request('/api/lookup?term=ephemeral', { headers: { cookie: cookiePair } })
    ).json()
    assert.deepEqual(
      whileSuspended.entry.dictionaries.map((d) => d.dictionaryId),
      ['2']
    )

    await handle.resumeDictionary(1)
    const afterResume = await (
      await handle.app.request('/api/lookup?term=ephemeral', { headers: { cookie: cookiePair } })
    ).json()
    assert.deepEqual(
      afterResume.entry.dictionaries.map((d) => d.dictionaryId),
      ['1', '2']
    )
    assert.ok(
      globalThis.__webServerNativeMock.openedIndexes.filter((idx) => idx.mdxPath === mdx1).length >
        openedIndexesBeforeSuspend
    )
    const aggAfterResume = await handle.app.request('/api/aggregate?term=ephemeral', {
      headers: { cookie: cookiePair }
    })
    assert.equal(aggAfterResume.status, 200)
    assert.ok(
      globalThis.__webServerNativeMock.openedMdx.filter((m) => m.filePath === mdx1).length >
        openedMdxBeforeSuspend
    )

    // 6. releaseDictionary closes handles and excludes dictionary from active scope
    await handle.releaseDictionary(1)
    assert.ok(
      globalThis.__webServerNativeMock.openedIndexes.some(
        (idx) => idx.mdxPath === mdx1 && idx.closed
      )
    )
    assert.ok(
      globalThis.__webServerNativeMock.openedMdx.some((m) => m.filePath === mdx1 && m.closed)
    )
    assert.ok(globalThis.__webServerNativeMock.openedMdd.some((m) => m.closed))

    const afterRelease = await (
      await handle.app.request('/api/lookup?term=ephemeral', { headers: { cookie: cookiePair } })
    ).json()
    assert.deepEqual(
      afterRelease.entry.dictionaries.map((d) => d.dictionaryId),
      ['2']
    )

    // Static web.html & public favicons served without auth
    const homeResp = await handle.app.request('/')
    assert.equal(homeResp.status, 200)
    assert.match(await homeResp.text(), /Dictol Web/)

    const faviconPngResp = await handle.app.request('/favicon.png')
    assert.equal(faviconPngResp.status, 200)
    assert.equal(faviconPngResp.headers.get('content-type'), 'image/png')

    const faviconIcoResp = await handle.app.request('/favicon.ico')
    assert.equal(faviconIcoResp.status, 200)
    assert.equal(faviconIcoResp.headers.get('content-type'), 'image/x-icon')
  } finally {
    await handle.dispose()
    db.close()
    delete globalThis.__webServerNativeMock
    rmSync(rootDir, { recursive: true, force: true })
  }
})

test('companion paths respect platform filenames and remain relative', async () => {
  const { isLocalCompanionPath: valid } = await loadModules()
  for (const platform of ['win32', 'darwin', 'linux']) {
    assert.ok(valid('UK/中文#100%@.mp3', platform))
    for (const key of ['', '/x', 'a/../x', './x', 'a\\x', 'a\0x', 'a/']) {
      assert.equal(valid(key, platform), false, key)
    }
  }
  for (const key of ['a:b.mp3', 'dir/a?.mp3', 'NUL.txt', 'com1/x', 'a.', 'x ']) {
    assert.equal(valid(key, 'win32'), false, key)
    assert.ok(valid(key, 'darwin'), key)
  }
})

test('web server integrates Hunspell base forms in search, lookup, and aggregate with live updates', async () => {
  const { createWebDictionaryApp } = await loadModules()
  const rootDir = mkdtempSync(path.join(tmpdir(), 'dictol-web-hunspell-'))
  const dbPath = path.join(rootDir, 'dictol.db')
  const dict1Dir = path.join(rootDir, 'dict1')
  const dict2Dir = path.join(rootDir, 'dict2')
  const indexRoot = path.join(rootDir, 'indexes')
  const cacheRoot = path.join(rootDir, 'cache')
  const rendererRoot = path.join(rootDir, 'renderer')
  const resourcesRoot = path.resolve(__dirname, '../../resources')

  mkdirSync(dict1Dir, { recursive: true })
  mkdirSync(dict2Dir, { recursive: true })
  mkdirSync(rendererRoot, { recursive: true })
  writeFileSync(path.join(rendererRoot, 'web.html'), '<!doctype html><title>Dictol Web</title>')

  const mdx1 = path.join(dict1Dir, 'dict1.mdx')
  const mdx2 = path.join(dict2Dir, 'dict2.mdx')

  globalThis.__webServerNativeMock = {
    openedIndexes: [],
    openedMdx: [],
    openedMdd: [],
    dictionariesByMdx: new Map([
      [
        mdx1,
        {
          entries: [
            { word: 'run', html: '<p>dict1-run-def</p>' },
            { word: 'go', html: '<p>dict1-go-def</p>' }
          ],
          fuzzyByQuery: new Map([
            ['went', ['want']],
            ['rnu', ['run']]
          ])
        }
      ],
      [
        mdx2,
        {
          entries: [
            { word: 'running', html: '<p>dict2-running-def</p>' },
            { word: 'run', html: '<p>dict2-run-def</p>' },
            { word: 'wend', html: '<p>dict2-wend-def</p>' }
          ]
        }
      ]
    ]),
    mddByPath: new Map()
  }

  const db = createTestDatabase(dbPath)
  db.prepare(
    `INSERT INTO dictionary (id, uuid, name, dict_path, enabled, custom_css, sort_order, status)
     VALUES (1, 'uuid-1', 'BaseOnlyDict', ?, 1, '', 0, 'ready'),
            (2, 'uuid-2', 'ExactAndBaseDict', ?, 1, '', 1, 'ready')`
  ).run(dict1Dir, dict2Dir)
  db.prepare(
    `INSERT INTO dictionary_index (dictionary_id, status) VALUES (1, 'ready'), (2, 'ready')`
  ).run()
  db.prepare(
    `INSERT INTO dictionary_file (dictionary_id, file_name, file_path, file_type)
     VALUES (1, 'dict1.mdx', ?, 'mdx'),
            (2, 'dict2.mdx', ?, 'mdx')`
  ).run(mdx1, mdx2)

  let rules = new Map([
    ['went', ['go', 'wend']],
    ['running', ['run']]
  ])
  const handle = createWebDictionaryApp({
    databasePath: dbPath,
    indexRoot,
    resourceCacheRoot: cacheRoot,
    resourcesRoot,
    rendererRoot,
    initialConfig: {
      dictionaryGroupId: undefined,
      authEnabled: false,
      authToken: ''
    },
    resolveBaseForms: async (word) => rules.get(word.toLowerCase()) ?? []
  })

  try {
    // 1. /api/search marks base-form candidates with isBaseForm: true
    const wentSearch = await (await handle.app.request('/api/search?q=went')).json()
    assert.deepEqual(wentSearch.items, [
      { word: 'go', normalizedWord: 'go', isBaseForm: true },
      { word: 'wend', normalizedWord: 'wend', isBaseForm: true }
    ])

    const runningSearch = await (await handle.app.request('/api/search?q=running')).json()
    assert.deepEqual(runningSearch.items, [
      { word: 'running', normalizedWord: 'running' },
      { word: 'run', normalizedWord: 'run', isBaseForm: true }
    ])

    // 2. /api/lookup sorts exact dictionary matches before base-form-only matches
    const runningLookup = await (await handle.app.request('/api/lookup?term=running')).json()
    assert.equal(runningLookup.entry.word, 'running')
    assert.deepEqual(
      runningLookup.entry.dictionaries.map((item) => item.dictionaryId),
      ['2', '1']
    )

    // 3. /api/aggregate preserves dictionary order and renders both headwords with separator
    const runningAggResp = await handle.app.request('/api/aggregate?term=running')
    assert.equal(runningAggResp.status, 200)
    const runningAggHtml = await runningAggResp.text()
    const dict2Pos = runningAggHtml.indexOf('dictol-dictionary-section-2')
    const dict1Pos = runningAggHtml.indexOf('dictol-dictionary-section-1')
    assert.ok(dict2Pos >= 0 && dict1Pos >= 0 && dict2Pos < dict1Pos)
    assert.match(runningAggHtml, /dict2-running-def/)
    assert.match(runningAggHtml, /dict2-run-def/)
    assert.match(runningAggHtml, /dict1-run-def/)
    assert.match(runningAggHtml, /data-headword-change/)

    // 4. Lookup & aggregate when only base forms match (no exact entry)
    const wentLookup = await (await handle.app.request('/api/lookup?term=went')).json()
    assert.equal(wentLookup.entry.word, 'went')
    assert.deepEqual(
      wentLookup.entry.dictionaries.map((item) => item.dictionaryId),
      ['1', '2']
    )

    const wentAggResp = await handle.app.request('/api/aggregate?term=went')
    assert.equal(wentAggResp.status, 200)
    const wentAggHtml = await wentAggResp.text()
    assert.match(wentAggHtml, /dict1-go-def/)
    assert.match(wentAggHtml, /dict2-wend-def/)

    // 5. Fuzzy fallback sets isFuzzy: true while base-form hits skip fuzzy fallback
    const fuzzySearch = await (await handle.app.request('/api/search?q=rnu')).json()
    assert.deepEqual(fuzzySearch.items, [{ word: 'run', normalizedWord: 'run', isFuzzy: true }])

    // 6. Updating resolveBaseForms dynamically takes effect without restarting
    rules = new Map()
    const wentSearchAfterDisable = await (await handle.app.request('/api/search?q=went')).json()
    assert.deepEqual(wentSearchAfterDisable.items, [
      { word: 'want', normalizedWord: 'want', isFuzzy: true }
    ])
    const wentLookupAfterDisable = await (await handle.app.request('/api/lookup?term=went')).json()
    assert.equal(wentLookupAfterDisable.entry, null)
    const wentAggAfterDisable = await handle.app.request('/api/aggregate?term=went')
    assert.equal(wentAggAfterDisable.status, 404)
  } finally {
    await handle.dispose()
    db.close()
    delete globalThis.__webServerNativeMock
    rmSync(rootDir, { recursive: true, force: true })
  }
})

test('WebServerManager relays hunspell-lookup messages and falls back to empty array on error', async () => {
  const { WebServerManager, DEFAULT_WEB_SERVER_CONFIG } = await loadModules()
  const rootDir = mkdtempSync(path.join(tmpdir(), 'dictol-web-relay-'))
  const workerFile = path.join(rootDir, 'mock-worker.cjs')
  const prevWorkerPath = process.env.DICTOL_WEB_SERVER_WORKER_PATH

  writeFileSync(
    workerFile,
    `
      const { parentPort } = require('node:worker_threads');
      const pending = new Map();
      let seq = 0;

      function lookup(word) {
        return new Promise((resolve) => {
          const requestId = 'req-' + (++seq);
          pending.set(requestId, resolve);
          parentPort.postMessage({ type: 'hunspell-lookup', requestId, word });
        });
      }

      parentPort.on('message', (message) => {
        if (message.type === 'hunspell-lookup-result') {
          const resolve = pending.get(message.requestId);
          if (resolve) {
            pending.delete(message.requestId);
            resolve(message.forms);
          }
          return;
        }
        if (message.type === 'stop') {
          parentPort.postMessage({ type: 'stopped', requestId: message.requestId });
          parentPort.close();
        }
      });

      (async () => {
        const first = await lookup('went');
        const second = await lookup('boom');
        const third = await lookup('went');
        const summary = JSON.stringify({ first, second, third });
        if (summary !== JSON.stringify({ first: ['go'], second: [], third: ['go', 'wend'] })) {
          parentPort.postMessage({ type: 'error', message: 'unexpected relay results: ' + summary });
          parentPort.close();
          return;
        }
        parentPort.postMessage({ type: 'started', host: '127.0.0.1', port: 18765 });
      })();
    `
  )

  const config = { ...DEFAULT_WEB_SERVER_CONFIG, port: 18765, allowLan: false, authEnabled: false }
  const appConfig = {
    load: () => ({ webServer: config }),
    save: () => {}
  }

  let calls = 0
  const manager = new WebServerManager(
    appConfig,
    () => rootDir,
    async (word) => {
      calls += 1
      if (word === 'boom') throw new Error('hunspell unavailable')
      return calls === 1 ? ['go'] : ['go', 'wend']
    }
  )

  try {
    process.env.DICTOL_WEB_SERVER_WORKER_PATH = workerFile
    const status = await manager.start()
    assert.equal(status.running, true)
    assert.equal(status.error, null)
    assert.equal(calls, 3)
  } finally {
    await manager.stop()
    if (prevWorkerPath === undefined) delete process.env.DICTOL_WEB_SERVER_WORKER_PATH
    else process.env.DICTOL_WEB_SERVER_WORKER_PATH = prevWorkerPath
    rmSync(rootDir, { recursive: true, force: true })
  }
})

test('WebDictionaryApp /api/online-dictionaries enforces auth, returns stored URLs unchanged, and reflects live SQLite edits', async () => {
  const { createWebDictionaryApp } = await loadModules()
  const rootDir = mkdtempSync(path.join(tmpdir(), 'dictol-web-online-'))
  const dbPath = path.join(rootDir, 'dictol.db')
  const indexRoot = path.join(rootDir, 'indexes')
  const resourceCacheRoot = path.join(rootDir, 'cache')
  const resourcesRoot = path.join(rootDir, 'resources')
  const rendererRoot = path.join(rootDir, 'renderer')
  mkdirSync(indexRoot, { recursive: true })
  mkdirSync(resourceCacheRoot, { recursive: true })
  mkdirSync(resourcesRoot, { recursive: true })
  mkdirSync(rendererRoot, { recursive: true })

  const db = createTestDatabase(dbPath)
  db.exec(`
    INSERT INTO online_dictionary (id, name, favicon_url, url_template, sort_order) VALUES
      (1, 'Collins', 'https://www.collinsdictionary.com/favicon.ico', 'https://www.collinsdictionary.com/dictionary/english/%s', 2),
      (2, 'Cambridge', 'https://dictionary.cambridge.org/favicon.ico', 'https://dictionary.cambridge.org/dictionary/english/{w}', 0),
      (3, 'BadScheme', 'https://example.com/favicon.ico', 'javascript:alert(%s)', 1),
      (4, 'BadFavicon', 'javascript:void(0)', 'https://www.etymonline.com/word/%s', 3);
  `)

  globalThis.__webServerNativeMock = {
    dictionariesByMdx: new Map(),
    openedIndexes: [],
    openedMdx: []
  }

  const handle = createWebDictionaryApp({
    databasePath: dbPath,
    indexRoot,
    resourceCacheRoot,
    resourcesRoot,
    rendererRoot,
    initialConfig: {
      dictionaryGroupId: undefined,
      authEnabled: true,
      authToken: 'ONLINE-2026'
    }
  })

  try {
    // 1. Unauthenticated request is rejected with 401
    const unauth = await handle.app.request('/api/online-dictionaries')
    assert.equal(unauth.status, 401)

    // 2. Authenticate and verify ordering and URL passthrough
    const login = await handle.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'ONLINE-2026' })
    })
    assert.equal(login.status, 200)
    const cookiePair = login.headers.get('set-cookie').split(';')[0]

    const initial = await (
      await handle.app.request('/api/online-dictionaries', { headers: { cookie: cookiePair } })
    ).json()
    assert.deepEqual(initial, {
      items: [
        {
          id: '2',
          name: 'Cambridge',
          faviconUrl: 'https://dictionary.cambridge.org/favicon.ico',
          urlTemplate: 'https://dictionary.cambridge.org/dictionary/english/{w}'
        },
        {
          id: '3',
          name: 'BadScheme',
          faviconUrl: 'https://example.com/favicon.ico',
          urlTemplate: 'javascript:alert(%s)'
        },
        {
          id: '1',
          name: 'Collins',
          faviconUrl: 'https://www.collinsdictionary.com/favicon.ico',
          urlTemplate: 'https://www.collinsdictionary.com/dictionary/english/%s'
        },
        {
          id: '4',
          name: 'BadFavicon',
          faviconUrl: 'javascript:void(0)',
          urlTemplate: 'https://www.etymonline.com/word/%s'
        }
      ]
    })

    // 3. Live SQLite add/reorder/delete takes effect without restart
    db.exec(`
      DELETE FROM online_dictionary WHERE id = 4;
      UPDATE online_dictionary SET sort_order = 0 WHERE id = 1;
      UPDATE online_dictionary SET sort_order = 1 WHERE id = 2;
      INSERT INTO online_dictionary (id, name, favicon_url, url_template, sort_order)
      VALUES (5, 'Merriam-Webster', 'https://www.merriam-webster.com/favicon.ico', 'https://www.merriam-webster.com/dictionary/%s', 2);
    `)

    const updated = await (
      await handle.app.request('/api/online-dictionaries', { headers: { cookie: cookiePair } })
    ).json()
    assert.deepEqual(
      updated.items.map((item) => item.id),
      ['1', '2', '3', '5']
    )
  } finally {
    await handle.dispose()
    db.close()
    delete globalThis.__webServerNativeMock
    rmSync(rootDir, { recursive: true, force: true })
  }
})
