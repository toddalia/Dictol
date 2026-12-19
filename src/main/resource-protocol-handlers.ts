import { app, protocol, session, type Session } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { getAppRunTime, type AppRuntime } from './app-runtime'
import { DictionaryIndexInitializationError } from './dictionary-index-manager'
import { exactMatchOrdinal } from './didx-query-service'
import { ENTRY_SEPARATOR, MdictResourceError } from './mdict-resource-manager'
import { readDictionaryNoteImage } from './service/dictionary-note-image'
import type { DBService } from './db-service'
import {
  parseDictionaryEntryResourceUrl,
  parseDictionaryAggregateUrl,
  parseDictionaryEntryUrl,
  parseDictionaryAssetUrl,
  parseDictionaryIdFromReferrer,
  parseScopedResourceUrl,
  parseUnscopedResourcePath,
  type DictionaryEntryLocation
} from './dictionary-entry-url'
import { createEntryDocument } from './entry-document'
import { DICTIONARY_HEADWORD_ATTRIBUTE } from './lib/dictionary-note-source'
import {
  DICTIONARY_SESSION_PARTITION,
  DICTOL_ASSET_SCHEME,
  DICTOL_NOTE_IMAGE_SCHEME,
  ENTRY_AGGREGATION_LAYOUT_URL,
  ENTRY_CONTEXT_MENU_URL,
  ENTRY_GLOBAL_STYLE_URL,
  ENTRY_BASE_URL,
  ENTRY_SCHEME
} from './entry-assets'
import { loadDictionaryResource } from './resource-protocol'
import { createConcatenatedEntryDocument } from './aggregate-entry-rewriter'
import { rewriteDictionaryCss } from './entry-css-rewriter'
import {
  bytesResponse as buildBytesResponse,
  stringResponse,
  textResponse
} from './http-resource-response'

const AUDIO_SCHEME = 'audio'
const SOUND_SCHEME = 'sound'
const SND_SCHEME = 'snd'
const FILE_SCHEME = 'file'
const DICTIONARY_ID_HEADER = 'x-dictol-dictionary-id'
const STATIC_RESOURCE_CACHE_CONTROL = 'public, max-age=3600'

const ENTRY_ASSETS = new Map([
  [ENTRY_BASE_URL, { fileName: 'entry-base.js', mimeType: 'text/javascript; charset=utf-8' }],
  [
    ENTRY_CONTEXT_MENU_URL,
    { fileName: 'entry-context-menu.js', mimeType: 'text/javascript; charset=utf-8' }
  ],
  [
    ENTRY_AGGREGATION_LAYOUT_URL,
    { fileName: 'entry-aggregation-layout.js', mimeType: 'text/javascript; charset=utf-8' }
  ],
  [
    ENTRY_GLOBAL_STYLE_URL,
    { fileName: 'dictionary-entry.css', mimeType: 'text/css; charset=utf-8' }
  ]
])

const entryAssetSources = new Map<string, Promise<Buffer>>()
let registered = false

export function registerResourceSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: ENTRY_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true
      }
    },
    {
      scheme: DICTOL_ASSET_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true
      }
    },
    {
      scheme: DICTOL_NOTE_IMAGE_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true
      }
    },
    ...[AUDIO_SCHEME, SOUND_SCHEME, SND_SCHEME].map((scheme) => ({
      scheme,
      privileges: {
        secure: true,
        bypassCSP: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true
      }
    }))
  ])
}

export function registerResourceProtocolHandlers(
  runtime = getAppRunTime(),
  dictionarySession = session.fromPartition(DICTIONARY_SESSION_PARTITION)
): DictionaryResourceProtocolHandlers {
  if (registered) throw new Error('Dictionary resource protocol handlers are already registered')
  registered = true

  const handlers = new DictionaryResourceProtocolHandlers(runtime, dictionarySession)
  handlers.register()
  return handlers
}

export class DictionaryResourceProtocolHandlers {
  private readonly dictionaryIdsByWebContents = new Map<number, number>()

  constructor(
    private readonly runtime: AppRuntime,
    private readonly dictionarySession: Session
  ) {}

  register(): void {
    this.registerRequestContextInterception()
    this.registerDictionaryViewProtocolHanders()
    this.registerAssetsHandlers()
  }

