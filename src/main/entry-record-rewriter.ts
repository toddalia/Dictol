import type { DictionaryRecord } from '@dictol/mdict-native'
import { defaultTreeAdapter as tree, parse, type DefaultTreeAdapterTypes } from 'parse5'
import { ENTRY_SEPARATOR_CLASS } from './entry-assets'
import { DICTIONARY_HEADWORD_ATTRIBUTE } from './lib/dictionary-note-source'
import { rewriteResourceHref, type EntryRewriteTarget } from './dictionary-entry-url'
import {
  getDictionaryRootClass,
  getDictionaryBodyClass,
  getDictionaryScopeClass,
  rewriteDictionaryCss,
  rewriteInlineStyleAttribute
} from './entry-css-rewriter'
import {
  RESOURCE_SOURCE_TAGS,
  applyElementRules,
  deferAudioDownloadRule,
  findChildNode,
  getAttr,
  hasAttr,
  lazyLoadImageRule,
  rewriteAudioSrcRule,
  rewriteAnchorHrefGroup,
  ruleGroup,
  stripUrlQuotes,
  type ElementRule
} from './entry-html-rewriter'

const scopeInlineStyleTagRule: ElementRule = {
  match: (_element, { tagName }) => tagName === 'style',
  transform: (element, { dictionaryId, target }) => {
    for (const child of element.childNodes) {
      if ('value' in child && child.nodeName === '#text') {
        child.value = rewriteDictionaryCss(child.value, dictionaryId, { inline: true, target })
      }
    }
  }
}

const rewriteWebInlineStyleAttrRule: ElementRule = {
  match: (element, { target }) => target === 'web' && hasAttr(element, 'style'),
  transform: (element) => {
    const styleAttr = getAttr(element, 'style')!
    styleAttr.value = rewriteInlineStyleAttribute(styleAttr.value)
  }
}

const rewriteScopedSrcRule: ElementRule = {
  match: () => true,
  transform: (element, { dictionaryId, target }) => {
    const src = getAttr(element, 'src')!
    src.value = rewriteResourceHref(stripUrlQuotes(src.value), dictionaryId, target)
  }
}

const rewriteScopedSourceGroup: ElementRule = ruleGroup(
  (element, { tagName }) => RESOURCE_SOURCE_TAGS.has(tagName) && hasAttr(element, 'src'),
  [rewriteAudioSrcRule, rewriteScopedSrcRule],
  { firstMatch: true }
)

const rewriteLinkResourceRule: ElementRule = {
  match: (element, { tagName }) => tagName === 'link' && hasAttr(element, 'href'),
  transform: (element, { dictionaryId, target }) => {
    const href = getAttr(element, 'href')!
    href.value = rewriteResourceHref(stripUrlQuotes(href.value), dictionaryId, target)
  }
}

const SCOPED_ENTRY_RULES: readonly ElementRule[] = [
  scopeInlineStyleTagRule,
  rewriteWebInlineStyleAttrRule,
  lazyLoadImageRule,
  deferAudioDownloadRule,
  rewriteAnchorHrefGroup,
  rewriteScopedSourceGroup,
  rewriteLinkResourceRule
]

type Element = DefaultTreeAdapterTypes.Element

function addClass(element: Element, value: string): void {
  const attr = getAttr(element, 'class')
  if (attr) attr.value = `${value} ${attr.value}`
  else element.attrs.push({ name: 'class', value })
}

function append(parent: Element, tagName: string, attrs: Element['attrs'] = []): Element {
  const child = tree.createElement(tagName, parent.namespaceURI, attrs)
  tree.appendChild(parent, child)
  return child
}

function appendContent(parent: Element, source: Element): void {
  for (const node of source.childNodes) tree.appendChild(parent, node)
}

/** 单词典组合页与聚合页使用同一套文档节点映射，外联 CSS 只依赖词典 ID。 */
export function rewriteEntryRecords(
  records: readonly DictionaryRecord[],
  dictionaryId: number,
  target: EntryRewriteTarget,
  markHeadwords: boolean
): {
  document: DefaultTreeAdapterTypes.Document
  body: Element
  rootClass: string
  entryClass: string
} {
  const document = parse('')
  const root = findChildNode(document, ['html'])!
  const body = findChildNode(root, ['body'])!
  const htmlClass = getDictionaryRootClass(dictionaryId)
  const bodyClass = getDictionaryBodyClass(dictionaryId)
  const scopeClass = getDictionaryScopeClass(dictionaryId)
  const parts = records.map(({ html, headword }) => {
    const source = parse(html, { sourceCodeLocationInfo: /<(?:head|body)(?=[\s/>])/i.test(html) })
    applyElementRules(source, SCOPED_ENTRY_RULES, { dictionaryId, target })
    const sourceRoot = findChildNode(source, ['html'])!
    return {
      headword,
      root: sourceRoot,
      head: findChildNode(sourceRoot, ['head'])!,
      body: findChildNode(sourceRoot, ['body'])!
    }
  })

  // 普通片段直接使用现有容器，保持 body > .word 等选择器的父子关系。
  const fragmentsOnly = parts.every(
    (part) => !part.root.attrs.length && !part.body.sourceCodeLocation?.startTag
  )
  const rootClass = fragmentsOnly && !markHeadwords ? htmlClass : ''
  const entryClass = fragmentsOnly
    ? `${scopeClass} ${markHeadwords ? htmlClass : bodyClass}`
    : scopeClass
  if (rootClass) addClass(root, rootClass)
  addClass(body, entryClass)
  for (const [index, part] of parts.entries()) {
    if (index > 0) {
      const separator = append(body, 'hr', [{ name: 'class', value: ENTRY_SEPARATOR_CLASS }])
      if (parts[index - 1].headword !== part.headword) {
        separator.attrs.push({ name: 'data-headword-change', value: '' })
      }
    }
    let parent = body
    if (markHeadwords) {
      parent = append(body, 'section', [
        {
          name: 'class',
          value: fragmentsOnly ? `dictol-headword ${bodyClass}` : 'dictol-headword'
        },
        { name: DICTIONARY_HEADWORD_ATTRIBUTE, value: part.headword }
      ])
    }
    if (!fragmentsOnly) {
      parent = append(parent, 'dictol-html', part.root.attrs)
      addClass(parent, htmlClass)
    }
    // 显式 head 就地保留，避免后一个 Record 的脚本提前到页面头部执行。
    const head = part.head.sourceCodeLocation?.startTag
      ? append(parent, 'dictol-head', part.head.attrs)
      : parent
    appendContent(head, part.head)
    if (!fragmentsOnly) {
      parent = append(parent, 'dictol-body', part.body.attrs)
      addClass(parent, bodyClass)
    }
    appendContent(parent, part.body)
  }
  return { document, body, rootClass, entryClass }
}
