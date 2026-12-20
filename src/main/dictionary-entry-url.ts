import { DICTOL_ASSET_SCHEME, ENTRY_SCHEME } from './entry-assets'
import type { DictionaryLookupRequest } from '../shared/dictionary-navigation'
import { MAX_HUNSPELL_FORMS } from '../shared/hunspell'

export const ENTRY_LOOKUP_PATH = '/_dictol-lookup'
export const ENTRY_AGGREGATE_PATH = '/__dictol_aggregate'

export type DictionaryEntryLocation = {
  dictionaryId: number
  term: string
  headwords?: string[]
}

export type DictionaryAggregateLocation = {
  term: string
}

export type DictionaryResourceLocation = {
  dictionaryId: number
  resourcePath: string
}

export type NativeDictionaryResourceLocation = DictionaryResourceLocation

export function createDictionaryEntryUrl(
  dictionaryId: string | number,
  term: string,
  options: { preview?: boolean; anchor?: string; headwords?: readonly string[] } = {}
): string {
  const numericDictionaryId = parsePositiveSafeInteger(String(dictionaryId))
  if (numericDictionaryId === null) throw new Error('Invalid dictionary ID')
  const normalizedTerm = term.trim()
  if (!normalizedTerm || normalizedTerm.length > 200) throw new Error('Invalid entry term')

  const url = new URL(
    `${ENTRY_SCHEME}://dictionary-${numericDictionaryId}.dictol${ENTRY_LOOKUP_PATH}`
  )
  url.searchParams.set('term', normalizedTerm)
  if (options.headwords !== undefined) {
    if (!isValidHeadwords(options.headwords)) throw new Error('Invalid entry headwords')
    for (const headword of options.headwords) url.searchParams.append('headword', headword)
  }
  if (options.preview) url.searchParams.set('preview', '1')
  if (options.anchor) url.hash = options.anchor
  return url.href
}

export function createDictionaryAggregateUrl(
  term: string,
  options: { dictionaryId?: string | number; anchor?: string } = {}
): string {
  const normalizedTerm = term.trim()
  if (!normalizedTerm || normalizedTerm.length > 200) throw new Error('Invalid aggregate term')

  const url = new URL(`${ENTRY_SCHEME}://app.dictol${ENTRY_AGGREGATE_PATH}`)
  url.searchParams.set('term', normalizedTerm)
  if (options.dictionaryId !== undefined) {
    const dictionaryId = parsePositiveSafeInteger(String(options.dictionaryId))
    if (dictionaryId === null) throw new Error('Invalid dictionary ID')
    url.searchParams.set('dictionaryId', String(dictionaryId))
  }
  if (options.anchor) url.hash = options.anchor
  return url.href
}

export function createDictionaryAssetUrl(
  dictionaryId: string | number,
  resourcePath: string
): string {
  const numericDictionaryId = parsePositiveSafeInteger(String(dictionaryId))
  const normalizedPath = resourcePath.replaceAll('\\', '/')
  const pathParts = normalizedPath.split('/').filter(Boolean)
  if (
    numericDictionaryId === null ||
    normalizedPath.startsWith('/') ||
    pathParts.length === 0 ||
    pathParts.some((part) => part === '.' || part === '..')
  ) {
    throw new Error('Invalid dictionary asset path')
  }

  const url = new URL(`${DICTOL_ASSET_SCHEME}://dictionary-${numericDictionaryId}.dictol/`)
  url.pathname = `/${pathParts.map((part) => encodeURIComponent(part)).join('/')}`
  return url.href
}

export function parseDictionaryAssetUrl(value: string): DictionaryResourceLocation | null {
  const url = parseUrl(value)
  if (!url || url.protocol !== `${DICTOL_ASSET_SCHEME}:`) return null

  const dictionaryId = parseDictionaryHostname(url.hostname)
  const resourcePath = decodeResourcePath(url.pathname)
  return dictionaryId === null || resourcePath === null ? null : { dictionaryId, resourcePath }
}

// 单词典模式下，从url解析出 term, dictionary ID
export function parseDictionaryEntryUrl(value: string): DictionaryEntryLocation | null {
  const url = parseUrl(value)
  if (!url || url.protocol !== `${ENTRY_SCHEME}:` || url.pathname !== ENTRY_LOOKUP_PATH) {
    return null
  }

  const dictionaryId = parseDictionaryHostname(url.hostname)
  const terms = url.searchParams.getAll('term')
  const headwords = url.searchParams.getAll('headword')
  if (
    dictionaryId === null ||
    terms.length !== 1 ||
    !isValidHeadwords(headwords) ||
    (url.searchParams.has('preview') &&
      (url.searchParams.getAll('preview').length !== 1 || url.searchParams.get('preview') !== '1'))
  ) {
    return null
  }

  const term = terms[0]?.trim() ?? ''
  if (!term || term.length > 200) return null
  return headwords.length ? { dictionaryId, term, headwords } : { dictionaryId, term }
}

