import { contextBridge, ipcRenderer } from 'electron'
import { installMouseNavigationGuard } from './mouse-navigation'
import { createTtsPlayback } from './tts'

installMouseNavigationGuard((direction) => {
  ipcRenderer.send('selection-explanation:mouse-navigate', direction)
})

contextBridge.exposeInMainWorld(
  'dictolEntry',
  Object.freeze({
    tts: createTtsPlayback(),
    lookupWord: (word: string): void => ipcRenderer.send('selection-explanation:lookup-word', word),
    copyText: (text: string): Promise<void> =>
      ipcRenderer.invoke('selection-explanation:copy-text', text),
    openNote: (text: string): void => ipcRenderer.send('selection-explanation:create-note', text)
  })
)
