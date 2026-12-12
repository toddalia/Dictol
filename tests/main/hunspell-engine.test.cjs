/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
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
