const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const esbuild = require('esbuild')

function loadEngine() {
  const result = esbuild.buildSync({
    entryPoints: [path.resolve(__dirname, '../../src/main/hunspell-engine.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    write: false
  })
  const compiled = { exports: {} }
  new Function('module', 'exports', 'require', result.outputFiles[0].text)(
    compiled,
    compiled.exports,
    require
  )
  return compiled.exports
}

function fixture(t) {
  const directory = mkdtempSync(path.join(tmpdir(), 'dictol-hunspell-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const sha256 = (contents) => createHash('sha256').update(contents).digest('hex')
  function add(name, aff, dic) {
    writeFileSync(path.join(directory, `${name}.aff`), aff)
    writeFileSync(path.join(directory, `${name}.dic`), dic)
    return {
      name,
      aff: `${name}.aff`,
      dic: `${name}.dic`,
      aff_sha256: sha256(aff),
      dic_sha256: sha256(dic)
    }
  }
  return { directory, add }
}

test('opens a matching aff/dic pair with real Hunspell and preserves explicit stems', async (t) => {
  const { directory, add } = fixture(t)
  add('plain', 'SET UTF-8\nSFX S Y 1\nSFX S 0 s .\n', '2\nwalk/S\nwent\tst:go\n')
  const { readHunspellSource, HunspellLexicon } = loadEngine()
  const source = await readHunspellSource(path.join(directory, 'plain.aff'))
  const engine = new HunspellLexicon(source)
  assert.deepEqual(engine.getBaseForms('walks'), ['walk'])
  assert.deepEqual(engine.getBaseForms('went'), ['go'])
  assert.deepEqual(engine.getBaseForms('xyzzy'), [])
})

test('recovers all homonym stems and ranks dictionary mappings before suffix guesses', async (t) => {
  const { directory, add } = fixture(t)
  const members = [
    add('regular', 'SET UTF-8\nSFX S Y 1\nSFX S 0 s .\n', '2\nleave/S\nwent\n'),
    add(
      'other',
      'SET UTF-8\n',
      '7\nwent\nwent st:go\nleaves st:leaf\nsaw\nsaw st:see\nsaw\tpo:v st:sawing gd:direct\nsawing st:other\n'
    )
  ]
  const file = path.join(directory, 'english.bundle.json')
  writeFileSync(
    file,
    JSON.stringify({ format: 'goldendict-morphology-bundle', version: 1, members })
  )
  const { readHunspellSource, HunspellLexicon } = loadEngine()
  const engine = new HunspellLexicon(await readHunspellSource(file))
  for (const word of ['went', 'Went', 'WENT']) assert.deepEqual(engine.getBaseForms(word), ['go'])
  assert.deepEqual(engine.getBaseForms('leaves'), ['leaf', 'leave'])
  assert.deepEqual(engine.getBaseForms('saw'), ['see', 'sawing'])
})

test('an explicit lemma stops further suffix stripping even when another rule matches it', async (t) => {
  const { directory, add } = fixture(t)
  add('forms', 'SET UTF-8\nSFX S Y 1\nSFX S 0 ive .\n', '3\ng/S\ngiven st:give\ngive\n')
  const { readHunspellSource, HunspellLexicon } = loadEngine()
  const engine = new HunspellLexicon(await readHunspellSource(path.join(directory, 'forms.aff')))
  assert.deepEqual(engine.getBaseForms('give'), ['g'])
  assert.deepEqual(engine.getBaseForms('given'), ['give'])
})

test('distinguishes dictionary annotations from multi-word stems, including inflected input', async (t) => {
  const { directory, add } = fixture(t)
  add(
    'gloss',
    'SET UTF-8\nSFX S Y 1\nSFX S 0 s .\n',
    '3\nabbreviatory\tAdjective\nterm/S\tNoun\nfrites/S st:pomme frite\n'
  )
  const { readHunspellSource, HunspellLexicon } = loadEngine()
  const engine = new HunspellLexicon(await readHunspellSource(path.join(directory, 'gloss.aff')))
  assert.deepEqual(engine.getBaseForms('abbreviatory'), [])
  assert.deepEqual(engine.getBaseForms('terms'), ['term'])
  assert.deepEqual(engine.getBaseForms('frites'), ['pomme frite'])
})

test('keeps multi-word stems without following a truncated direct mapping', async (t) => {
  const { directory, add } = fixture(t)
  add(
    'phrases',
    'SET UTF-8\n',
    '3\npommefritten\tst:pomme frite\nchildren\tst:young people gd:direct\nyoung\tst:younger gd:direct\n'
  )
  const { readHunspellSource, HunspellLexicon } = loadEngine()
  const engine = new HunspellLexicon(await readHunspellSource(path.join(directory, 'phrases.aff')))
  assert.deepEqual(engine.getBaseForms('pommefritten'), ['pomme frite'])
  assert.deepEqual(engine.getBaseForms('children'), ['young people'])
})

test('rejects empty affixes and dictionaries with only a count', async (t) => {
  const { directory, add } = fixture(t)
  const { readHunspellSource } = loadEngine()
  add('empty', '', '1\nwalk\n')
  add('partial', 'SET UTF-8\n', '2\n')
  add('long', '# license\n'.repeat(600) + 'SET UTF-8\n', '1\nword\n')
  await readHunspellSource(path.join(directory, 'long.aff'))
  await assert.rejects(readHunspellSource(path.join(directory, 'empty.aff')), /缺少规则指令/)
  await assert.rejects(readHunspellSource(path.join(directory, 'partial.aff')), /缺少词条/)
})

test('rule status, retries and enabled paths follow changes without loading config on each lookup', async (t) => {
  const { directory, add } = fixture(t)
  const root = path.resolve(__dirname, '../..')
  const compiled = esbuild.buildSync({
    entryPoints: [path.join(root, 'src/main/hunspell-service.ts')],
    platform: 'node',
    bundle: true,
    write: false
  })
  const serviceModule = { exports: {} }
  new Function('module', 'exports', 'require', compiled.outputFiles[0].text)(
    serviceModule,
    serviceModule.exports,
    require
  )
  const workerPath = path.join(directory, 'worker.cjs')
  esbuild.buildSync({
    entryPoints: [path.join(root, 'src/main/hunspell-worker.ts')],
    platform: 'node',
    bundle: true,
    packages: 'external',
    outfile: workerPath,
    banner: { js: `require = require('node:module').createRequire(${JSON.stringify(__filename)})` }
  })
  let loads = 0
  let config = { hunspell: [] }
  const service = new serviceModule.exports.HunspellService(
    {
      load() {
        loads++
        return config
      },
      save(next) {
        config = next
      }
    },
    workerPath
  )
  t.after(() => service.dispose())
  const writeRules = () => add('plain', 'SET UTF-8\n', '2\nwent\tst:go\non\n')
  writeRules()
  const source = await service.add(path.join(directory, 'plain.aff'))
  assert.deepEqual(await service.getBaseForms('went'), ['go'])
  assert.deepEqual(await service.getBaseForms('went on'), ['go on'])
  const loadsAfterFirst = loads
  assert.deepEqual(await service.getBaseForms('went'), ['go'])
  assert.equal(loads, loadsAfterFirst)
  rmSync(path.join(directory, 'plain.dic'))
  assert.match((await service.list())[0].loadError, /\.dic/)
  assert.deepEqual(await service.getBaseForms('went'), [])
  await service.setEnabled(source.path, false)
  assert.deepEqual(await service.list(), [{ ...source, enabled: false }])
  writeRules()
  await service.setEnabled(source.path, true)
  assert.deepEqual(await service.list(), [source])
  assert.deepEqual(await service.getBaseForms('went'), ['go'])
  await service.setEnabled(source.path, false)
  assert.deepEqual(await service.getBaseForms('went'), [])
  service.remove(source.path)
  assert.deepEqual(await service.list(), [])
})

test('resolves a Russian bundle without chaining direct mappings or removing letter marks', async (t) => {
  const { directory, add } = fixture(t)
  const members = [
    add('base', 'SET UTF-8\n', '2\nжечь\tst:разжечь\nлёд\n'),
    add('supplement', 'SET UTF-8\n', '2\nжгла\tst:жечь gd:direct\nжечь\tst:сжечь\n')
  ]
  const bundle = path.join(directory, 'sample.bundle.json')
  const manifest = { format: 'goldendict-morphology-bundle', version: 1, language: 'ru', members }
  writeFileSync(bundle, JSON.stringify(manifest))
  const { readHunspellSource, HunspellLexicon } = loadEngine()
  const engine = new HunspellLexicon(await readHunspellSource(bundle))
  assert.deepEqual(engine.getBaseForms('жгла́'), ['жгла', 'жечь'])
  assert.deepEqual(engine.getBaseForms('лё́д'), ['лёд'])
  assert.deepEqual(engine.getBaseForms('та́\ufffcкже'), [])

  members[0].aff_sha256 = '0'.repeat(64)
  writeFileSync(bundle, JSON.stringify(manifest))
  await assert.rejects(readHunspellSource(bundle), /校验/)
})

test('combines CJK character mappings for words without whole-word entries', async (t) => {
  const { directory, add } = fixture(t)
  add(
    'zh',
    'SET UTF-8\nLANG zh\nFLAG long\n',
    [
      '9',
      '闲 st:閒',
      '閒 st:闲',
      '适 st:適',
      '电 st:電',
      '脑 st:腦',
      '发/Xx st:發',
      '发/Xx st:髮',
      '复/Xx st:復',
      '复/Xx st:複'
    ].join('\n') + '\n'
  )
  const { readHunspellSource, HunspellLexicon } = loadEngine()
  const engine = new HunspellLexicon(await readHunspellSource(path.join(directory, 'zh.aff')))
  assert.deepEqual(engine.getBaseForms('闲适'), ['閒適', '閒适', '闲適'])
  assert.deepEqual(engine.getBaseForms('电脑'), ['電腦', '电腦', '電脑'])
  assert.deepEqual(engine.getBaseForms('发'), ['發', '髮'])
  assert.ok(engine.getBaseForms('复').includes('復'))
  assert.ok(engine.getBaseForms('复').includes('複'))
})

test('word-level CJK mappings stay ahead of character combinations', async (t) => {
  const { directory, add } = fixture(t)
  add('zh', 'SET UTF-8\nLANG zh\nFLAG long\n', '3\n复制 st:復制\n复/Xx st:複\n制 st:製\n')
  const { readHunspellSource, HunspellLexicon } = loadEngine()
  const engine = new HunspellLexicon(await readHunspellSource(path.join(directory, 'zh.aff')))
  const forms = engine.getBaseForms('复制')
  assert.equal(forms[0], '復制')
  assert.ok(forms.includes('複製'))
  assert.ok(forms.includes('复製'))
})

test('prefers full CJK variants and keeps more than sixteen combinations (发达国家)', async (t) => {
  const { directory, add } = fixture(t)
  add(
    'zh',
    'SET UTF-8\nLANG zh\nFLAG long\n',
    '5\n发/Xx st:發\n发/Xx st:髮\n达 st:達\n国 st:國\n家 st:傢\n'
  )
  const { readHunspellSource, HunspellLexicon } = loadEngine()
  const engine = new HunspellLexicon(await readHunspellSource(path.join(directory, 'zh.aff')))
  const forms = engine.getBaseForms('发达国家')
  assert.equal(forms.length, 23)
  assert.equal(forms.indexOf('發達國家'), 5)
})

test('reduces inflected phrases token by token, like a phrasal verb', async (t) => {
  const { directory, add } = fixture(t)
  add('english', 'SET UTF-8\n', '3\nwent\tst:go\ngo\non\n')
  const { readHunspellSource, HunspellLexicon } = loadEngine()
  const engine = new HunspellLexicon(await readHunspellSource(path.join(directory, 'english.aff')))
  assert.deepEqual(engine.getBaseForms('went on'), ['go on'])
  assert.deepEqual(engine.getBaseForms('Went on'), ['go on'])
  assert.deepEqual(engine.getBaseForms('walk on'), [])
  assert.deepEqual(engine.getBaseForms('went on!'), [])
  assert.deepEqual(engine.getBaseForms('went on and on and on and on'), [])
})

test('combines stems from several tokens of a phrase', async (t) => {
  const { directory, add } = fixture(t)
  add('english', 'SET UTF-8\n', '4\nwent\tst:go\nsaw\tst:see\non\nfoo\n')
  const { readHunspellSource, HunspellLexicon } = loadEngine()
  const engine = new HunspellLexicon(await readHunspellSource(path.join(directory, 'english.aff')))
  assert.deepEqual(engine.getBaseForms('went saw on'), ['went see on', 'go saw on', 'go see on'])
})
