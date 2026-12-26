import postcss from 'postcss'
import selectorParser from 'postcss-selector-parser'
import valueParser from 'postcss-value-parser'
import {
  markAggregateCss,
  rewriteResourceHref,
  type EntryRewriteTarget
} from './dictionary-entry-url'

const DICTIONARY_SCOPE_PREFIX = 'dictol-dictionary'

export function rewriteDictionaryCss(
  css: string,
  dictionaryId: number,
  options: { inline?: boolean; target?: EntryRewriteTarget } = {}
): string {
  const target = options.target ?? 'electron'
  try {
    const root = postcss.parse(css)

    root.walkRules((rule) => {
      if (isKeyframesRule(rule)) return
      try {
        rule.selector = rewriteSelectors(rule.selector, dictionaryId)
      } catch (error) {
        console.warn('Skipping invalid dictionary selector', {
          dictionaryId,
          selector: rule.selector,
          error
        })
        rule.remove()
      }
    })
    root.walkAtRules('import', (rule) => {
      rule.params = rewriteCssImportParams(
        rule.params,
        options.inline ? dictionaryId : undefined,
        target
      )
    })
    if (options.inline) {
      root.walkDecls((declaration) => {
        const parsed = valueParser(declaration.value)
        parsed.walk((node) => {
          if (node.type !== 'function' || node.value.toLowerCase() !== 'url') return
          const targetNode = node.nodes.find(
            (child) => child.type !== 'space' && child.type !== 'comment'
          )
          if (targetNode && (targetNode.type === 'string' || targetNode.type === 'word')) {
            targetNode.value = rewriteResourceHref(targetNode.value, dictionaryId, target)
          }
          return false
        })
        declaration.value = parsed.toString()
      })
    }

    if (target === 'web') {
      rewriteViewportHeightUnits(root)
    }

    return root.toString()
  } catch (error) {
    console.warn('Failed to scope dictionary CSS, keeping original CSS', { dictionaryId, error })
    return css
  }
}

function rewriteCssImportParams(
  params: string,
  dictionaryId: number | undefined,
  target: EntryRewriteTarget
): string {
  const parsed = valueParser(params)
  const targetNode = parsed.nodes.find((node) => node.type !== 'space' && node.type !== 'comment')
  const urlNode =
    targetNode?.type === 'function' && targetNode.value.toLowerCase() === 'url'
      ? targetNode.nodes.find((node) => node.type !== 'space' && node.type !== 'comment')
      : targetNode
  if (!urlNode || (urlNode.type !== 'string' && urlNode.type !== 'word')) return params
  if (dictionaryId !== undefined) {
    urlNode.value = rewriteResourceHref(urlNode.value, dictionaryId, target)
  }

  // Keep the original path (including relative segments and origin) intact.
  const value = urlNode.value
  const hashIndex = value.indexOf('#')
  const hash = hashIndex < 0 ? '' : value.slice(hashIndex)
  const withoutHash = hashIndex < 0 ? value : value.slice(0, hashIndex)
  const queryIndex = withoutHash.indexOf('?')
  const path = queryIndex < 0 ? withoutHash : withoutHash.slice(0, queryIndex)
  if (!path.toLowerCase().endsWith('.css')) return parsed.toString()

  const query = new URLSearchParams(queryIndex < 0 ? '' : withoutHash.slice(queryIndex + 1))
  markAggregateCss(query, target)
  urlNode.value = `${path}?${query}${hash}`
  return parsed.toString()
}

