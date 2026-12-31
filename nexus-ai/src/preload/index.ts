import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { EVENT_CHANNELS, INVOKE_CHANNELS, type NexusEvents, type Result } from '@shared/types'

const call = async (ch: string, ...args: unknown[]) => {
  const r = (await ipcRenderer.invoke(ch, ...args)) as Result<unknown>
  // O erro volta como dado: exceções perdem a mensagem ao atravessar a ponte isolada.
  return r
}

contextBridge.exposeInMainWorld('nexusBridge', {
  calls: Object.fromEntries(INVOKE_CHANNELS.map((ch) => [ch, (...args: unknown[]) => call(ch, ...args)])),
  attachFiles: (files: File[]) => call('attachPaths', files.map((f) => webUtils.getPathForFile(f)).filter(Boolean)),
  on: <K extends keyof NexusEvents>(ch: K, fn: (d: NexusEvents[K]) => void) => {
    if (!(EVENT_CHANNELS as readonly string[]).includes(ch)) return () => {}
    const h = (_e: unknown, d: NexusEvents[K]) => fn(d)
    ipcRenderer.on(ch, h)
    return () => ipcRenderer.removeListener(ch, h)
  }
})