  private registerAssetsHandlers(): void {
    session.defaultSession.protocol.handle(DICTOL_ASSET_SCHEME, (request) =>
      this.handleDictionaryAssetProtocol(request)
    )
    session.defaultSession.protocol.handle(DICTOL_NOTE_IMAGE_SCHEME, (request) =>
      this.handleDictionaryNoteImageProtocol(request)
    )
  }

  private registerDictionaryViewProtocolHanders(): void {
    this.dictionarySession.protocol.handle(ENTRY_SCHEME, (request) =>
      this.handleEntryProtocol(request)
    )
    this.dictionarySession.protocol.handle(SOUND_SCHEME, (request) =>
      this.handleNativeResourceProtocol(request, SOUND_SCHEME)
    )
    this.dictionarySession.protocol.handle(SND_SCHEME, (request) =>
      this.handleNativeResourceProtocol(request, SND_SCHEME)
    )
    this.dictionarySession.protocol.handle(AUDIO_SCHEME, (request) =>
      this.handleNativeResourceProtocol(request, AUDIO_SCHEME)
    )
    this.dictionarySession.protocol.handle(FILE_SCHEME, (request) =>
      this.handleNativeResourceProtocol(request, FILE_SCHEME)
    )
  }

  private registerRequestContextInterception(): void {
    this.dictionarySession.webRequest.onBeforeRequest((details, callback) => {
      if (details.resourceType === 'mainFrame' && details.webContentsId !== undefined) {
        const entry = parseDictionaryEntryUrl(details.url)
        if (entry) this.dictionaryIdsByWebContents.set(details.webContentsId, entry.dictionaryId)
        else this.dictionaryIdsByWebContents.delete(details.webContentsId)
      }
      callback({})
    })

    this.dictionarySession.webRequest.onBeforeSendHeaders((details, callback) => {
      const requestHeaders = { ...details.requestHeaders }
      for (const name of Object.keys(requestHeaders)) {
        if (name.toLowerCase() === DICTIONARY_ID_HEADER) delete requestHeaders[name]
      }

      if (isNativeDictionaryResourceUrl(details.url)) {
        const dictionaryId =
          details.webContentsId === undefined
            ? undefined
            : this.dictionaryIdsByWebContents.get(details.webContentsId)
        if (dictionaryId !== undefined) {
          requestHeaders[DICTIONARY_ID_HEADER] = String(dictionaryId)
        }
      }

      callback({ requestHeaders })
    })
  }

  private async handleEntryProtocol(request: Request): Promise<Response> {
    const methodError = validateMethod(request)
    if (methodError) return methodError

    try {
      // 注入的全局 js, css 文件，
      const entryAsset = ENTRY_ASSETS.get(request.url)
      if (entryAsset) {
        const bytes = await loadEntryAssetSource(entryAsset.fileName)
        return bytesResponse(request, bytes, entryAsset.mimeType, STATIC_RESOURCE_CACHE_CONTROL)
      }

      const entry = parseDictionaryEntryUrl(request.url)
      if (entry) return this.loadEntryDocument(request, entry)

      const aggregate = parseDictionaryAggregateUrl(request.url)
      if (aggregate) return this.loadAggregateEntryDocument(request, aggregate.term)

      // mdd资源文件
      const resource = parseDictionaryEntryResourceUrl(request.url)
      if (resource) {
        return this.loadResource(
          request,
          resource.dictionaryId,
          resource.resourcePath,
          isConcatenatedDocumentReferrer(request.referrer) || isConcatenatedResourceUrl(request.url)
        )
      }

      return textResponse('Invalid dictol-entry URL', 400)
    } catch (error) {
      console.error('Failed to handle dictol-entry request', { url: request.url, error })
      return textResponse('Failed to load dictionary content', 500)
    }
  }

  private async handleDictionaryAssetProtocol(request: Request): Promise<Response> {
    const methodError = validateMethod(request)
    if (methodError) return methodError

    const location = parseDictionaryAssetUrl(request.url)
    if (!location) return textResponse('Invalid dictionary asset URL', 400)

    // 获取 dict path
    try {
      const icon = await requireDBService(this.runtime).getDictionaryIconResource(
        String(location.dictionaryId),
        location.resourcePath
      )
      return icon
        ? bytesResponse(request, icon.bytes, icon.mimeType, STATIC_RESOURCE_CACHE_CONTROL)
        : textResponse('Dictionary icon not found', 404)
    } catch (error) {
      console.error('Failed to handle dictionary asset request', { url: request.url, error })
      return textResponse('Failed to load dictionary icon', 500)
    }
  }

