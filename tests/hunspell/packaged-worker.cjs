/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const assert = require('node:assert/strict')
const { mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { Worker } = require('node:worker_threads')

async function main(appAsar) {
  assert(process.versions.electron, 'Run with the packaged executable and ELECTRON_RUN_AS_NODE=1')
  assert(appAsar, 'Pass the absolute path of the packaged app.asar')
  const directory = mkdtempSync(path.join(tmpdir(), 'Dictol 词形还原-'))
  const aff = path.join(directory, '规则.aff')
  writeFileSync(aff, 'SET UTF-8\nSFX S Y 1\nSFX S 0 s .\n')
  writeFileSync(path.join(directory, '规则.dic'), '1\nwalk/S\n')
  const worker = new Worker(path.join(appAsar, 'out/main/hunspell-worker.js'))
  try {
    const reply = await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('Packaged Hunspell worker timed out')),
        15000
      )
      worker.once('error', (error) => {
        clearTimeout(timeout)
        reject(error)
      })
      worker.once('message', (result) => {
        clearTimeout(timeout)
        resolve(result)
      })
      worker.postMessage({ id: 1, action: 'lookup', paths: [aff], word: 'walks' })
    })
    assert.deepEqual(reply, { id: 1, result: { action: 'lookup', forms: ['walk'] } })
    console.log(
      `Packaged Electron ${process.versions.electron} ${process.platform} ${process.arch}: walks → walk`
    )
  } finally {
    await worker.terminate()
    rmSync(directory, { recursive: true, force: true })
  }
}

main(process.argv[2]).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
