import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DidxCancelToken, DidxIndex, Mdx, Mdd, MddList, Ld2, hashFile } from '@dictol/mdict-native'

test('dictionary binding exposes readers and round-trips DIDX entries', async () => {
  for (const reader of [Mdx, Mdd, MddList, Ld2]) assert.equal(typeof reader.open, 'function')
  const directory = await mkdtemp(join(tmpdir(), 'dictol-binding-'))
  try {
    const path = join(directory, 'index.didx')
    const entries = ['apple', 'banana'].map((keyText, index) => ({
      keyText,
      locator: Buffer.from([index + 1])
    }))
    const built = await DidxIndex.build(entries, 42n, path)
    assert.equal(built.entryCount, 2n)
    const index = DidxIndex.open(path)
    try {
      assert.equal(index.metadata.sourceFingerprint, 42n)
      await index.validate()
      const matches = await index.exact('banana')
      const queries = ['banana', 'missing', 'apple', 'banana']
      assert.deepEqual(
        await index.exactBatch(queries),
        await Promise.all(queries.map((q) => index.exact(q)))
      )
      assert.deepEqual(await index.exactBatch([]), [])
      assert.deepEqual(await index.exactBatch(queries, 0), [[], [], [], []])
      const token = new DidxCancelToken()
      token.cancel()
      await assert.rejects(index.exactBatch(queries, undefined, token), /cancelled/)
      await assert.rejects(index.exactBatch(['apple', 'x'.repeat(65537)]), /65536/)
      assert.equal(matches.length, 1)
      assert.equal(matches[0].keyText, 'banana')
      assert.deepEqual(matches[0].locator, entries[1].locator)
      assert.equal((await index.prefix('app'))[0].keyText, 'apple')
    } finally {
      assert.equal(index.close(), true)
    }
    const bytes = await readFile(path)
    const copy = join(directory, 'copy.didx')
    await writeFile(copy, bytes)
    assert.equal(await hashFile(path), await hashFile(copy))
    await writeFile(copy, Buffer.concat([bytes, Buffer.from('changed')]))
    assert.notEqual(await hashFile(path), await hashFile(copy))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
