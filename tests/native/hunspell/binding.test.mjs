/* eslint-disable @typescript-eslint/explicit-function-return-type */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Hunspell } from '@dictol/hunspell-native'

function makeDictionary(t, { aff, dic, encoding = 'utf8' }) {
  const directory = mkdtempSync(join(tmpdir(), 'dictol-词形-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))

  const affPath = join(directory, '规则.aff')
  const dicPath = join(directory, '词典.dic')
  writeFileSync(affPath, aff, { encoding })
  writeFileSync(dicPath, dic, { encoding })
  return new Hunspell(affPath, dicPath)
}

test('returns real Hunspell analyses and stems from a user-selected UTF-8 pair', (t) => {
  const engine = makeDictionary(t, {
    aff: 'SET UTF-8\nSFX S Y 1\nSFX S 0 s .\n',
    dic: '2\ncat/S\nwent\tst:go po:verb\n'
  })

  assert.equal(engine.encoding, 'UTF-8')
  assert.equal(engine.spell(Buffer.from('cats')), true)
  assert.deepEqual(engine.stem(Buffer.from('cats')), [Buffer.from('cat')])
  assert.deepEqual(engine.analyze(Buffer.from('went')), [Buffer.from(' st:go po:verb')])
  assert.deepEqual(engine.analyze(Buffer.from('missing')), [])
})

test('preserves input and analysis bytes for a legacy dictionary charset', (t) => {
  const engine = makeDictionary(t, {
    aff: 'SET ISO8859-1\nSFX S Y 1\nSFX S 0 s .\n',
    dic: '1\ncafé/S\n',
    encoding: 'latin1'
  })

  assert.equal(engine.encoding, 'ISO8859-1')
  assert.equal(engine.spell(Buffer.from('cafés', 'latin1')), true)
  assert.deepEqual(engine.stem(Buffer.from('cafés', 'latin1')), [Buffer.from('café', 'latin1')])
  assert.deepEqual(engine.analyze(Buffer.from('cafés', 'latin1')), [
    Buffer.from(' st:café fl:S', 'latin1')
  ])
  assert.throws(() => engine.analyze(Buffer.from('cafés\0junk', 'latin1')), /NUL/)
})
