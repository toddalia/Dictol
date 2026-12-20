import type { DictionaryRecord } from '@dictol/mdict-native'
import { defaultTreeAdapter, parse, serialize, type DefaultTreeAdapterTypes } from 'parse5'
import {
  ENTRY_AGGREGATION_LAYOUT_URL,
  ENTRY_BASE_URL,
  ENTRY_CONTEXT_MENU_URL,
  ENTRY_GLOBAL_STYLE_URL
} from './entry-assets'
import { rewriteEntryRecords } from './entry-record-rewriter'
import { rewriteDictionaryCss } from './entry-css-rewriter'
import { findChildNode } from './entry-html-rewriter'
import { DICTIONARY_HEADWORD_ATTRIBUTE } from './lib/dictionary-note-source'
import { rewriteSingleEntryHtml } from './single-entry-rewriter'

export function createEntryDocument(
  content: string | readonly DictionaryRecord[],
  dictionaryId: string,
  customCss = '',
  options: {
    markHeadwords?: boolean
    includeActiveDictionary?: boolean
    includeContextMenu?: boolean
    includeCustomCss?: boolean
  } = {}
): string {
  const contentSecurityPolicy = [
    "default-src 'none'",
    "style-src 'unsafe-inline' data: blob: dictol-entry: file: http: https:",
    'img-src data: blob: dictol-entry: file: http: https:',
    'media-src data: blob: dictol-entry: sound: snd: audio: file: http: https:',
    "script-src 'unsafe-inline' 'unsafe-eval' data: blob: dictol-entry: file: http: https:",
    'font-src data: blob: dictol-entry: file: http: https:',
    'connect-src blob: dictol-entry: sound: snd: audio: file: http: https: ws: wss:',
    "base-uri 'none'",
    "object-src 'none'"
  ].join('; ')
  let document: DefaultTreeAdapterTypes.Document
  if (typeof content === 'string' || content.length === 1) {
    document = parse(typeof content === 'string' ? content : content[0].html)
    if (dictionaryId !== 'aggregate') rewriteSingleEntryHtml(document, Number(dictionaryId))
  } else {
    const id = Number(dictionaryId)
    const scoped = rewriteEntryRecords(content, id, 'electron', !!options.markHeadwords)
    document = scoped.document
    if (options.includeCustomCss !== false && customCss) {
      customCss = rewriteDictionaryCss(customCss, id, { inline: true })
    }
  }

  const htmlElement = findChildNode(document, ['html'])!
  if (options.markHeadwords && typeof content !== 'string' && content.length === 1) {
    // 单条释义直接标记原始 body，避免改变词典依赖的父子关系。
    const body = findChildNode(htmlElement, ['body'])!
    body.attrs = body.attrs.filter(({ name }) => name !== DICTIONARY_HEADWORD_ATTRIBUTE)
    body.attrs.push({ name: DICTIONARY_HEADWORD_ATTRIBUTE, value: content[0].headword })
  }
  const head = findChildNode(htmlElement, ['head'])!
  const createHeadElement = (
    tagName: string,
    attrs: { name: string; value: string }[]
  ): DefaultTreeAdapterTypes.Element =>
    defaultTreeAdapter.createElement(tagName, head.namespaceURI, attrs)

  const firstChild = head.childNodes[0]
  for (const meta of [
    createHeadElement('meta', [
      { name: 'name', value: 'color-scheme' },
      { name: 'content', value: 'light dark' }
    ]),
    createHeadElement('meta', [
      { name: 'name', value: 'dictol-dictionary-id' },
      { name: 'content', value: dictionaryId }
    ]),
    createHeadElement('meta', [
      { name: 'name', value: 'dictol-entry-mode' },
      { name: 'content', value: dictionaryId === 'aggregate' ? 'aggregate' : 'single' }
    ]),
    createHeadElement('meta', [
      { name: 'http-equiv', value: 'Content-Security-Policy' },
      { name: 'content', value: contentSecurityPolicy }
    ])
  ]) {
    if (firstChild) defaultTreeAdapter.insertBefore(head, meta, firstChild)
    else defaultTreeAdapter.appendChild(head, meta)
  }

  defaultTreeAdapter.appendChild(
    head,
    createHeadElement('link', [
      { name: 'id', value: 'dictol-entry-style' },
      { name: 'rel', value: 'stylesheet' },
      { name: 'href', value: ENTRY_GLOBAL_STYLE_URL }
    ])
  )
  if (options.includeCustomCss !== false && customCss) {
    const style = createHeadElement('style', [{ name: 'id', value: 'dictol-custom-style' }])
    defaultTreeAdapter.appendChild(
      style,
      defaultTreeAdapter.createTextNode(escapeStyleContent(customCss))
    )
    defaultTreeAdapter.appendChild(head, style)
  }
  for (const src of [
    ENTRY_BASE_URL,
    options.includeContextMenu === false ? null : ENTRY_CONTEXT_MENU_URL,
    options.includeActiveDictionary ? ENTRY_AGGREGATION_LAYOUT_URL : null
  ]) {
    if (src) {
      defaultTreeAdapter.appendChild(
        head,
        createHeadElement('script', [
          { name: 'defer', value: '' },
          { name: 'src', value: src }
        ])
      )
    }
  }
  return serialize(document)
}

