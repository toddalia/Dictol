import { DICTOL_ASSET_SCHEME, ENTRY_SCHEME } from './entry-assets'
import type { DictionaryLookupRequest } from '../shared/dictionary-navigation'

export const ENTRY_LOOKUP_PATH = '/_dictol-lookup'
export const ENTRY_AGGREGATE_PATH = '/__dictol_aggregate'

export type DictionaryEntryLocation = {
  dictionaryId: number
  term: string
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
  options: { preview?: boolean; anchor?: string } = {}
): string {
  const numericDictionaryId = parsePositiveSafeInteger(String(dictionaryId))
  if (numericDictionaryId === null) throw new Error('Invalid dictionary ID')
  const normalizedTerm = term.trim()
  if (!normalizedTerm || normalizedTerm.length > 200) throw new Error('Invalid entry term')

  const url = new URL(
    `${ENTRY_SCHEME}://dictionary-${numericDictionaryId}.dictol${ENTRY_LOOKUP_PATH}`
  )
  url.searchParams.set('term', normalizedTerm)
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
  if (
    dictionaryId === null ||
    terms.length !== 1 ||
    (url.searchParams.has('preview') &&
      (url.searchParams.getAll('preview').length !== 1 || url.searchParams.get('preview') !== '1'))
  ) {
    return null
  }

  const term = terms[0]?.trim() ?? ''
  return term && term.length <= 200 ? { dictionaryId, term } : null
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

export function parseNativeDictionaryResourcePath(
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
  return `${resourcePath.split('/').map(encodeURIComponent).join('/')}${url.search}${url.hash}`
}

export function parseNativeDictionaryResourceLocation(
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
 * 把词典内部的音源链接（`sound://`、`snd://`、`audio://`）归一化为携带 dictionary ID 的形式。
 *
 * 词典把 MDD 资源路径整段写在 `sound://` 之后（例如 `sound://hwd/bre/2/x.mp3`，其中 `hwd`
 * 是资源目录的第一段），但 URL 解析会把第一段当 authority：`hwd` 变成 hostname 且被折叠成
 * 小写，`a:b.mp3` 被当成非法端口，`a@b.mp3` 被拆成 userinfo，`a#b.mp3` 被截成 fragment。
 *
 * 这里把 payload 当作不透明资源路径：不进 authority，也不走 URL 解析，而是先
 * `decodeURIComponent` 一次再逐段 `encodeURIComponent` 塞进 path，dictionary ID 写进
 * authority：
 *   sound://<payload> → sound://dictionary-<id>.dictol/<encoded payload>
 * 输出形式与多词典聚合模式一致，复用同一套资源解析路径；文件名里的 `:`、`@`、`#`、`?`、
 * 大小写、空格与非 ASCII 字符由构造保证原样往返。
 */
export function rewriteNativeDictionaryResourceUrl(value: string, dictionaryId: number): string {
  const trimmed = value.trim()
  if (!trimmed) return value
  const numericDictionaryId = parsePositiveSafeInteger(String(dictionaryId))
  if (numericDictionaryId === null) return value

  for (const scheme of NATIVE_AUDIO_SCHEMES) {
    const prefix = `${scheme}://`
    if (!trimmed.toLowerCase().startsWith(prefix)) continue
    // 已经是 dictionary-N.dictol 形式，避免重复改写
    if (parseNativeDictionaryResourceLocation(trimmed, scheme)) return value
    const encodedPath = encodeNativeAudioPayload(trimmed.slice(prefix.length))
    if (!encodedPath) return value
    return `${scheme}://dictionary-${numericDictionaryId}.dictol/${encodedPath}`
  }

  return value
}

/**
 * 取出音源链接归一化后的资源路径（逐段百分号编码），无法识别时返回 null。
 * 供聚合模式的 web 目标复用同一套编码，保证 `/api/dict/<id>/<path>` 与桌面端一致。
 */
export function encodeNativeDictionaryAudioResourcePath(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null

  for (const scheme of NATIVE_AUDIO_SCHEMES) {
    const prefix = `${scheme}://`
    if (!trimmed.toLowerCase().startsWith(prefix)) continue
    const location = parseNativeDictionaryResourceLocation(trimmed, scheme)
    if (location) {
      return location.resourcePath.split('/').map(encodeURIComponent).join('/')
    }
    return encodeNativeAudioPayload(trimmed.slice(prefix.length))
  }

  return null
}

/** 把 `sound://` 之后的原始 payload 当作不透明资源路径：解码一次、校验后逐段编码。 */
function encodeNativeAudioPayload(payload: string): string | null {
  if (!payload) return null
  let decoded: string
  try {
    decoded = decodeURIComponent(payload)
  } catch {
    decoded = payload
  }

  if (
    decoded.includes('\\') ||
    Array.from(decoded).some((character) => {
      const codePoint = character.codePointAt(0) ?? 0
      return codePoint <= 0x1f || codePoint === 0x7f
    })
  ) {
    return null
  }

  const segments = decoded.split('/').filter(Boolean)
  if (segments.length === 0 || segments.some((part) => part === '.' || part === '..')) {
    return null
  }
  return segments.map(encodeURIComponent).join('/')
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
