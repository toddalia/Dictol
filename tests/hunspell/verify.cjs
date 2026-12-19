/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { mkdtempSync, readFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { DidxIndex } = require('../../native/mdict/wrapper.js')
const Module = require('node:module')
const path = require('node:path')
const { parseArgs } = require('node:util')
const esbuild = require('esbuild')

const revision = '79195b017e6d70151337856c59e7d13d311d6630'
const hunspellVersion = '1.7.6'
const expectedPairCount = 99

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function assertDigest(file, expected) {
  assert.equal(digest(readFileSync(file)), expected, `SHA-256 differs for ${path.basename(file)}`)
}

function loadEngine() {
  const filename = path.resolve(__dirname, '../../src/main/hunspell-engine.ts')
  const { outputFiles } = esbuild.buildSync({
    stdin: {
      contents: `export * from './hunspell-engine'; export * from './lookup-dictionary-headwords'`,
      resolveDir: path.dirname(filename),
      loader: 'ts'
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    write: false
  })
  const bundled = new Module(filename, module)
  bundled.filename = filename
  bundled.paths = Module._nodeModulePaths(path.dirname(filename))
  bundled._compile(outputFiles[0].text, filename)
  return bundled.exports
}

function validateSamples(rule, samples) {
  for (const sample of samples) {
    const { kind, word } = sample
    const label = `${kind} ${JSON.stringify(word)}`
    if (kind === 'unencodable') {
      assert.equal(rule.spell(word), false, `${label} spell`)
      assert.deepEqual(rule.stem(word), [], `${label} stem`)
      assert.deepEqual(rule.analyze(word), [], `${label} analyze`)
      continue
    }
    assert.equal(rule.spell(word), sample.spelled, `${label} spell`)
    assert.deepEqual(rule.stem(word), sample.stems, `${label} stem`)
    const analysisDigest = digest(JSON.stringify(rule.analyze(word)))
    assert.equal(analysisDigest, sample.analysisSha256, `${label} analyze`)
  }
}

function validateRule(HunspellRule, aff, dic, fixture) {
  assertDigest(aff, fixture.affSha256)
  assertDigest(dic, fixture.dicSha256)
  const rule = new HunspellRule(aff, dic)
  assert.equal(rule.encoding, fixture.encoding, `${path.basename(aff)} dictionary encoding`)
  validateSamples(rule, fixture.samples)
}

async function validateDerivedLookup(engine, lexicon, { word, stems }, directory) {
  const headwords = stems.filter((stem) => stem.toLowerCase() !== word.toLowerCase())
  assert(headwords.length, `Missing distinct stem for ${word}`)
  const forms = lexicon.getBaseForms(word)
  for (const includeQuery of [false, true]) {
    const keys = includeQuery ? [word, ...headwords] : headwords
    const file = path.join(directory, includeQuery ? 'paired.didx' : 'derived.didx')
    await DidxIndex.build(
      keys.map((keyText, i) => ({ keyText, locator: Buffer.from(String(i)) })),
      1n,
      file
    )
    const index = await DidxIndex.open(file)
    try {
      const indexes = [{ dictionaryId: 1, index }]
      const resolve = async () => forms
      const result = await engine.lookupDictionaryHeadwords(indexes, word, resolve)
      const match = result?.dictionaries.get(1)
      assert.equal(match?.exact, includeQuery, `Exact match for ${word}`)
      const actual = match.headwords?.map((key) => key.toLowerCase())
      assert.deepEqual(
        new Set(actual),
        new Set(keys.map((key) => key.toLowerCase())),
        `Headwords for ${word}: ${actual}`
      )
      if (includeQuery) assert.equal(match.headwords[0], word, `Original spelling for ${word}`)
      const candidates = await engine.searchDictionaryCandidates(indexes, word, 50, resolve)
      assert.equal(
        Boolean(candidates[0]?.isBaseForm),
        !includeQuery,
        `First suggestion for ${word}`
      )
      if (includeQuery) assert.equal(candidates[0].keyText, word)
      assert.deepEqual(
        new Set(
          candidates.filter((item) => item.isBaseForm).map((item) => item.keyText.toLowerCase())
        ),
        new Set(headwords.map((key) => key.toLowerCase())),
        `Suggested stems for ${word}`
      )
    } finally {
      index.close()
      rmSync(file)
    }
  }
}

async function validatePublicDictionary(engine, root, fixture, directory) {
  const aff = path.join(root, fixture.aff)
  const count = (kind) => fixture.samples.filter((sample) => sample.kind === kind).length
  assert.equal(count('known'), 3, 'three known words')
  assert.equal(count('unknown'), 3, 'three rejected words')
  const missingDerived = Boolean(fixture.missingDerived)
  assert.equal(count('derived') === 0, missingDerived, 'reported derived coverage')
  const source = await engine.readHunspellSource(aff)
  assert.equal(source.members.length, 1, 'single imported dictionary')
  const [{ affPath, dicPath }] = source.members
  validateRule(engine.HunspellRule, affPath, dicPath, fixture)
  if (!missingDerived) {
    const lexicon = new engine.HunspellLexicon(source)
    for (const sample of fixture.samples.filter((item) => item.kind === 'derived')) {
      await validateDerivedLookup(engine, lexicon, sample, directory)
    }
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      libreoffice: { type: 'string' }
    }
  })
  assert(values.libreoffice, 'Pass --libreoffice with the extracted dictionaries')

  const fixturePath = path.join(__dirname, 'oracle-fixtures.jsonl')
  const [metadata, ...publicRows] = readFileSync(fixturePath, 'utf8')
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line))
  assert.deepEqual(metadata, {
    libreOfficeCommit: revision,
    hunspell: hunspellVersion,
    pairCount: expectedPairCount
  })
  assert.equal(publicRows.length, expectedPairCount)
  assert.equal(new Set(publicRows.map((fixture) => fixture.aff)).size, expectedPairCount)

  const engine = loadEngine()
  const failures = []
  const encodings = new Map()
  let pairCount = 0
  let sampleCount = 0
  let derivedCount = 0
  const directory = mkdtempSync(path.join(tmpdir(), 'dictol-didx-'))
  for (const fixture of publicRows) {
    try {
      await validatePublicDictionary(engine, values.libreoffice, fixture, directory)
      pairCount++
      sampleCount += fixture.samples.length
      derivedCount += fixture.samples.filter((sample) => sample.kind === 'derived').length
      encodings.set(fixture.encoding, (encodings.get(fixture.encoding) ?? 0) + 1)
    } catch (error) {
      failures.push(`${fixture.aff}   ${error.message}`)
    }
    // Hunspell stores its large dictionaries outside the JavaScript heap.
    global.gc?.()
  }
  rmSync(directory, { recursive: true, force: true })
  console.log(`LibreOffice ${pairCount}/${expectedPairCount} pairs passed (${sampleCount} inputs)`)
  console.log(`DIDX: ${derivedCount} derived cases passed with and without the input word`)
  for (const [encoding, count] of Array.from(encodings.entries()).sort()) {
    console.log(`  ${encoding} ${count}`)
  }
  for (const fixture of publicRows.filter((row) => row.missingDerived)) {
    console.log(`  No derived case for ${fixture.aff} (${fixture.missingDerived})`)
  }

  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`FAIL ${failure}`)
    }
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