  private async handleDictionaryNoteImageProtocol(request: Request): Promise<Response> {
    const methodError = validateMethod(request)
    if (methodError) return methodError

    let url: URL
    try {
      url = new URL(request.url)
    } catch {
      return textResponse('Invalid note image URL', 400)
    }
    const storageKey =
      url.hostname === 'image' && /^\/[0-9a-f-]{36}\.png$/i.test(url.pathname)
        ? url.pathname.slice(1)
        : null
    if (!storageKey || url.search || url.hash) return textResponse('Invalid note image URL', 400)

    try {
      const bytes = await readDictionaryNoteImage(storageKey)
      return bytesResponse(request, bytes, 'image/png', 'private, max-age=31536000, immutable')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return textResponse('Note image not found', 404)
      }
      console.error('Failed to load dictionary note image', { storageKey, error })
      return textResponse('Failed to load note image', 500)
    }
  }

  private async handleNativeResourceProtocol(
    request: Request,
    scheme: 'sound' | 'snd' | 'audio' | 'file'
  ): Promise<Response> {
    const methodError = validateMethod(request)
    if (methodError) return methodError

    try {
      const referrerDictionaryId = parseDictionaryIdFromReferrer(request.referrer)
      const contextDictionaryId = parseDictionaryIdHeader(request.headers.get(DICTIONARY_ID_HEADER))
      // URL 未绑定词典时，由来源页面或请求头提供词典 ID。
      const scopedResource = parseScopedResourceUrl(request.url, scheme)
      if (
        scopedResource?.dictionaryId !== undefined &&
        ((referrerDictionaryId !== null && referrerDictionaryId !== scopedResource.dictionaryId) ||
          (contextDictionaryId !== null && contextDictionaryId !== scopedResource.dictionaryId))
      ) {
        return textResponse('Dictionary resource context mismatch', 400)
      }
      if (
        referrerDictionaryId !== null &&
        contextDictionaryId !== null &&
        referrerDictionaryId !== contextDictionaryId
      ) {
        return textResponse('Dictionary resource context mismatch', 400)
      }
      const dictionaryId =
        scopedResource?.dictionaryId ?? referrerDictionaryId ?? contextDictionaryId
      const resourcePath =
        scopedResource?.resourcePath ?? parseUnscopedResourcePath(request.url, scheme)
      if (dictionaryId === null || !resourcePath) {
        return textResponse('Invalid dictionary resource request', 400)
      }

      return this.loadResource(request, dictionaryId, resourcePath)
    } catch (error) {
      console.error('Failed to handle dictionary resource request', {
        url: request.url,
        referrer: request.referrer,
        error
      })
      return textResponse('Failed to load dictionary resource', 500)
    }
  }

  private sortByKeyPosition<T extends { keyOrdinal: bigint }>(a: T, b: T): number {
    if (a.keyOrdinal > b.keyOrdinal) return 1
    if (a.keyOrdinal < b.keyOrdinal) return -1
    return 0
  }

  private async loadEntryDocument(
    request: Request,
    { dictionaryId, term, headwords }: DictionaryEntryLocation
  ): Promise<Response> {
    const startedAt = performance.now()
    const dictionary = await requireDBService(this.runtime).getDictionary(String(dictionaryId))
    if (!dictionary) return textResponse('Dictionary not found', 404)

    let entries: Array<{ word: string; html: string }>
    try {
      entries = await this.readHeadwordEntries(dictionaryId, headwords ?? [term])
    } catch (error) {
      if (
        error instanceof MdictResourceError ||
        error instanceof DictionaryIndexInitializationError
      ) {
        console.warn('[DictionaryEntry] dictionary unavailable while loading entry', {
          dictionaryId,
          dictionaryName: dictionary.name,
          term,
          error
        })
        return createUnavailableEntryResponse(request, dictionary.name, error)
      }
      throw error
    }
    if (!entries.length) return textResponse('Entry not found', 404)

    const isPreview = new URL(request.url).searchParams.get('preview') === '1'
    const entryContent = renderHeadwordEntries(entries, headwords)
    const response = stringResponse(
      request,
      createEntryDocument(entryContent, String(dictionaryId), dictionary.customCss, {
        includeContextMenu: !isPreview,
        includeCustomCss: !isPreview
      }),
      'text/html; charset=utf-8'
    )
    console.debug('[DictionaryEntry] load document', {
      dictionaryId,
      dictionaryName: dictionary.name,
      keyText: entries[0].word,
      htmlBytes: Buffer.byteLength(entryContent, 'utf8'),
      takeMs: performance.now() - startedAt
    })
    return response
  }

  private async readHeadwordEntries(
    dictionaryId: number,
    words: readonly string[]
  ): Promise<Array<{ word: string; html: string }>> {
    const { index } = await this.runtime.dictionaryIndexManager.acquire(dictionaryId)
    const entries: Array<{ word: string; html: string }> = []
    const seen = new Set<bigint>()
    const seenRecords = new Set<string>()
    for (const word of words) {
      const matches = await index.exact(word)
      const first = matches[0]
      if (!first) continue
      const ordinal = exactMatchOrdinal(matches)
      if (seen.has(ordinal)) continue
      seen.add(ordinal)
      const entry = await this.runtime.mdictResourceManager.getEntryByLocators(
        dictionaryId,
        first.keyText,
        matches.sort(this.sortByKeyPosition).map(({ locator }) => locator),
        seenRecords
      )
      if (entry?.dictionaryId === String(dictionaryId)) entries.push(entry)
    }
    return entries
  }

  private async loadAggregateEntryDocument(request: Request, term: string): Promise<Response> {
    const group = await requireDBService(this.runtime).lookupDictionaryEntryGroup(
      term,
      this.runtime.dictionarySearchScope.get(),
      (unavailable) => {
        this.runtime.notifyUnavailableDictionaries(unavailable)
      }
    )
    if (!group) return textResponse('Entries not found', 404)

    let firstFailure: { dictionaryName: string; error: unknown } | undefined
    const entries = await Promise.all(
      group.dictionaries.map(async ({ dictionaryId, dictionaryName, headwords }) => {
        try {
          const [dictionary, headwordEntries] = await Promise.all([
            requireDBService(this.runtime).getDictionary(String(dictionaryId)),
            this.readHeadwordEntries(Number(dictionaryId), headwords ?? [term])
          ])
          if (!dictionary || !headwordEntries.length) return null
          return {
            dictionaryId: Number(dictionaryId),
            dictionaryName: dictionary.name,
            html: renderHeadwordEntries(headwordEntries, headwords),
            customCss: dictionary.customCss
          }
        } catch (error) {
          console.warn('[DictionaryEntry] skipping dictionary in aggregate document', {
            dictionaryId,
            dictionaryName,
            term,
            error
          })
          firstFailure ??= { dictionaryName, error }
          return null
        }
      })
    )
    const validEntries = entries.filter(
      (entry): entry is NonNullable<typeof entry> => entry !== null
    )
    if (validEntries.length === 0) {
      if (firstFailure) {
        return createUnavailableEntryResponse(
          request,
          firstFailure.dictionaryName,
          firstFailure.error
        )
      }
      return textResponse('Entries not found', 404)
    }

    return stringResponse(
      request,
      createEntryDocument(
        createConcatenatedEntryDocument(
          validEntries,
          this.runtime.appConfig.load().aggregateLayout
        ),
        'aggregate',
        '',
        {
          includeContextMenu: true,
          includeActiveDictionary: true,
          includeCustomCss: false
        }
      ),
      'text/html; charset=utf-8'
    )
  }

  private async loadResource(
    request: Request,
    dictionaryId: number,
    resourcePath: string,
    scopeCss = false
  ): Promise<Response> {
    const resource = await loadDictionaryResource(dictionaryId, resourcePath, this.runtime)
    if (!resource) return textResponse('Resource not found', 404)

    if (scopeCss && resource.mimeType.startsWith('text/css')) {
      const css = rewriteDictionaryCss(resource.bytes.toString('utf8'), dictionaryId)
      return bytesResponse(
        request,
        Buffer.from(css, 'utf8'),
        resource.mimeType,
        STATIC_RESOURCE_CACHE_CONTROL
      )
    }

    return bytesResponse(request, resource.bytes, resource.mimeType, STATIC_RESOURCE_CACHE_CONTROL)
  }
}

