import { serve, type ServerType } from '@hono/node-server'
import { randomUUID } from 'node:crypto'
import { parentPort, workerData } from 'node:worker_threads'

import type { ResolveBaseForms } from './lookup-dictionary-headwords'
import {
  createWebDictionaryApp,
  type WebDictionaryAppHandle,
  type WebServerRuntimeConfig
} from './web-server-app'

const HUNSPELL_LOOKUP_TIMEOUT_MS = 5000

export type WebServerWorkerData = {
  host: string
  port: number
  databasePath: string
  indexRoot: string
  resourceCacheRoot: string
  resourcesRoot: string
  rendererRoot: string
  devRendererUrl?: string
  initialConfig: WebServerRuntimeConfig
}

export type WebServerWorkerCommand =
  | { type: 'update-config'; config: WebServerRuntimeConfig }
  | { type: 'release-dictionary'; requestId: string; dictionaryId: number }
  | { type: 'suspend-dictionary'; requestId: string; dictionaryId: number }
  | { type: 'resume-dictionary'; requestId: string; dictionaryId: number }
  | { type: 'hunspell-lookup-result'; requestId: string; forms: string[] }
  | { type: 'stop'; requestId: string }

export type WebServerWorkerEvent =
  | { type: 'started'; host: string; port: number }
  | { type: 'ack'; requestId: string }
  | { type: 'hunspell-lookup'; requestId: string; word: string }
  | { type: 'stopped'; requestId?: string }
  | { type: 'error'; message: string; code?: string }

const input = workerData as WebServerWorkerData
let appHandle: WebDictionaryAppHandle | null = null
let httpServer: ServerType | null = null
let stopping = false
const pendingHunspellLookups = new Map<string, (forms: string[]) => void>()

const resolveBaseForms: ResolveBaseForms = (word) => {
  if (stopping || !parentPort) return Promise.resolve([])
  const requestId = randomUUID()
  return new Promise<string[]>((resolve) => {
    const settle = (forms: string[]): void => {
      clearTimeout(timer)
      pendingHunspellLookups.delete(requestId)
      resolve(forms)
    }
    const timer = setTimeout(() => {
      settle([])
    }, HUNSPELL_LOOKUP_TIMEOUT_MS)

    pendingHunspellLookups.set(requestId, settle)
    try {
      parentPort!.postMessage({
        type: 'hunspell-lookup',
        requestId,
        word
      } satisfies WebServerWorkerEvent)
    } catch {
      settle([])
    }
  })
}

async function start(): Promise<void> {
  appHandle = createWebDictionaryApp({
    databasePath: input.databasePath,
    indexRoot: input.indexRoot,
    resourceCacheRoot: input.resourceCacheRoot,
    resourcesRoot: input.resourcesRoot,
    rendererRoot: input.rendererRoot,
    devRendererUrl: input.devRendererUrl,
    initialConfig: input.initialConfig,
    resolveBaseForms
  })

  await new Promise<void>((resolveReady, rejectReady) => {
    let settled = false
    const server = serve(
      {
        fetch: appHandle!.app.fetch,
        hostname: input.host,
        port: input.port
      },
      (info) => {
        if (settled) return
        settled = true
        httpServer = server
        parentPort?.postMessage({
          type: 'started',
          host: input.host,
          port: info.port
        } satisfies WebServerWorkerEvent)
        resolveReady()
      }
    )

    server.on('error', (error: NodeJS.ErrnoException) => {
      if (!settled) {
        settled = true
        rejectReady(error)
        return
      }
      parentPort?.postMessage({
        type: 'error',
        message: formatServerError(error, input.port),
        code: error.code
      } satisfies WebServerWorkerEvent)
    })
  })
}

async function shutdown(requestId?: string): Promise<void> {
  if (stopping) return
  stopping = true
  for (const settle of [...pendingHunspellLookups.values()]) settle([])
  pendingHunspellLookups.clear()

  try {
    if (httpServer) {
      const server = httpServer
      httpServer = null
      if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') {
        server.closeAllConnections()
      }
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose())
      })
    }
    if (appHandle) {
      const handle = appHandle
      appHandle = null
      await handle.dispose()
    }
  } finally {
    parentPort?.postMessage({ type: 'stopped', requestId } satisfies WebServerWorkerEvent)
    parentPort?.close()
  }
}

parentPort?.on('message', (message: WebServerWorkerCommand) => {
  if (message.type === 'update-config') {
    appHandle?.updateConfig(message.config)
    return
  }

  if (message.type === 'release-dictionary') {
    void (appHandle ? appHandle.releaseDictionary(message.dictionaryId) : Promise.resolve())
      .catch((error) => console.warn('[WebServerWorker] release dictionary failed', error))
      .finally(() => {
        parentPort?.postMessage({
          type: 'ack',
          requestId: message.requestId
        } satisfies WebServerWorkerEvent)
      })
    return
  }

  if (message.type === 'suspend-dictionary') {
    void (appHandle ? appHandle.suspendDictionary(message.dictionaryId) : Promise.resolve())
      .catch((error) => console.warn('[WebServerWorker] suspend dictionary failed', error))
      .finally(() => {
        parentPort?.postMessage({
          type: 'ack',
          requestId: message.requestId
        } satisfies WebServerWorkerEvent)
      })
    return
  }

  if (message.type === 'resume-dictionary') {
    void (appHandle ? appHandle.resumeDictionary(message.dictionaryId) : Promise.resolve())
      .catch((error) => console.warn('[WebServerWorker] resume dictionary failed', error))
      .finally(() => {
        parentPort?.postMessage({
          type: 'ack',
          requestId: message.requestId
        } satisfies WebServerWorkerEvent)
      })
    return
  }

  if (message.type === 'hunspell-lookup-result') {
    pendingHunspellLookups.get(message.requestId)?.(message.forms)
    return
  }

  if (message.type === 'stop') {
    void shutdown(message.requestId)
  }
})

// web 服务启动入口
void start().catch(async (error: unknown) => {
  const err = error as NodeJS.ErrnoException
  if (appHandle) {
    await appHandle.dispose().catch(() => undefined)
    appHandle = null
  }
  parentPort?.postMessage({
    type: 'error',
    message: formatServerError(err, input.port),
    code: err?.code
  } satisfies WebServerWorkerEvent)
  parentPort?.close()
})

function formatServerError(error: NodeJS.ErrnoException, port: number): string {
  if (error?.code === 'EADDRINUSE') {
    return `端口 ${port} 已被占用，请更换端口后重试。`
  }
  if (error?.code === 'EACCES') {
    return `没有权限监听端口 ${port}，请尝试 1024 以上端口。`
  }
  return error instanceof Error ? error.message : String(error)
}
