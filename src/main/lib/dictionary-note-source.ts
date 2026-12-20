import type { Point, WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import type { WebContentsViewManager } from '../web-contents-view-manager'

const PAGE_HEADER = 'x-dictol-note-page'
export type DictionaryNotePageSource = { url: string; words: Map<number, string[]> }
const pending = new Map<string, DictionaryNotePageSource>()
const pages = new WeakMap<WebContents, DictionaryNotePageSource>()

// 同一 URL 可以同时出现在主窗口和划词窗口。仅在本次导航期间接受协议层返回的来源。
export async function loadDictionaryNotePage(
  view: WebContentsViewManager,
  url: string
): Promise<void> {
  const id = randomUUID()
  const page: DictionaryNotePageSource = { url: url.split('#')[0], words: new Map() }
  const contents = view.webContents
  const previous = pages.get(contents)
  // 仅切换锚点时 Chromium 复用文档，不会再次调用协议处理器。
  const reuseDocument = (_event: Electron.Event, target: string, mainFrame: boolean): void => {
    if (mainFrame && target === url && previous?.url === page.url && pending.has(id)) {
      page.words = previous.words
    }
  }
  contents.on('did-navigate-in-page', reuseDocument)
  pages.set(contents, page)
  pending.set(id, page)
  try {
    await view.loadURL(url, { extraHeaders: `${PAGE_HEADER}: ${id}\n` })
  } catch (error) {
    if (pages.get(contents) === page) pages.delete(contents)
    throw error
  } finally {
    contents.off('did-navigate-in-page', reuseDocument)
    pending.delete(id)
  }
}

export function registerDictionaryNoteRecords(
  request: Request,
  entries: readonly { dictionaryId: number; records: readonly { headword: string }[] }[]
): void {
  const id = request.headers.get(PAGE_HEADER)
  if (!id) return
  const page = pending.get(id)
  if (!page || request.url.split('#')[0] !== page.url) return
  pending.delete(id)
  for (const { dictionaryId, records } of entries) {
    page.words.set(
      dictionaryId,
      records.map(({ headword }) => headword)
    )
  }
}

export function currentNotePage(
  view: WebContentsViewManager
): DictionaryNotePageSource | undefined {
  if (view.isDestroyed || !view.isVisible) return
  const page = pages.get(view.webContents)
  return page && page.url === view.getURL().split('#')[0] ? page : undefined
}

export const DICTIONARY_HEADWORD_ATTRIBUTE = 'data-dictol-headword'

export function dictionaryNoteTerms(query: string, headword: string): string[] {
  return query === headword ? [query] : [query, headword]
}

export async function readDictionaryNoteLocation(
  view: WebContentsViewManager,
  dictionaryId?: number,
  point?: Point
): Promise<{ dictionaryId: number; headword: string } | undefined> {
  const page = currentNotePage(view)
  if (!page) return
  const target = point
    ? `document.elementFromPoint(${JSON.stringify(point.x)}, ${JSON.stringify(point.y)})`
    : 'window.getSelection()?.anchorNode'
  const aggregateDictionary = 'body > #dictol-concatenated-entry > .dictol-dictionary-section'
  const container =
    dictionaryId === undefined
      ? `element?.closest('${aggregateDictionary} > .dictol-dictionary-entry')`
      : 'document.body'
  const location: unknown = await view.webContents.executeJavaScript(
    `(() => {
      const node = ${target}
      const element = node instanceof Element ? node : node?.parentElement
      const container = ${container}
      if (!container || !element || !container.contains(element)) return
      if (container !== document.body && container.dataset.dictionaryId !== container.parentElement.dataset.dictionaryId) return
      const sections = container.querySelectorAll(':scope > section.dictol-headword')
      const single = container === document.body && container.hasAttribute('${DICTIONARY_HEADWORD_ATTRIBUTE}')
      const index = single ? 0 : Array.from(sections).findIndex(section => section.contains(element))
      const record = single ? container : sections[index]
      return [container.dataset.dictionaryId, index, record?.getAttribute('${DICTIONARY_HEADWORD_ATTRIBUTE}')]
    })()`
  )
  if (currentNotePage(view) !== page || !Array.isArray(location)) return
  const [rawId, index, word] = location
  if (dictionaryId === undefined && (typeof rawId !== 'string' || !/^[1-9]\d*$/.test(rawId))) return
  const id = dictionaryId ?? Number(rawId)
  if (!Number.isSafeInteger(index) || typeof word !== 'string' || !word.trim() || word.length > 200)
    return
  const headword = page.words.get(id)?.[index]
  if (headword !== word) return
  return { dictionaryId: id, headword }
}
