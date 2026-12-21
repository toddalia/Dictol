import { app, BrowserWindow } from 'electron'
import type { NativeSelectionPanel } from './native-selection-panel'

/** Apply ordinary Electron-window behavior to floating BrowserWindow surfaces. */
export function applySelectionWindowBehavior(window: BrowserWindow): void {
  window.setAlwaysOnTop(true, 'screen-saver')
}

/**
 * Show a selection surface without activating Dictol or focusing its main window.
 *
 * Native selection panels and Electron's non-activating explanation panel can
 * be shown without activating Dictol. Other platforms use Electron's normal
 * inactive presentation.
 */
export function showSelectionWindowInactive(
  window: BrowserWindow | NativeSelectionPanel,
  options: { mainWindowToKeepHidden?: BrowserWindow } = {}
): void {
  if (window.isDestroyed()) return
  window.showInactive()

  // avoid unhiding the application after Cmd+H.
  const appWasHidden = process.platform === 'darwin' && app.isHidden()
  const mainWindow = options.mainWindowToKeepHidden
  if (appWasHidden && mainWindow && !mainWindow.isDestroyed()) mainWindow.hide()
  
  if (window instanceof BrowserWindow) window.moveTop()
}
