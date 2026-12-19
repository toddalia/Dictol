import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { isAbsolute } from 'node:path'
import { MAX_HUNSPELL_PATH_LENGTH, type HunspellSourceSetting } from '../../shared/hunspell'
import { BaseController } from './base-controller'

export class HunspellController extends BaseController {
  override mount(): void {
    ipcMain.handle('hunspell:list', this.list)
    ipcMain.handle('hunspell:import', this.importSource)
    ipcMain.handle('hunspell:set-enabled', this.setEnabled)
    ipcMain.handle('hunspell:remove', this.remove)
  }

  private list = (event: IpcMainInvokeEvent): Promise<HunspellSourceSetting[]> => {
    this.requireMainWindow(event)
    return this.runtime.hunspell.list()
  }

  private importSource = async (
    event: IpcMainInvokeEvent
  ): Promise<HunspellSourceSetting | null> => {
    const window = this.requireMainWindow(event)
    const selection = await dialog.showOpenDialog(window, {
      title: '选择 Hunspell 规则',
      properties: ['openFile'],
      filters: [{ name: 'Hunspell 规则 (.aff, .bundle.json)', extensions: ['aff', 'json'] }]
    })
    if (selection.canceled || !selection.filePaths[0]) return null
    return this.runtime.hunspell.add(requireRulePath(selection.filePaths[0]))
  }

  private setEnabled = async (
    event: IpcMainInvokeEvent,
    path: unknown,
    enabled: unknown
  ): Promise<void> => {
    this.requireMainWindow(event)
    if (typeof enabled !== 'boolean') throw new Error('无效的 Hunspell 启用状态')
    await this.runtime.hunspell.setEnabled(requireRulePath(path), enabled)
  }

  private remove = (event: IpcMainInvokeEvent, path: unknown): void => {
    this.requireMainWindow(event)
    this.runtime.hunspell.remove(requireRulePath(path))
  }

  private requireMainWindow(event: IpcMainInvokeEvent): BrowserWindow {
    const window = this.runtime.mainWindow
    if (!window || window.webContents.id !== event.sender.id) {
      throw new Error('仅在 Dictol 主窗口中可以管理 Hunspell 规则')
    }
    return window
  }
}

function requireRulePath(path: unknown): string {
  if (
    typeof path !== 'string' ||
    path.length > MAX_HUNSPELL_PATH_LENGTH ||
    path.includes('\0') ||
    !isAbsolute(path) ||
    !/(?:\.aff|\.bundle\.json)$/i.test(path)
  ) {
    throw new Error('请选择 Hunspell 的 .aff 或 .bundle.json 文件')
  }
  return path
}
