const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const { test } = require('node:test')
const BetterSqlite3 = require('better-sqlite3')
const esbuild = require('esbuild')

function computeMockHash(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex').slice(0, 32)
}

async function loadModules() {
  const root = path.resolve(__dirname, '../..')
  const result = await esbuild.build({
    stdin: {
      contents: [
        "export { validateMdictFile } from './src/main/mdict-file-validator'",
        "export { MdictResourceManager, MdictResourceError } from './src/main/mdict-resource-manager'",
        "export { DidxImportService } from './src/main/didx-import-service'",
        "export { DictionaryIndexManager, DictionaryIndexInitializationError } from './src/main/dictionary-index-manager'",
        "export { DBService } from './src/main/db-service'",
        "export { openDrizzleDB } from './src/main/db/drizzle'",
        "export * as schema from './src/main/db/schema'"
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
                contents: 'export const app = { getPath: () => "" }',
                loader: 'js'
              }
            }
            return {
              contents: `
                const fs = require('node:fs');
                const crypto = require('node:crypto');
                const getState = () => globalThis.__indexRebuildNativeMock;
                const hashContent = (filePath) =>
                  crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').slice(0, 32);

                export async function hashFile(filePath) {
                  return hashContent(filePath);
                }

                export class DidxIndex {
                  constructor(indexPath, mdxPath) {
                    this.indexPath = indexPath;
                    this.mdxPath = mdxPath;
                    this.closed = false;
                  }
                  static async openForMdx(indexPath, mdxPath) {
                    const expected = fs.readFileSync(indexPath, 'utf8');
                    const actual = hashContent(mdxPath);
                    if (expected !== actual) {
                      throw new Error('DIDX source changed; rebuild index');
                    }
                    return new DidxIndex(indexPath, mdxPath);
                  }
                  async exactBatch(queries) {
                    return Promise.all(queries.map(query => this.exact(query)));
                  }
                  async exact(query) {
                    const words = getState().wordsByMdx.get(this.mdxPath) ?? [];
                    const lower = query.trim().toLowerCase();
                    return words
                      .filter((w) => w.toLowerCase() === lower)
                      .map((w, idx) => ({
                        keyText: w,
                        normalizedKey: w.toLowerCase(),
                        locator: Buffer.from(w, 'utf8'),
                        keyOrdinal: BigInt(idx),
                        matchKind: 'exact'
                      }));
                  }
                  async loose() { return []; }
                  async prefix(query) {
                    const words = getState().wordsByMdx.get(this.mdxPath) ?? [];
                    const lower = query.trim().toLowerCase();
                    return words
                      .filter((w) => w.toLowerCase().startsWith(lower))
                      .map((w, idx) => ({
                        keyText: w,
                        normalizedKey: w.toLowerCase(),
                        locator: Buffer.from(w, 'utf8'),
                        keyOrdinal: BigInt(idx),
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
                  async fuzzy() { return []; }
                  async wildcard() { return []; }
                  async candidates(query) { return this.prefix(query); }
                  async validate() {}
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
                    if (!fs.existsSync(filePath)) throw new Error('ENOENT: ' + filePath);
                    this.filePath = filePath;
                    this.closed = false;
                    const words = getState().wordsByMdx.get(filePath) ?? ['apple'];
                    this.metadata = {
                      title: 'Mock Dict',
                      description: 'desc',
                      entryCount: BigInt(words.length),
                      version: '2.0',
                      engineVersion: 2.0,
                      format: 'Html',
                      encoding: 'UTF-8',
                      encrypted: 0,
                      keyCaseSensitive: false,
                      stripKey: true
                    };
                  }
                  static open(filePath) {
                    return new Mdx(filePath);
                  }
                  async buildIndex(indexPath) {
                    const dir = require('node:path').dirname(indexPath);
                    fs.mkdirSync(dir, { recursive: true });
                    const hash = hashContent(this.filePath);
                    fs.writeFileSync(indexPath, hash, 'utf8');
                    const words = getState().wordsByMdx.get(this.filePath) ?? ['apple'];
                    return {
                      entryCount: BigInt(words.length),
                      termCount: BigInt(words.length),
                      fileSize: BigInt(Buffer.byteLength(hash, 'utf8')),
                      formatVersion: 3,
                      normalizationVersion: 2
                    };
                  }
                  async readRecords(requests) {
                    const content = fs.readFileSync(this.filePath, 'utf8');
                    return requests.map(({ headword, locator }) => ({
                      headword, html: '<p>' + locator.toString('utf8') + ':' + content + '</p>'
                    }));
                  }
                  close() {
                    this.closed = true;
                    return true;
                  }
                }

                export class MddList {
                  constructor(paths) {
                    for (const p of paths) {
                      if (!fs.existsSync(p) || getState().corruptMddPaths.has(p)) {
                        throw new Error('corrupt mdd: ' + p);
                      }
                    }
                    this.paths = paths;
                    this.closed = false;
                  }
                  static open(paths) {
                    return new MddList(paths);
                  }
                  async findKey(key) {
                    const map = getState().mddResourcesByPath;
                    for (let i = 0; i < this.paths.length; i++) {
                      const bucket = map.get(this.paths[i]);
                      if (bucket && bucket.has(key)) {
                        const data = bucket.get(key);
                        return { keyText: key, volume: i, recordStart: 0n, recordEnd: BigInt(data.length) };
                      }
                    }
                    return null;
                  }
                  async readRecord(volume) {
                    const bucket = getState().mddResourcesByPath.get(this.paths[volume]);
                    return [...bucket.values()][0];
                  }
                  close() {
                    this.closed = true;
                    return true;
                  }
                }
              `,
              loader: 'js'
            }
          })
        }
      }
    ]
  })

  const mod = new Module('index-mismatch-and-rebuild-test')
  mod.filename = path.join(root, 'index-mismatch-and-rebuild-test.cjs')
  mod.paths = Module._nodeModulePaths(root)
  mod._compile(result.outputFiles[0].text, mod.filename)
  return mod.exports
}

