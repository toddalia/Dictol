import { parentPort } from 'node:worker_threads'
import { HunspellLexicon, readHunspellSource, type HunspellSource } from './hunspell-engine'
import type { HunspellRequest, HunspellResponse, HunspellResult } from './hunspell-worker-protocol'

type OpenLexicon = { source: HunspellSource; engine: HunspellLexicon }

const lexicons = new Map<string, Promise<OpenLexicon>>()
const reportedFailures = new Set<string>()

function openLexicon(path: string, refresh = false): Promise<OpenLexicon> {
  const existing = lexicons.get(path)
  if (existing && !refresh) return existing
  const opening = readHunspellSource(path).then((source) => ({
    source,
    engine: new HunspellLexicon(source)
  }))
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

async function run(request: HunspellRequest): Promise<HunspellResult> {
  if (request.action === 'open') {
    const { source } = await openLexicon(request.path, true)
    return { action: 'open', path: source.path, name: source.name }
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