function isConcatenatedDocumentReferrer(referrer: string): boolean {
  try {
    const url = new URL(referrer)
    return (
      url.protocol === `${ENTRY_SCHEME}:` &&
      url.hostname === 'app.dictol' &&
      url.pathname === '/__dictol_aggregate'
    )
  } catch {
    return false
  }
}

function isConcatenatedResourceUrl(value: string): boolean {
  try {
    return new URL(value).searchParams.get('dictol-aggregate') === '1'
  } catch {
    return false
  }
}

async function loadEntryAssetSource(fileName: string): Promise<Buffer> {
  let source = entryAssetSources.get(fileName)
  if (!source) {
    source = readFirstAvailableFile([
      join(app.getAppPath(), 'resources', fileName),
      join(app.getAppPath(), '..', 'resources', fileName)
    ])
    entryAssetSources.set(fileName, source)
  }

  try {
    return await source
  } catch (error) {
    entryAssetSources.delete(fileName)
    throw error
  }
}

async function readFirstAvailableFile(paths: string[]): Promise<Buffer> {
  for (const path of paths) {
    try {
      return await readFile(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  throw new Error(`Entry asset not found in: ${paths.join(', ')}`)
}

function validateMethod(request: Request): Response | null {
  if (request.method === 'GET' || request.method === 'HEAD') return null
  return new Response('Method not allowed', {
    status: 405,
    headers: { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' }
  })
}

function bytesResponse(
  request: Request,
  bytes: Buffer,
  contentType: string,
  cacheControl: string
): Response {
  return buildBytesResponse(request, bytes, contentType, cacheControl, { corsOrigin: '*' })
}

function requireDBService(runtime: AppRuntime): DBService {
  if (!runtime.dbService) throw new Error('资源协议启动前必须初始化 DBService')
  return runtime.dbService
}

function isNativeDictionaryResourceUrl(value: string): boolean {
  try {
    const protocolName = new URL(value).protocol
    return (
      protocolName === `${SOUND_SCHEME}:` ||
      protocolName === `${SND_SCHEME}:` ||
      protocolName === `${AUDIO_SCHEME}:` ||
      protocolName === `${FILE_SCHEME}:`
    )
  } catch {
    return false
  }
}

function createUnavailableEntryResponse(
  request: Request,
  dictionaryName: string,
  error: unknown
): Response {
  const detail =
    error instanceof MdictResourceError
      ? error.code === 'file-missing'
        ? '词典 MDX 文件不存在，请检查原文件位置。'
        : error.code === 'file-changed'
          ? '词典 MDX 文件已被修改，请在词典库中打开“索引”并点击“重新索引”。'
          : '无法打开词典文件，请检查文件是否完整并在词典库中重新索引。'
      : '词典索引与源文件不匹配或已损坏，请在词典库中打开“索引”并点击“重新索引”。'
  const escapedName = escapeHtml(dictionaryName)
  const escapedDetail = escapeHtml(detail)
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8" /><style>body{margin:0;padding:32px 24px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#555;background:transparent;}h1{margin:0 0 8px;font-size:15px;font-weight:600;color:#b91c1c;}p{margin:0;font-size:13px;line-height:1.6;}</style></head><body><h1>无法加载词典「${escapedName}」</h1><p>${escapedDetail}</p></body></html>`
  return stringResponse(request, html, 'text/html; charset=utf-8')
}

function renderHeadwordEntries(
  entries: readonly { word: string; html: string }[],
  headwords?: readonly string[]
): string {
  if (!headwords?.length) return entries[0].html
  return entries
    .map(({ word, html }) => {
      const sourceWord = escapeHtml(word)
      return `<section class="dictol-headword" ${DICTIONARY_HEADWORD_ATTRIBUTE}="${sourceWord}">${html}</section>`
    })
    .join(ENTRY_SEPARATOR)
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function parseDictionaryIdHeader(value: string | null): number | null {
  if (!value || !/^[1-9]\d*$/.test(value)) return null
  const dictionaryId = Number(value)
  return Number.isSafeInteger(dictionaryId) ? dictionaryId : null
}