function createTestDatabase(dbPath) {
  const db = new BetterSqlite3(dbPath)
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
      created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z',
      updated_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z'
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
      created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z',
      updated_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z'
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
      created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z',
      updated_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z'
    );
    CREATE TABLE dictionary_group (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z',
      updated_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z'
    );
    CREATE TABLE dictionary_group_member (
      group_id INTEGER NOT NULL REFERENCES dictionary_group(id) ON DELETE CASCADE,
      dictionary_id INTEGER NOT NULL REFERENCES dictionary(id) ON DELETE CASCADE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z',
      updated_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z',
      PRIMARY KEY (group_id, dictionary_id)
    );
  `)
  return db
}

test('validateMdictFile validates both internal (external=false) and external files', async () => {
  const { validateMdictFile } = await loadModules()
  const rootDir = mkdtempSync(path.join(tmpdir(), 'dictol-validator-'))
  try {
    const filePath = path.join(rootDir, 'dict.mdx')
    writeFileSync(filePath, 'mdx-v1', 'utf8')
    const st = statSync(filePath, { bigint: true })
    const checksum = computeMockHash(filePath)

    const internalOk = await validateMdictFile({
      id: 1,
      filePath,
      external: false,
      fileSize: Number(st.size),
      lastModified: Number(st.mtimeMs),
      checksum
    })
    assert.deepEqual(internalOk, { valid: true, lastModifiedToPersist: null })

    // Touch mtime without modifying content -> valid and persists latest mtime
    const nextDate = new Date(Date.now() + 5000)
    utimesSync(filePath, nextDate, nextDate)
    const touched = await validateMdictFile({
      id: 1,
      filePath,
      external: false,
      fileSize: Number(st.size),
      lastModified: Number(st.mtimeMs),
      checksum
    })
    assert.equal(touched.valid, true)
    assert.notEqual(touched.lastModifiedToPersist, null)

    // Modify content -> rejected even when external=false
    writeFileSync(filePath, 'mdx-v2-changed', 'utf8')
    const changed = await validateMdictFile({
      id: 1,
      filePath,
      external: false,
      fileSize: Number(st.size),
      lastModified: Number(st.mtimeMs),
      checksum
    })
    assert.deepEqual(changed, { valid: false, reason: 'changed' })

    // Delete file -> missing
    rmSync(filePath)
    const missing = await validateMdictFile({
      id: 1,
      filePath,
      external: false,
      fileSize: Number(st.size),
      lastModified: Number(st.mtimeMs),
      checksum
    })
    assert.deepEqual(missing, { valid: false, reason: 'missing' })
  } finally {
    rmSync(rootDir, { recursive: true, force: true })
  }
})

test('MdictResourceManager degrades non-fatal MDD failures while still rejecting changed MDX', async () => {
  const { MdictResourceManager, MdictResourceError } = await loadModules()
  const rootDir = mkdtempSync(path.join(tmpdir(), 'dictol-resource-'))
  globalThis.__indexRebuildNativeMock = {
    wordsByMdx: new Map(),
    corruptMddPaths: new Set(),
    mddResourcesByPath: new Map()
  }

  try {
    const mdxPath = path.join(rootDir, 'dict.mdx')
    const goodMddPath = path.join(rootDir, 'dict.mdd')
    const badMddPath = path.join(rootDir, 'dict.1.mdd')
    writeFileSync(mdxPath, 'mdx-v1', 'utf8')
    writeFileSync(goodMddPath, 'mdd-good', 'utf8')
    writeFileSync(badMddPath, 'mdd-bad-v1', 'utf8')

    const mdxStat = statSync(mdxPath)
    const goodStat = statSync(goodMddPath)
    const badStat = statSync(badMddPath)
    const mdxHash = computeMockHash(mdxPath)
    const goodHash = computeMockHash(goodMddPath)
    const badHash = computeMockHash(badMddPath)

    globalThis.__indexRebuildNativeMock.wordsByMdx.set(mdxPath, ['hello'])
    globalThis.__indexRebuildNativeMock.mddResourcesByPath.set(
      goodMddPath,
      new Map([['\\style.css', Buffer.from('body{}')]])
    )

    // Modify second MDD so it fails checksum validation
    writeFileSync(badMddPath, 'mdd-bad-v2-modified', 'utf8')

    const records = [
      {
        id: 1,
        fileName: 'dict.mdx',
        filePath: mdxPath,
        fileType: 'mdx',
        dictPath: rootDir,
        external: true,
        fileSize: mdxStat.size,
        lastModified: mdxStat.mtimeMs,
        checksum: mdxHash
      },
      {
        id: 2,
        fileName: 'dict.mdd',
        filePath: goodMddPath,
        fileType: 'mdd',
        dictPath: rootDir,
        external: true,
        fileSize: goodStat.size,
        lastModified: goodStat.mtimeMs,
        checksum: goodHash
      },
      {
        id: 3,
        fileName: 'dict.1.mdd',
        filePath: badMddPath,
        fileType: 'mdd',
        dictPath: rootDir,
        external: true,
        fileSize: badStat.size,
        lastModified: badStat.mtimeMs,
        checksum: badHash
      }
    ]

    const manager = new MdictResourceManager({
      async listDictionaryResourceFiles() {
        return records
      },
      async updateDictionaryFileLastModified() {
        return undefined
      }
    })

    // MDX entry still renders and good MDD volume still serves resources
    const requests = [{ headword: 'hello', locator: Buffer.from('hello') }]
    const [entry] = await manager.readRecords(1, requests)
    assert.match(entry.html, /hello:mdx-v1/)
    const cssLoc = await manager.findResource(1, 'style.css')
    assert.ok(cssLoc)

    await manager.close(1)

    // Corrupt remaining good MDD -> still degrades without breaking MDX entry
    globalThis.__indexRebuildNativeMock.corruptMddPaths.add(goodMddPath)
    const [degradedEntry] = await manager.readRecords(1, requests)
    assert.match(degradedEntry.html, /hello:mdx-v1/)
    assert.equal(await manager.findResource(1, 'style.css'), null)

    await manager.close(1)

    // Modify MDX itself -> must reject with file-changed
    writeFileSync(mdxPath, 'mdx-v2-modified', 'utf8')
    await assert.rejects(
      () => manager.readRecords(1, requests),
      (error) => error instanceof MdictResourceError && error.code === 'file-changed'
    )
    manager.dispose()
  } finally {
    delete globalThis.__indexRebuildNativeMock
    rmSync(rootDir, { recursive: true, force: true })
  }
})

test('DidxImportService.rebuild validates MDX upfront, refreshes dictionary_file/dictionary, and tolerates missing MDD', async () => {
  const { DidxImportService, openDrizzleDB } = await loadModules()
  const rootDir = mkdtempSync(path.join(tmpdir(), 'dictol-rebuild-'))
  const dbPath = path.join(rootDir, 'dictol.db')
  const indexRoot = path.join(rootDir, 'indexes')
  const rawDb = createTestDatabase(dbPath)
  const { db: conn, orm } = openDrizzleDB(dbPath)

  globalThis.__indexRebuildNativeMock = {
    wordsByMdx: new Map(),
    corruptMddPaths: new Set(),
    mddResourcesByPath: new Map()
  }

  try {
    const mdxPath = path.join(rootDir, 'oxford.mdx')
    const presentMddPath = path.join(rootDir, 'oxford.mdd')
    const missingMddPath = path.join(rootDir, 'oxford.1.mdd')
    writeFileSync(mdxPath, 'oxford-v1', 'utf8')
    writeFileSync(presentMddPath, 'mdd-v1', 'utf8')

    const uuid = '11111111-1111-4111-8111-111111111111'
    rawDb
      .prepare(
        `INSERT INTO dictionary (id, uuid, name, dict_path, external, enabled, status, record_count)
         VALUES (1, ?, 'My Custom Name', ?, 1, 1, 'error', 1)`
      )
      .run(uuid, rootDir)
    rawDb
      .prepare(
        `INSERT INTO dictionary_index (dictionary_id, status, entry_count, source_fingerprint)
         VALUES (1, 'ready', 1, 'old-fp')`
      )
      .run()
    rawDb
      .prepare(
        `INSERT INTO dictionary_file (id, dictionary_id, file_name, file_path, file_type, file_size, last_modified, checksum)
         VALUES (10, 1, 'oxford.mdx', ?, 'mdx', 1, 1, 'old-mdx-checksum'),
                (11, 1, 'oxford.mdd', ?, 'mdd', 1, 1, 'old-mdd-checksum'),
                (12, 1, 'oxford.1.mdd', ?, 'mdd', 1, 1, 'old-missing-mdd-checksum')`
      )
      .run(mdxPath, presentMddPath, missingMddPath)

    // Update MDX and present MDD on disk; leave oxford.1.mdd missing
    writeFileSync(mdxPath, 'oxford-v2-updated', 'utf8')
    writeFileSync(presentMddPath, 'mdd-v2-updated', 'utf8')
    globalThis.__indexRebuildNativeMock.wordsByMdx.set(mdxPath, ['alpha', 'beta', 'gamma'])

    const service = new DidxImportService(orm, indexRoot, 1)
    await service.rebuild(1)

    const expectedMdxHash = computeMockHash(mdxPath)
    const expectedMddHash = computeMockHash(presentMddPath)

    const dictRow = rawDb
      .prepare(`SELECT name, status, record_count FROM dictionary WHERE id = 1`)
      .get()
    assert.equal(dictRow.name, 'My Custom Name')
    assert.equal(dictRow.status, 'ready')
    assert.equal(dictRow.record_count, 3)

    const idxRow = rawDb
      .prepare(
        `SELECT status, entry_count, source_fingerprint FROM dictionary_index WHERE dictionary_id = 1`
      )
      .get()
    assert.equal(idxRow.status, 'ready')
    assert.equal(idxRow.entry_count, 3)
    assert.equal(idxRow.source_fingerprint, expectedMdxHash)

    const mdxFileRow = rawDb
      .prepare(`SELECT file_size, checksum, format_version FROM dictionary_file WHERE id = 10`)
      .get()
    assert.equal(mdxFileRow.file_size, statSync(mdxPath).size)
    assert.equal(mdxFileRow.checksum, expectedMdxHash)
    assert.equal(mdxFileRow.format_version, '2')

    const presentMddRow = rawDb
      .prepare(`SELECT file_size, checksum FROM dictionary_file WHERE id = 11`)
      .get()
    assert.equal(presentMddRow.file_size, statSync(presentMddPath).size)
    assert.equal(presentMddRow.checksum, expectedMddHash)

    // Missing MDD row kept untouched (Scheme A)
    const missingMddRow = rawDb.prepare(`SELECT checksum FROM dictionary_file WHERE id = 12`).get()
    assert.equal(missingMddRow.checksum, 'old-missing-mdd-checksum')

    // If MDX is missing before rebuild, reject upfront without corrupting dictionary_index.status
    rmSync(mdxPath)
    await assert.rejects(() => service.rebuild(1), /词典 MDX 文件不存在/)
    const idxAfterMissingMdx = rawDb
      .prepare(`SELECT status FROM dictionary_index WHERE dictionary_id = 1`)
      .get()
    assert.equal(idxAfterMissingMdx.status, 'ready')
  } finally {
    conn.close()
    rawDb.close()
    delete globalThis.__indexRebuildNativeMock
    rmSync(rootDir, { recursive: true, force: true })
  }
})

test('DBService isolates broken dictionary indexes during search/lookup and reports unavailable dictionaries', async () => {
  const {
    DBService,
    DictionaryIndexManager,
    DictionaryIndexInitializationError,
    DidxImportService,
    openDrizzleDB
  } = await loadModules()
  const rootDir = mkdtempSync(path.join(tmpdir(), 'dictol-isolation-'))
  const dbPath = path.join(rootDir, 'dictol.db')
  const indexRoot = path.join(rootDir, 'indexes')
  const rawDb = createTestDatabase(dbPath)
  const { db: conn, orm } = openDrizzleDB(dbPath)

  globalThis.__indexRebuildNativeMock = {
    wordsByMdx: new Map(),
    corruptMddPaths: new Set(),
    mddResourcesByPath: new Map()
  }

  try {
    const mdx1 = path.join(rootDir, 'good.mdx')
    const mdx2 = path.join(rootDir, 'broken.mdx')
    writeFileSync(mdx1, 'good-v1', 'utf8')
    writeFileSync(mdx2, 'broken-v1', 'utf8')
    globalThis.__indexRebuildNativeMock.wordsByMdx.set(mdx1, ['apple', 'apricot'])
    globalThis.__indexRebuildNativeMock.wordsByMdx.set(mdx2, ['apple', 'banana'])

    const uuid1 = '22222222-2222-4222-8222-222222222222'
    const uuid2 = '33333333-3333-4333-8333-333333333333'
    rawDb
      .prepare(
        `INSERT INTO dictionary (id, uuid, name, dict_path, enabled, sort_order, status)
         VALUES (1, ?, 'Good Dict', ?, 1, 0, 'ready'),
                (2, ?, 'Broken Dict', ?, 1, 1, 'ready')`
      )
      .run(uuid1, rootDir, uuid2, rootDir)
    rawDb
      .prepare(
        `INSERT INTO dictionary_file (dictionary_id, file_name, file_path, file_type)
         VALUES (1, 'good.mdx', ?, 'mdx'),
                (2, 'broken.mdx', ?, 'mdx')`
      )
      .run(mdx1, mdx2)

    const importer = new DidxImportService(orm, indexRoot, 1)
    await importer.rebuild(1)
    await importer.rebuild(2)

    // Mutate broken.mdx on disk so its DIDX fingerprint mismatches
    writeFileSync(mdx2, 'broken-v2-changed', 'utf8')

    const indexManager = new DictionaryIndexManager(orm, indexRoot)
    await indexManager.initialize()
    const dbService = new DBService(orm, undefined, indexManager)

    const reportedOnSearch = []
    const candidates = await dbService.searchDictionaryEntries('ap', 10, undefined, (items) => {
      reportedOnSearch.push(...items)
    })
    assert.deepEqual(candidates, [
      { word: 'apple', normalizedWord: 'apple' },
      { word: 'apricot', normalizedWord: 'apricot' }
    ])
    assert.deepEqual(reportedOnSearch, [{ dictionaryId: 2, dictionaryName: 'Broken Dict' }])

    const reportedOnLookup = []
    const group = await dbService.lookupDictionaryEntryGroup('apple', undefined, (items) => {
      reportedOnLookup.push(...items)
    })
    assert.ok(group)
    assert.ok(!('groups' in group.dictionaries[0]))
    const aggregate = await dbService.lookupDictionaryMatches('apple')
    const [{ dictionary, match }] = aggregate.dictionaries
    assert.equal(dictionary.id, 1)
    assert.equal(match.groups[0][0].keyText, 'apple')
    assert.ok(Buffer.isBuffer(match.groups[0][0].locator))
    assert.deepEqual(
      group.dictionaries.map((d) => d.dictionaryId),
      ['1']
    )
    assert.deepEqual(reportedOnLookup, [{ dictionaryId: 2, dictionaryName: 'Broken Dict' }])

    // If ALL dictionaries in scope fail, throw DictionaryIndexInitializationError
    rawDb
      .prepare(`INSERT INTO dictionary_group (id, name, sort_order) VALUES (9, 'OnlyBroken', 0)`)
      .run()
    rawDb
      .prepare(
        `INSERT INTO dictionary_group_member (group_id, dictionary_id, sort_order) VALUES (9, 2, 0)`
      )
      .run()
    await assert.rejects(
      () => dbService.lookupDictionaryEntryGroup('apple', 9),
      (error) => error instanceof DictionaryIndexInitializationError
    )

    indexManager.dispose()
  } finally {
    conn.close()
    rawDb.close()
    delete globalThis.__indexRebuildNativeMock
    rmSync(rootDir, { recursive: true, force: true })
  }
})