function isValidHeadwords(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_HUNSPELL_FORMS + 1 &&
    value.every((word: unknown) => typeof word === 'string' && word.trim() && word.length <= 200)
  )
}

export function parseDictionaryAggregateUrl(value: string): DictionaryAggregateLocation | null {
  const url = parseUrl(value)
  if (!url || url.protocol !== `${ENTRY_SCHEME}:` || url.pathname !== ENTRY_AGGREGATE_PATH) {
    return null
  }

  const terms = url.searchParams.getAll('term')
  if (terms.length !== 1) return null

  const term = terms[0]?.trim() ?? ''
  if (!term || term.length > 200) return null

  return { term }
}

export function parseDictionaryEntryNavigation(targetUrl: string): DictionaryLookupRequest | null {
  const url = parseUrl(targetUrl)
  if (!url || url.protocol !== 'entry:') return null

  const match = /^dictionary-(\d+)$/.exec(url.hostname)
  const dictionaryId = match ? parsePositiveSafeInteger(match[1]) : null
  if (dictionaryId === null && url.pathname !== '') return null
  const encodedWord =
    (dictionaryId === null ? url.hostname : url.pathname.replace(/^\//, '')) + url.search + url.hash
  if (!encodedWord) return null

  let word: string
  try {
    word = decodeURIComponent(encodedWord)
  } catch {
    return null
  }
  if (!word) return null

  return dictionaryId === null ? { word } : { word, sourceDictionaryId: String(dictionaryId) }
}

export function parseDictionaryEntryResourceUrl(value: string): DictionaryResourceLocation | null {
  const url = parseUrl(value)
  if (!url || url.protocol !== `${ENTRY_SCHEME}:`) return null

  const dictionaryId = parseDictionaryHostname(url.hostname)
  if (dictionaryId === null || isReservedLookupPath(url.pathname)) return null

  const resourcePath = decodeResourcePath(url.pathname)
  return resourcePath ? { dictionaryId, resourcePath } : null
}

export function parseDictionaryIdFromReferrer(value: string): number | null {
  const url = parseUrl(value)
  if (!url || url.protocol !== `${ENTRY_SCHEME}:`) return null
  return parseDictionaryHostname(url.hostname)
}

/**
 * 按未绑定词典的资源 URL 解析，将主机名作为路径首段，例如 sound://uk/a.mp3 对应 uk/a.mp3。
 * 默认返回解码后的资源键。fullPath 模式逐段编码路径，并保留查询参数和片段。
 */
export function parseUnscopedResourcePath(
  value: string,
  expectedScheme: 'sound' | 'snd' | 'audio' | 'file',
  fullPath = false
): string | null {
  const url = parseUrl(value)
  if (!url || url.protocol !== `${expectedScheme}:` || url.username || url.password || url.port) {
    return null
  }

  const authority = url.hostname ? `/${url.hostname}` : ''
  const resourcePath = decodeResourcePath(`${authority}${url.pathname}`)
  if (!resourcePath || !fullPath) return resourcePath
  return `${encodeResourcePath(resourcePath)}${url.search}${url.hash}`
}

/**
 * 解析已绑定词典的资源 URL，从 dictionary-<id>.dictol 主机名提取词典 ID，
 * 从 pathname 解码资源键。主机名未标识词典时返回 null。
 */
export function parseScopedResourceUrl(
  value: string,
  expectedScheme: 'sound' | 'snd' | 'audio' | 'file'
): NativeDictionaryResourceLocation | null {
  const url = parseUrl(value)
  if (!url || url.protocol !== `${expectedScheme}:` || url.username || url.password || url.port) {
    return null
  }
  const dictionaryId = parseDictionaryHostname(url.hostname)
  const resourcePath = decodeResourcePath(url.pathname)
  return dictionaryId === null || resourcePath === null ? null : { dictionaryId, resourcePath }
}

const NATIVE_AUDIO_SCHEMES = ['sound', 'snd', 'audio'] as const

/**
 * 解析 sound://、snd:// 和 audio:// 链接，返回桌面端 URL 和 Web 端使用的编码路径。
 * 先识别已携带词典 ID 的链接。对原始链接，将协议后的整段内容视为 MDD 资源路径，
 * 避免把文件名里的 @、:、?、# 解释为用户信息、端口、查询参数或片段。
 * 路径解码一次，校验后按 / 分段编码。未提供有效词典 ID 时保留原 URL。
 *
 * 其他协议返回 null。音源路径无效时保留原 URL，并将 encodedPath 设为 null。
 */
export function parseDictionaryAudioUrl(
  value: string,
  dictionaryId?: number
): {
  encodedPath: string | null
  url: string
} | null {
  const trimmed = value.trim()
  const separator = trimmed.indexOf('://')
  if (separator < 0) return null
  const protocol = trimmed.slice(0, separator).toLowerCase()
  const scheme = NATIVE_AUDIO_SCHEMES.find((name) => name === protocol)
  if (!scheme) return null

  const payload = trimmed.slice(separator + 3)
  const slash = payload.indexOf('/')
  // 只有首段是 Dictol 词典主机名时才尝试解析 URL，避免重复重写。
  if (slash > 0 && parseDictionaryHostname(payload.slice(0, slash)) !== null) {
    const location = parseScopedResourceUrl(trimmed, scheme)
    if (location) {
      return { url: value, encodedPath: encodeResourcePath(location.resourcePath) }
    }
  }

  // 原始音源的首段也属于 MDD 资源路径，直接处理完整路径。
  const path = decodeAudioPayload(payload)
  if (!path) return { url: value, encodedPath: null }

  const encodedPath = encodeResourcePath(path)
  const url =
    !dictionaryId || !parsePositiveSafeInteger(String(dictionaryId))
      ? value
      : `${scheme}://dictionary-${dictionaryId}.dictol/${encodedPath}`
  return { encodedPath, url }
}

function encodeResourcePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/')
}

function decodeAudioPayload(payload: string): string | null {
  // 裸百分号与已编码字符可以同时出现，只转义不构成 %HH 的百分号。
  let decoded: string
  try {
    decoded = decodeURIComponent(payload.replace(/%(?![0-9a-f]{2})/gi, '%25'))
  } catch {
    // 非 UTF-8 字节仍按原始文件名处理。
    decoded = payload
  }
  return normalizeResourcePath(decoded)
}

function parseDictionaryHostname(hostname: string): number | null {
  const match = /^dictionary-(\d+)\.dictol$/.exec(hostname)
  return match ? parsePositiveSafeInteger(match[1]) : null
}

function parsePositiveSafeInteger(value: string): number | null {
  if (!/^[1-9]\d*$/.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function isReservedLookupPath(pathname: string): boolean {
  return (
    pathname === ENTRY_LOOKUP_PATH ||
    pathname.startsWith(`${ENTRY_LOOKUP_PATH}/`) ||
    pathname === ENTRY_AGGREGATE_PATH
  )
}

function decodeResourcePath(pathname: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }

  return normalizeResourcePath(decoded)
}

function normalizeResourcePath(decoded: string): string | null {
  if (
    decoded.includes('\\') ||
    Array.from(decoded).some((character) => {
      const codePoint = character.codePointAt(0) ?? 0
      return codePoint <= 0x1f || codePoint === 0x7f
    }) ||
    decoded.split('/').some((part) => part === '.' || part === '..')
  ) {
    return null
  }

  const resourcePath = decoded.split('/').filter(Boolean).join('/')
  return resourcePath || null
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

export type EntryRewriteTarget = 'electron' | 'web'
const CSS_TRANSFORM_VERSION = '4'

export function rewriteResourceHref(
  href: string,
  dictionaryId: number,
  target: EntryRewriteTarget
): string {
  const trimmed = href.trim()
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    /^(?:https?:|data:|blob:|javascript:|mailto:|\/\/)/i.test(trimmed)
  ) {
    return href
  }

  const base = `${ENTRY_SCHEME}://dictionary-${dictionaryId}.dictol/`
  let resource = trimmed
  // file:（含 file:// 与无双斜杠写法）和相对路径引用的外联样式都需要聚合作用域标记。
  if (/^file:/i.test(trimmed)) {
    const fullPath = parseUnscopedResourcePath(trimmed, 'file', true)
    if (!fullPath) return href
    resource = base + fullPath
  }

  try {
    const url = new URL(resource, base)
    if (url.pathname.toLowerCase().endsWith('.css')) {
      markAggregateCss(url.searchParams, target)
    }
    if (target === 'web') {
      const relativePath = url.pathname.replace(/^\/+/, '')
      return `/api/dict/${dictionaryId}/${relativePath}${url.search}${url.hash}`
    }
    return `${url.protocol}//${url.host}${url.pathname}${url.search}${url.hash}`
  } catch {
    return href
  }
}

export function markAggregateCss(query: URLSearchParams, target: EntryRewriteTarget): void {
  query.set('dictol-aggregate', '1')
  query.set(target === 'web' ? 'v' : 'dictol-css', CSS_TRANSFORM_VERSION)
}
