import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import type {
  DictionaryEntryGroup,
  DictionarySearchGroup,
  DictionarySearchResult
} from '../db-service'
import type {
  DictionarySearchScopeChange,
  DictionarySearchScopeSource
} from '../../shared/dictionary-search-scope'
import { DictionaryIndexInitializationError } from '../dictionary-index-manager'
import { BaseController } from './base-controller'

export class DictionaryEntryController extends BaseController {
  private readonly activeSearches = new Map<string, AbortController>()

  override mount(): void {
    ipcMain.handle('dictionary-entries:search', this.search)
    ipcMain.on('dictionary-entries:cancel-search', this.cancelSearch)
    ipcMain.handle('dictionary-entries:lookup', this.lookup)
    ipcMain.handle('dictionary-entries:list-groups', this.listGroups)
    ipcMain.handle('dictionary-search-scope:get', this.getSearchScope)
    ipcMain.handle('dictionary-search-scope:set', this.setSearchScope)
    this.runtime.dictionarySearchScope.subscribe(({ groupId, source }) => {
      const change: DictionarySearchScopeChange = {
        groupId: serializeGroupId(groupId),
        source
      }
      this.runtime.mainWindow?.webContents.send('dictionary-search-scope:changed', change)
      this.runtime.windowManager.searchPopoverView?.send('dictionary-search-scope:changed', change)
    })
  }

  search = async (
    event: IpcMainInvokeEvent,
    prefix: string,
    limit?: number,
    groupId?: string | null,
    requestId?: string
  ): Promise<DictionarySearchResult[]> => {
    const normalizedRequestId = parseRequestId(requestId)
    const searchKey =
      normalizedRequestId === undefined ? undefined : `${event.sender.id}:${normalizedRequestId}`
    let controller: AbortController | undefined
    if (searchKey !== undefined) {
      this.activeSearches.get(searchKey)?.abort()
      controller = new AbortController()
      this.activeSearches.set(searchKey, controller)
    }
    try {
      return await this.db.searchDictionaryEntries(
        prefix,
        limit,
        parseGroupId(groupId),
        (unavailable) => {
          this.runtime.notifyUnavailableDictionaries(unavailable)
        },
        controller?.signal
      )
    } finally {
      if (searchKey !== undefined && this.activeSearches.get(searchKey) === controller) {
        this.activeSearches.delete(searchKey)
      }
    }
  }

  cancelSearch = (event: Electron.IpcMainEvent, requestId: unknown): void => {
    if (typeof requestId !== 'string' || requestId.length === 0 || requestId.length > 128) return
    const searchKey = `${event.sender.id}:${requestId}`
    const controller = this.activeSearches.get(searchKey)
    if (!controller) return
    controller.abort()
    this.activeSearches.delete(searchKey)
  }

  lookup = async (
    _event: IpcMainInvokeEvent,
    term: string,
    groupId?: string | null
  ): Promise<DictionaryEntryGroup | null> => {
    const startedAt = performance.now()
    let notifiedUnavailable = false
    try {
      const group = await this.db.lookupDictionaryEntryGroup(
        term,
        parseGroupId(groupId),
        (unavailable) => {
          notifiedUnavailable = true
          this.runtime.notifyUnavailableDictionaries(unavailable)
        }
      )
      console.debug('[DictionaryLookup] main window', {
        term,
        takeMs: performance.now() - startedAt,
        matched: Boolean(group)
      })
      return group
    } catch (error) {
      console.debug('[DictionaryLookup] main window', {
        term,
        takeMs: performance.now() - startedAt,
        matched: false,
        failed: true
      })
      if (!notifiedUnavailable && error instanceof DictionaryIndexInitializationError) {
        this.runtime.mainWindow?.webContents.send('notification:toast', {
          type: 'error',
          message: error.message
        })
      }
      throw error
    }
  }

  listGroups = async (): Promise<DictionarySearchGroup[]> => this.db.listDictionarySearchGroups()

  getSearchScope = (event: IpcMainInvokeEvent): string | null => {
    if (!this.acceptsScopeSender(event.sender.id)) return null
    return serializeGroupId(this.runtime.dictionarySearchScope.get())
  }

  setSearchScope = (
    event: IpcMainInvokeEvent,
    groupId: string | null,
    source: DictionarySearchScopeSource
  ): string | null => {
    if (!this.acceptsScopeSender(event.sender.id)) return null
    if (groupId !== null && typeof groupId !== 'string') throw new Error('无效的词典组 ID')
    if (source !== 'search-panel' && source !== 'search-popover') {
      throw new Error('无效的词典组变更来源')
    }
    this.runtime.dictionarySearchScope.set(parseGroupId(groupId), source)
    return serializeGroupId(this.runtime.dictionarySearchScope.get())
  }

  private acceptsScopeSender(senderId: number): boolean {
    if (senderId === this.runtime.mainWindow?.webContents.id) return true
    return Boolean(this.runtime.windowManager.searchPopoverView?.acceptsSender(senderId))
  }
}

function serializeGroupId(groupId: number | undefined): string | null {
  return groupId === undefined ? null : String(groupId)
}

function parseRequestId(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    throw new Error('无效的搜索请求 ID')
  }
  return value
}

function parseGroupId(value: string | null | undefined): number | undefined {
  if (value === undefined || value === null) return undefined
  if (!/^\d+$/.test(value)) throw new Error('无效的词典组 ID')
  const groupId = Number(value)
  if (!Number.isSafeInteger(groupId) || groupId <= 0) throw new Error('无效的词典组 ID')
  return groupId
}
