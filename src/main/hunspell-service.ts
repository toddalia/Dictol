import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { isHunspellQuery, type HunspellSourceSetting } from '../shared/hunspell'
import type { AppConfigStore } from './app-config'
import type { HunspellResponse, HunspellResult, HunspellWork } from './hunspell-worker-protocol'

export class HunspellService {
  private worker: Worker | undefined
  private sequence = 0
  private disposed = false
  private reportedLookupFailure = false
  private enabledPaths?: string[]
  private readonly pending = new Map<
    number,
    { resolve: (result: HunspellResult) => void; reject: (error: Error) => void }
  >()

  constructor(
    private readonly config: Pick<AppConfigStore, 'load' | 'save'>,
    private readonly workerPath = join(__dirname, 'hunspell-worker.js')
  ) {}

  async list(): Promise<HunspellSourceSetting[]> {
    const sources = this.config.load().hunspell
    return Promise.all(
      sources.map(async (source) => {
        if (!source.enabled) return source
        try {
          await this.request({ action: 'check', path: source.path })
          return source
        } catch (error) {
          return { ...source, loadError: error instanceof Error ? error.message : String(error) }
        }
      })
    )
  }

  async add(path: string): Promise<HunspellSourceSetting> {
    const result = await this.request({ action: 'open', path })
    if (result.action !== 'open') throw new Error('无法载入 Hunspell 规则')
    const entry = { path: result.path, name: result.name, enabled: true }
    const config = this.config.load()
    const sources = config.hunspell
    this.config.save({
      ...config,
      hunspell: sources.some((source) => source.path === entry.path)
        ? sources.map((source) => (source.path === entry.path ? entry : source))
        : [...sources, entry]
    })
    this.enabledPaths = undefined
    this.reportedLookupFailure = false
    return entry
  }

  async setEnabled(path: string, enabled: boolean): Promise<void> {
    if (enabled) {
      if (!this.config.load().hunspell.some((source) => source.path === path))
        throw new Error('Hunspell 规则不存在')
      await this.request({ action: 'open', path })
      this.reportedLookupFailure = false
    }
    const config = this.config.load()
    if (!config.hunspell.some((source) => source.path === path))
      throw new Error('Hunspell 规则不存在')
    this.config.save({
      ...config,
      hunspell: config.hunspell.map((source) =>
        source.path === path ? { ...source, enabled } : source
      )
    })
    this.enabledPaths = undefined
    if (!enabled) this.forget(path)
  }

  remove(path: string): void {
    const config = this.config.load()
    this.config.save({
      ...config,
      hunspell: config.hunspell.filter((source) => source.path !== path)
    })
    this.enabledPaths = undefined
    this.forget(path)
  }

  getBaseForms = async (word: string): Promise<string[]> => {
    if (this.disposed || !isHunspellQuery(word)) return []
    this.enabledPaths ??= this.config
      .load()
      .hunspell.filter((source) => source.enabled)
      .map((source) => source.path)
    if (this.enabledPaths.length === 0) return []
    try {
      const result = await this.request({ action: 'lookup', paths: this.enabledPaths, word })
      return result.action === 'lookup' ? result.forms : []
    } catch (error) {
      if (!this.reportedLookupFailure && !this.disposed) {
        console.warn('Hunspell lookup is unavailable', error)
        this.reportedLookupFailure = true
      }
      return []
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.worker) this.stop(this.worker, new Error('Hunspell 词形服务已关闭'))
  }

  private forget(path: string): void {
    if (this.worker) void this.request({ action: 'forget', path }).catch(() => {})
  }

  private request(work: HunspellWork): Promise<HunspellResult> {
    if (this.disposed) return Promise.reject(new Error('Hunspell 词形服务已关闭'))
    const worker = this.worker ?? this.start()
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      worker.ref()
      worker.postMessage({ ...work, id })
    })
  }

  private start(): Worker {
    const worker = new Worker(this.workerPath)
    this.worker = worker
    worker.on('message', (response: HunspellResponse) => {
      const request = this.pending.get(response.id)
      if (!request) return
      this.pending.delete(response.id)
      if ('error' in response) request.reject(new Error(response.error))
      else request.resolve(response.result)
      if (this.pending.size === 0) worker.unref()
    })
    worker.on('error', (error) => this.stop(worker, error))
    worker.on('exit', () => this.stop(worker, new Error('Hunspell 词形工作线程已退出')))
    return worker
  }

  private stop(worker: Worker, error: Error): void {
    if (this.worker !== worker) return
    this.worker = undefined
    for (const request of this.pending.values()) request.reject(error)
    this.pending.clear()
    void worker.terminate()
  }
}
