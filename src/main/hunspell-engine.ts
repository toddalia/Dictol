import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { Hunspell } from '@dictol/hunspell-native'
import iconv from 'iconv-lite'
import { isHunspellWord, MAX_HUNSPELL_FORMS, MAX_HUNSPELL_WORD_LENGTH } from '../shared/hunspell'

type HunspellMember = { affPath: string; dicPath: string }

export type HunspellSource = {
  path: string
  name: string
  russian: boolean
  members: HunspellMember[]
}

const BUNDLE_EXTENSION = '.bundle.json'
const BUNDLE_FORMAT = 'goldendict-morphology-bundle'
const MAX_STEM_DEPTH = 4

export async function readHunspellSource(inputPath: string): Promise<HunspellSource> {
  const path = await realpath(inputPath)
  if (path.toLowerCase().endsWith(BUNDLE_EXTENSION)) return readBundle(path)
  const extension = extname(path)
  if (extension.toLowerCase() !== '.aff')
    throw new Error('请选择 Hunspell 的 .aff 或 .bundle.json 文件')
  const aff = await readHeader(path)
  if (aff.startsWith('# GD_MORPHOLOGY_BUNDLE 1')) {
    throw new Error('这是 Hunspell 组合包的入口，请选择同目录的 .bundle.json 清单')
  }
  const prefix = path.slice(0, -extension.length)
  const dicPath = await realpath(`${prefix}.dic`).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('需要与 .aff 同目录且同名的 .dic 文件')
    }
    throw error
  })
  await checkDictionaryHeader(dicPath)
  return {
    path,
    name: basename(prefix),
    russian: /^ru(?:[_-]|$)/i.test(basename(prefix)) || /^LANG[\t ]+ru(?:[_-]|\s|$)/im.test(aff),
    members: [{ affPath: path, dicPath }]
  }
}

async function readBundle(path: string): Promise<HunspellSource> {
  if ((await stat(path)).size > 64 * 1024) throw new Error('Hunspell 组合包清单过大')
  const manifest = JSON.parse(await readFile(path, 'utf8')) as {
    format?: unknown
    version?: unknown
    language?: unknown
    members?: unknown
  } | null
  if (
    manifest?.format !== BUNDLE_FORMAT ||
    manifest.version !== 1 ||
    !Array.isArray(manifest.members) ||
    manifest.members.length === 0 ||
    manifest.members.length > 32
  ) {
    throw new Error('无效的 Hunspell 组合包清单')
  }
  const folder = dirname(path)
  const members = await Promise.all(
    manifest.members.map(async (member: unknown) => {
      if (typeof member !== 'object' || member === null)
        throw new Error('无效的 Hunspell 组合包成员')
      const source = member as Record<string, unknown>
      const [affPath, dicPath] = await Promise.all([
        verifyBundleFile(folder, source.aff, source.aff_sha256, '.aff'),
        verifyBundleFile(folder, source.dic, source.dic_sha256, '.dic')
      ])
      await checkDictionaryHeader(dicPath)
      return { affPath, dicPath }
    })
  )
  return {
    path,
    name: basename(path).slice(0, -BUNDLE_EXTENSION.length),
    russian: typeof manifest.language === 'string' && /^ru(?:[_-]|$)/i.test(manifest.language),
    members
  }
}

async function verifyBundleFile(
  folder: string,
  fileName: unknown,
  expectedHash: unknown,
  extension: string
): Promise<string> {
  if (
    typeof fileName !== 'string' ||
    isAbsolute(fileName) ||
    extname(fileName).toLowerCase() !== extension ||
    typeof expectedHash !== 'string' ||
    !/^[a-f0-9]{64}$/i.test(expectedHash)
  ) {
    throw new Error('无效的 Hunspell 组合包文件名或校验值')
  }
  const localPath = resolve(folder, fileName)
  const isInFolder = (candidate: string): boolean => {
    const local = relative(folder, candidate)
    return Boolean(local) && !isAbsolute(local) && local !== '..' && !local.startsWith(`..${sep}`)
  }
  if (!isInFolder(localPath)) throw new Error('Hunspell 组合包只能引用清单目录内的文件')
  const file = await realpath(localPath)
  if (!isInFolder(file)) throw new Error('Hunspell 组合包只能引用清单目录内的文件')
  if (!(await stat(file)).isFile()) throw new Error('Hunspell 组合包成员必须是普通文件')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  if (hash.digest('hex') !== expectedHash.toLowerCase()) {
    throw new Error(`Hunspell 组合包文件校验失败：${basename(file)}`)
  }
  return file
}

