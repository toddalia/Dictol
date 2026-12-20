import { stat } from 'node:fs/promises'
import { parentPort } from 'node:worker_threads'
import { HunspellLexicon, readHunspellSource, type HunspellSource } from './hunspell-engine'
import type { HunspellRequest, HunspellResponse, HunspellResult } from './hunspell-worker-protocol'

type OpenLexicon = { source: HunspellSource; engine: HunspellLexicon; fingerprint: string }

const lexicons = new Map<string, Promise<OpenLexicon>>()
const reportedFailures = new Set<string>()

// 规则文件的大小与修改时间。用于判断已加载的规则是否需要重新读取。
async function readFingerprint(source: HunspellSource): Promise<string> {
  const files = [
    source.path,
    ...source.members.flatMap(({ affPath, dicPath }) => [affPath, dicPath])
  ]
  const stats = await Promise.all(files.map((file) => stat(file)))
  return stats.map(({ size, mtimeMs }) => `${size}:${mtimeMs}`).join('|')
}

function openLexicon(path: string, refresh = false): Promise<OpenLexicon> {
  const existing = lexicons.get(path)
  if (existing && !refresh) return existing
  const opening = readHunspellSource(path).then(async (source) => {
    const fingerprint = await readFingerprint(source)
    return { source, engine: new HunspellLexicon(source), fingerprint }
  })
  lexicons.set(path, opening)
  void opening.then(
    ({ source }) => {
      reportedFailures.delete(path)
      if (source.path !== path && lexicons.get(path) === opening) {
        lexicons.delete(path)
        lexicons.set(source.path, opening)
      }
    },
    (error: unknown) => {
      if (lexicons.get(path) === opening) lexicons.delete(path)
      if (!reportedFailures.has(path)) {
        reportedFailures.add(path)
        console.warn('Unable to load a Hunspell dictionary', error)
      }
    }
  )
  return opening
}

// 复用已加载的规则。文件缺失或被修改时重新读取，并把加载错误交给调用方。
async function checkLexicon(path: string): Promise<void> {
  const loaded = await lexicons.get(path)?.catch(() => undefined)
  if (loaded) {
    const current = await readFingerprint(loaded.source).catch(() => undefined)
    if (current === loaded.fingerprint) return
  }
  await openLexicon(path, true)
}

async function run(request: HunspellRequest): Promise<HunspellResult> {
  if (request.action === 'open') {
    const { source } = await openLexicon(request.path, true)
    return { action: 'open', path: source.path, name: source.name }
  }
  if (request.action === 'check') {
    await checkLexicon(request.path)
    return { action: 'check' }
  }
  if (request.action === 'forget') {
    lexicons.delete(request.path)
    reportedFailures.delete(request.path)
    return { action: 'forget' }
  }

  const sources = await Promise.allSettled(request.paths.map((path) => openLexicon(path)))
  const engines = sources.flatMap((source) =>
    source.status === 'fulfilled' ? [source.value.engine] : []
  )
  return { action: 'lookup', forms: HunspellLexicon.lookup(request.word, engines) }
}

parentPort?.on('message', async (request: HunspellRequest) => {
  let response: HunspellResponse
  try {
    response = { id: request.id, result: await run(request) }
  } catch (error) {
    response = { id: request.id, error: error instanceof Error ? error.message : String(error) }
  }
  parentPort?.postMessage(response)
})
