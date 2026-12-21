import { createHash } from 'node:crypto'
import { createReadStream, readFileSync } from 'node:fs'
import { open, readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { Hunspell } from '@dictol/hunspell-native'
import iconv from 'iconv-lite'
import {
  isHunspellPhrase,
  isHunspellWord,
  MAX_HUNSPELL_FORMS,
  MAX_HUNSPELL_WORD_LENGTH
} from '../shared/hunspell'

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
const MAX_CHAR_VARIANT_COMBINATIONS = 4096
const MAX_CHAR_VARIANT_WORD_LENGTH = 64
const MAX_PHRASE_COMBINATIONS = 32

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
  await checkAffixHeader(path, aff)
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
      await checkAffixHeader(affPath, await readHeader(affPath))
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

async function checkAffixHeader(path: string, header: string): Promise<void> {
  const directive = /^[\t ]*[A-Z][A-Z0-9_]+(?:[\t ]+\S+|\s*$)/m
  if (directive.test(header)) return
  // A dictionary can start with a license longer than the header buffer.
  const file = await open(path, 'r')
  try {
    for await (const line of file.readLines({ autoClose: false })) {
      if (directive.test(line)) return
    }
  } finally {
    await file.close()
  }
  throw new Error('Hunspell .aff 文件缺少规则指令')
}

async function checkDictionaryHeader(filePath: string): Promise<void> {
  const header = await readHeader(filePath)
  const count = /^[\t ]*(\d+)(?:[\t ][^\r\n]*)?(?:\r?\n|$)/.exec(header)
  if (!count) {
    throw new Error('Hunspell .dic 文件缺少词条数')
  }
  if (!Number(count[1]) || !header.slice(count[0].length).trim()) {
    throw new Error('Hunspell .dic 文件缺少词条')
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

function parseStem(fields: string[]): string | undefined {
  const index = fields.findIndex((field) => field.startsWith('st:'))
  if (index === -1) return
  const parts = [fields[index].slice(3)]
  for (const field of fields.slice(index + 1)) {
    if (!isHunspellWord(field)) break
    parts.push(field)
  }
  return parts.join(' ')
}

export class HunspellRule {
  private readonly engine: Hunspell
  private readonly codec: string
  private readonly mappings = new Map<string, string[]>()
  private readonly phrases = new Set<string>()
  readonly encoding: string

  constructor(affPath: string, dicPath: string) {
    this.engine = new Hunspell(affPath, dicPath)
    this.encoding = this.engine.encoding
    this.codec = this.encoding.toLowerCase().replace(/^microsoft-/, '')
    if (!iconv.encodingExists(this.codec)) {
      throw new Error(`不支持 Hunspell 词典字符编码 ${this.encoding}`)
    }
    this.readMappings(dicPath)
  }

  private readMappings(dicPath: string): void {
    // Hunspell skips a flagless homonym after the first dictionary entry.
    // Keep its explicit st: field, leaving all flag handling to the native engine.
    const bytes = readFileSync(dicPath)
    if (!bytes.includes('st:')) return
    const text = iconv.decode(bytes, this.codec)
    for (const [line] of text.matchAll(/^[^\r\n]*[\t ]st:[^\r\n]*/gm)) {
      const [word, ...fields] = line.split(/[\t ]+/)
      const stem = parseStem(fields)
      if (!stem || stem.length > MAX_HUNSPELL_WORD_LENGTH) continue
      if (stem.includes(' ')) this.phrases.add(stem)
      if (!word || word.includes('/')) continue
      const existing = this.mappings.get(word)
      if (existing) existing.push(stem)
      else this.mappings.set(word, [stem])
    }
  }

  explicitStems(word: string): readonly string[] {
    return this.mappings.get(word) ?? this.mappings.get(word.toLowerCase()) ?? []
  }

  hasPhrase(stem: string): boolean {
    return this.phrases.has(stem)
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
    return HunspellLexicon.lookup(word, [this])
  }

  static lookup(word: string, lexicons: readonly HunspellLexicon[]): string[] {
    if (isHunspellPhrase(word)) return HunspellLexicon.lookupPhrase(word, lexicons)
    if (!isHunspellWord(word)) return []
    return HunspellLexicon.lookupSingle(word, lexicons)
  }

  private static lookupSingle(word: string, lexicons: readonly HunspellLexicon[]): string[] {
    const preferred = new Set<string>()
    const derived = new Set<string>()
    for (const { source, rules } of lexicons) {
      const normalized = source.russian ? normalizeRussianStress(word) : word.normalize('NFC')
      if (normalized !== word) preferred.add(normalized)
      for (const rule of rules) {
        for (const form of getRuleForms(rule, normalized, preferred)) derived.add(form)
        for (const form of getCharVariantForms(rule, normalized)) derived.add(form)
      }
    }
    return [...new Set([...preferred, ...derived])].slice(0, MAX_HUNSPELL_FORMS)
  }

  // Phrasal verbs are written apart in a sentence but stored together in the
  // dictionary (`went on` -> `go on`). Hunspell only analyzes single words, so
  // reduce each token and combine the results, keeping the original spelling in
  // each position and bounding the product like the other search paths.
  private static lookupPhrase(phrase: string, lexicons: readonly HunspellLexicon[]): string[] {
    const tokens = phrase.normalize('NFC').trim().split(/\s+/)
    const candidatesByToken = tokens.map((token) => {
      const candidates = [token]
      const seen = new Set([token.toLowerCase()])
      for (const form of HunspellLexicon.lookupSingle(token, lexicons)) {
        if (form.includes(' ') || form.length > MAX_HUNSPELL_WORD_LENGTH) continue
        const key = form.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        candidates.push(form)
      }
      return candidates
    })
    if (candidatesByToken.every((candidates) => candidates.length === 1)) return []

    const original = tokens.join(' ').toLowerCase()
    const results = new Set<string>()
    const buffer: string[] = []
    let combinations = 0
    let done = false
    const walk = (index: number): void => {
      if (done) return
      if (index === tokens.length) {
        if (++combinations > MAX_PHRASE_COMBINATIONS) {
          done = true
          return
        }
        const spelling = buffer.join(' ')
        if (spelling.toLowerCase() !== original) results.add(spelling)
        return
      }
      for (const candidate of candidatesByToken[index]) {
        buffer.push(candidate)
        walk(index + 1)
        buffer.pop()
        if (done) return
      }
    }
    walk(0)
    return [...results].slice(0, MAX_HUNSPELL_FORMS)
  }
}

function getRuleForms(rule: HunspellRule, word: string, preferred: Set<string>): string[] {
  const seen = new Set([word])
  const forms: string[] = []
  let frontier = [word]
  for (let depth = 0; depth < MAX_STEM_DEPTH && frontier.length; depth++) {
    const next: string[] = []
    for (const input of frontier) {
      const { stems, explicit } = readStems(rule, input)
      for (const stem of stems) {
        const candidate = stem.normalize('NFC').trim()
        if (
          !candidate ||
          candidate.length > MAX_HUNSPELL_WORD_LENGTH ||
          seen.has(candidate) ||
          candidate.toLowerCase() === word.toLowerCase()
        )
          continue
        seen.add(candidate)
        if (depth === 0 && explicit.has(stem)) preferred.add(candidate)
        forms.push(candidate)
        if (forms.length === MAX_HUNSPELL_FORMS) return forms
        // Reapplying suffix rules to an explicit lemma can turn given → give into given → g.
        if (!explicit.has(stem) && isHunspellWord(candidate)) next.push(candidate)
      }
    }
    frontier = next
  }
  return forms
}

// 中文等宽字符语言没有词形变化，Hunspell 表用 `字 st:变体` 记录繁简、异体和
// 日本新字体的等价写法。整词 `st:` 优先，其余按替换字数从多到少组合，
// 优先给出全简体/全繁体这类词典实际立目的写法，减少长词在候选上限下丢失。
function getCharVariantForms(rule: HunspellRule, word: string): string[] {
  const chars = Array.from(word)
  if (chars.length < 2 || chars.length > MAX_CHAR_VARIANT_WORD_LENGTH) return []
  if (!chars.some((char) => (char.codePointAt(0) ?? 0) >= 0x2e80)) return []

  const candidatesPerChar: string[][] = []
  let combinations = 0
  for (const char of chars) {
    const candidates = new Set<string>([char])
    for (const stem of readStems(rule, char).stems) {
      const candidate = stem.normalize('NFC').trim()
      if (candidate && !candidate.includes(' ') && candidate.length <= MAX_HUNSPELL_WORD_LENGTH) {
        candidates.add(candidate)
      }
    }
    if (candidates.size > 1) {
      combinations = combinations === 0 ? candidates.size : combinations * candidates.size
      if (combinations > MAX_CHAR_VARIANT_COMBINATIONS) return []
    }
    candidatesPerChar.push([...candidates])
  }
  if (combinations === 0) return []

  const costBySpelling = new Map<string, number>()
  const buffer: string[] = []
  const walk = (index: number, cost: number): void => {
    if (index === chars.length) {
      const spelling = buffer.join('')
      if (spelling === word) return
      const existing = costBySpelling.get(spelling)
      if (existing === undefined || cost < existing) costBySpelling.set(spelling, cost)
      return
    }
    for (const candidate of candidatesPerChar[index]) {
      buffer.push(candidate)
      walk(index + 1, cost + (candidate === chars[index] ? 0 : 1))
      buffer.pop()
    }
  }
  walk(0, 0)
  return [...costBySpelling.entries()]
    .sort(([leftWord, leftCost], [rightWord, rightCost]) => {
      if (leftCost !== rightCost) return rightCost - leftCost
      return leftWord < rightWord ? -1 : leftWord > rightWord ? 1 : 0
    })
    .map(([spelling]) => spelling)
    .slice(0, MAX_HUNSPELL_FORMS)
}

function readStems(rule: HunspellRule, word: string): { stems: string[]; explicit: Set<string> } {
  const analyses = rule.analyze(word)
  const explicit = new Set(analyses.length ? rule.explicitStems(word) : [])
  const truncated = new Set<string>()
  const standalone = new Set<string>()
  for (const analysis of analyses) {
    const fields = analysis.trim().split(/\s+/)
    const stem = parseStem(fields)
    if (!stem) continue
    if (fields.includes('gd:direct')) explicit.add(stem)
    // Untagged glosses can follow the generated st: field (e.g. "Adjective").
    if (rule.hasPhrase(stem)) {
      explicit.add(stem)
      truncated.add(stem.split(' ')[0])
    } else {
      standalone.add(stem.split(' ')[0])
    }
  }
  // Hunspell's stem() stops at whitespace, even for a multi-word st: field.
  const native = rule.stem(word).filter((stem) => !truncated.has(stem) || standalone.has(stem))
  return { stems: [...explicit, ...native], explicit }
}

function normalizeRussianStress(word: string): string {
  return word
    .normalize('NFC')
    .replace(/[ѐѝЀЍ]/gu, (letter) => letter.normalize('NFD'))
    .replace(/([аеёиоуыэюя]\u0308?)[\u0300\u0301\u02ca\u02cb\u00b4]+/giu, '$1')
    .replace(/([аеёиоуыэюя])['’`ʹ′](?=[а-яё])/giu, '$1')
    .normalize('NFC')
}