async function checkDictionaryHeader(filePath: string): Promise<void> {
  if (!/^[\t ]*\d+(?:[\t ][^\r\n]*)?(?:\r?\n|$)/.test(await readHeader(filePath))) {
    throw new Error('Hunspell .dic 文件缺少词条数')
  }
}

async function readHeader(filePath: string): Promise<string> {
  if (!(await stat(filePath)).isFile()) throw new Error('Hunspell 规则必须是普通文件')
  const fd = await open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(4096)
    const { bytesRead } = await fd.read(buffer)
    return buffer
      .subarray(0, bytesRead)
      .toString('utf8')
      .replace(/^\uFEFF/, '')
  } finally {
    await fd.close()
  }
}

export class HunspellRule {
  private readonly engine: Hunspell
  private readonly codec: string
  readonly encoding: string

  constructor(affPath: string, dicPath: string) {
    this.engine = new Hunspell(affPath, dicPath)
    this.encoding = this.engine.encoding
    this.codec = this.encoding.toLowerCase().replace(/^microsoft-/, '')
    if (!iconv.encodingExists(this.codec)) {
      throw new Error(`不支持 Hunspell 词典字符编码 ${this.encoding}`)
    }
  }

  spell(word: string): boolean {
    const encoded = this.encode(word)
    return encoded !== null && this.engine.spell(encoded)
  }

  stem(word: string): string[] {
    const encoded = this.encode(word)
    return encoded === null ? [] : this.decode(this.engine.stem(encoded))
  }

  analyze(word: string): string[] {
    const encoded = this.encode(word)
    return encoded === null ? [] : this.decode(this.engine.analyze(encoded))
  }

  private encode(word: string): Buffer | null {
    if (!word || word.includes('\0')) return null
    const encoded = iconv.encode(word, this.codec)
    // Legacy dictionaries cannot represent every Unicode word. Avoid running the
    // analysis on replacement characters produced by the encoder.
    return iconv.decode(encoded, this.codec) === word ? encoded : null
  }

  private decode(words: Buffer[]): string[] {
    return words.map((word) => iconv.decode(word, this.codec))
  }
}

export class HunspellLexicon {
  private readonly rules: HunspellRule[]

  constructor(private readonly source: HunspellSource) {
    this.rules = source.members.map(({ affPath, dicPath }) => new HunspellRule(affPath, dicPath))
  }

  getBaseForms(word: string): string[] {
    if (!isHunspellWord(word)) return []
    const normalized = this.source.russian ? normalizeRussianStress(word) : word.normalize('NFC')
    const forms = new Set<string>()
    if (normalized !== word) forms.add(normalized)

    for (const rule of this.rules) {
      for (const form of getRuleForms(rule, normalized)) {
        if (forms.size === MAX_HUNSPELL_FORMS) return [...forms]
        forms.add(form)
      }
    }
    return [...forms]
  }
}

function getRuleForms(rule: HunspellRule, word: string): string[] {
  const seen = new Set([word])
  const forms: string[] = []
  let frontier = [word]
  for (let depth = 0; depth < MAX_STEM_DEPTH && frontier.length; depth++) {
    const next: string[] = []
    for (const input of frontier) {
      const direct = new Set(rule.analyze(input).flatMap(readDirectStem))
      for (const stem of [...direct, ...rule.stem(input)]) {
        const candidate = stem.normalize('NFC').trim()
        if (!candidate || candidate.length > MAX_HUNSPELL_WORD_LENGTH || seen.has(candidate))
          continue
        seen.add(candidate)
        forms.push(candidate)
        if (forms.length === MAX_HUNSPELL_FORMS) return forms
        if (!direct.has(stem) && isHunspellWord(candidate)) next.push(candidate)
      }
    }
    frontier = next
  }
  return forms
}

function readDirectStem(analysis: string): string[] {
  const fields = analysis.trim().split(/\s+/)
  const index = fields.findIndex((field) => field.startsWith('st:'))
  if (index === -1 || !fields.includes('gd:direct')) return []
  const stem = [fields[index].slice(3)]
  for (const field of fields.slice(index + 1)) {
    if (/^[a-z]{2}:/.test(field)) break
    stem.push(field)
  }
  return [stem.join(' ')]
}

function normalizeRussianStress(word: string): string {
  return word
    .normalize('NFC')
    .replace(/[ѐѝЀЍ]/gu, (letter) => letter.normalize('NFD'))
    .replace(/([аеёиоуыэюя]\u0308?)[\u0300\u0301\u02ca\u02cb\u00b4]+/giu, '$1')
    .replace(/([аеёиоуыэюя])['’`ʹ′](?=[а-яё])/giu, '$1')
    .normalize('NFC')
}