function rewriteSelectors(value: string, dictionaryId: number): string {
  const sectionClass = getDictionaryRootClass(dictionaryId)
  const bodyClass = getDictionaryBodyClass(dictionaryId)
  return selectorParser((root) => {
    root.each((selector) => {
      let hasDocumentRoot = false
      selector.walk((node) => {
        const isHtml =
          (node.type === 'tag' && node.value.toLowerCase() === 'html') ||
          (node.type === 'pseudo' && node.value.toLowerCase() === ':root')
        const isBody = node.type === 'tag' && node.value.toLowerCase() === 'body'
        if (!isHtml && !isBody) return
        hasDocumentRoot = true
        node.replaceWith(selectorParser.className({ value: isHtml ? sectionClass : bodyClass }))
      })
      if (hasDocumentRoot) {
        // Root references can occur inside :is/:not/:has. Constrain the matched
        // element as well, so alternative branches cannot escape this card.
        const boundary = selectorParser()
          .astSync(`:where(.${sectionClass}, .${sectionClass} *)`)
          .first.first.clone()
        const pseudoElement = selector.nodes.find(
          (node) =>
            node.type === 'pseudo' &&
            (node.value.startsWith('::') ||
              [':before', ':after', ':first-line', ':first-letter'].includes(node.value))
        )
        if (pseudoElement) selector.insertBefore(pseudoElement, boundary)
        else selector.append(boundary)
      } else {
        selector.prepend(selectorParser.combinator({ value: ' ' }))
        selector.prepend(selectorParser.className({ value: getDictionaryScopeClass(dictionaryId) }))
      }
    })
  }).processSync(value)
}

function isKeyframesRule(rule: postcss.Rule): boolean {
  let parent = rule.parent as postcss.Container | undefined
  while (parent) {
    if (parent.type === 'atrule' && /keyframes$/i.test((parent as postcss.AtRule).name)) return true
    parent = parent.parent as postcss.Container | undefined
  }
  return false
}

const VIEWPORT_HEIGHT_UNITS = new Set(['vh', 'svh', 'lvh', 'dvh', 'vb', 'svb', 'lvb', 'dvb'])
const VIEWPORT_MIN_UNITS = new Set(['vmin', 'svmin', 'lvmin', 'dvmin'])
const VIEWPORT_MAX_UNITS = new Set(['vmax', 'svmax', 'lvmax', 'dvmax'])
const HAS_VIEWPORT_HEIGHT_UNIT_RE = /(?:^|[^a-z])(?:[sdl]?v(?:h|b|min|max))\b/i

export function rewriteInlineStyleAttribute(styleText: string): string {
  if (!HAS_VIEWPORT_HEIGHT_UNIT_RE.test(styleText)) return styleText
  try {
    const root = postcss.parse(styleText)
    rewriteViewportHeightUnits(root)
    return root.toString()
  } catch {
    return styleText
  }
}

function rewriteViewportHeightUnits(root: postcss.Root): void {
  root.walkDecls((declaration) => {
    const rewritten = rewriteViewportHeightUnitsInValue(declaration.value)
    if (rewritten !== declaration.value) {
      declaration.value = rewritten
    }
  })
}

function rewriteViewportHeightUnitsInValue(value: string): string {
  if (!HAS_VIEWPORT_HEIGHT_UNIT_RE.test(value)) return value
  let changed = false
  const parsed = valueParser(value)
  parsed.walk((node) => {
    if (node.type === 'function' && node.value.toLowerCase() === 'url') {
      return false
    }
    if (node.type !== 'word') return
    const parsedUnit = valueParser.unit(node.value)
    if (!parsedUnit) return
    const unit = parsedUnit.unit.toLowerCase()
    if (VIEWPORT_HEIGHT_UNITS.has(unit)) {
      node.value = `calc(${parsedUnit.number} * var(--dictol-vh, 8px))`
      changed = true
    } else if (VIEWPORT_MIN_UNITS.has(unit)) {
      node.value = `min(calc(${parsedUnit.number} * 1vw), calc(${parsedUnit.number} * var(--dictol-vh, 8px)))`
      changed = true
    } else if (VIEWPORT_MAX_UNITS.has(unit)) {
      node.value = `max(calc(${parsedUnit.number} * 1vw), calc(${parsedUnit.number} * var(--dictol-vh, 8px)))`
      changed = true
    }
    return
  })
  return changed ? parsed.toString() : value
}

export function getDictionaryRootClass(dictionaryId: number): string {
  return `dictol-dictionary-section-${dictionaryId}`
}

export function getDictionaryBodyClass(dictionaryId: number): string {
  return `dictol-body-${dictionaryId}`
}

export function getDictionaryScopeClass(dictionaryId: number): string {
  return `${DICTIONARY_SCOPE_PREFIX}-${dictionaryId}`
}
