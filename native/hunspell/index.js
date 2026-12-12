/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/explicit-function-return-type */
const { accessSync, constants, statSync } = require('node:fs')
const { join, resolve, toNamespacedPath } = require('node:path')

let binding

function dictionaryPath(path) {
  const absolutePath = resolve(path)
  if (!statSync(absolutePath).isFile()) {
    throw new Error(`Hunspell dictionary path must be a file: ${absolutePath}`)
  }
  accessSync(absolutePath, constants.R_OK)
  // Hunspell's MSVC build opens UTF-8 paths as UTF-16 when the extended-length prefix is present.
  return toNamespacedPath(absolutePath)
}

class Hunspell {
  #native

  constructor(affPath, dicPath) {
    const name = `${process.platform}-${process.arch}`
    binding ??= require(join(__dirname, 'prebuilds', name, 'hunspell.node'))
    this.#native = new binding.Hunspell(dictionaryPath(affPath), dictionaryPath(dicPath))
  }

  get encoding() {
    return this.#native.encoding
  }

  analyze(word) {
    return this.#native.analyze(word)
  }

  stem(word) {
    return this.#native.stem(word)
  }

  spell(word) {
    return this.#native.spell(word)
  }
}

exports.Hunspell = Hunspell