export function createWebEntryDocument(html: string, assetVersion?: string): string {
  const contentSecurityPolicy = [
    "default-src 'none'",
    "style-src 'self' 'unsafe-inline' data: blob: http: https:",
    "img-src 'self' data: blob: http: https:",
    "media-src 'self' data: blob: http: https:",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: http: https:",
    "font-src 'self' data: blob: http: https:",
    "connect-src 'self' blob: http: https:",
    "base-uri 'none'",
    "object-src 'none'"
  ].join('; ')
  const normalizedHtml = /^\s*<!doctype\b/i.test(html) ? html : `<!DOCTYPE html>${html}`
  const document = parse(normalizedHtml)
  const htmlElement = findChildNode(document, ['html'])!
  const head = findChildNode(htmlElement, ['head'])!
  const createHeadElement = (
    tagName: string,
    attrs: { name: string; value: string }[]
  ): DefaultTreeAdapterTypes.Element =>
    defaultTreeAdapter.createElement(tagName, head.namespaceURI, attrs)

  const firstChild = head.childNodes[0]
  for (const meta of [
    createHeadElement('meta', [{ name: 'charset', value: 'UTF-8' }]),
    createHeadElement('meta', [
      { name: 'name', value: 'viewport' },
      { name: 'content', value: 'width=device-width, initial-scale=1, viewport-fit=cover' }
    ]),
    createHeadElement('meta', [
      { name: 'name', value: 'color-scheme' },
      { name: 'content', value: 'light dark' }
    ]),
    createHeadElement('meta', [
      { name: 'http-equiv', value: 'Content-Security-Policy' },
      { name: 'content', value: contentSecurityPolicy }
    ])
  ]) {
    if (firstChild) defaultTreeAdapter.insertBefore(head, meta, firstChild)
    else defaultTreeAdapter.appendChild(head, meta)
  }

  const versionSuffix = assetVersion ? `?v=${encodeURIComponent(assetVersion)}` : ''
  for (const href of [
    `/api/assets/dictionary-entry.css${versionSuffix}`,
    `/api/assets/web-entry.css${versionSuffix}`
  ]) {
    defaultTreeAdapter.appendChild(
      head,
      createHeadElement('link', [
        { name: 'rel', value: 'stylesheet' },
        { name: 'href', value: href }
      ])
    )
  }
  defaultTreeAdapter.appendChild(
    head,
    createHeadElement('script', [
      { name: 'defer', value: '' },
      { name: 'src', value: `/api/assets/web-entry.js${versionSuffix}` }
    ])
  )

  return serialize(document)
}

function escapeStyleContent(value: string): string {
  return value.replace(/<\/style/gi, '<\\/style')
}
