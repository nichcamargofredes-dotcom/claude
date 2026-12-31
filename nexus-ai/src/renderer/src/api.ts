import { INVOKE_CHANNELS, type NexusApi, type NexusEvents, type Result } from '@shared/types'

interface Bridge {
  calls: Record<string, (...a: unknown[]) => Promise<Result<unknown>>>
  attachFiles(f: File[]): Promise<Result<unknown>>
  on<K extends keyof NexusEvents>(ch: K, fn: (d: NexusEvents[K]) => void): () => void
}
declare global { interface Window { nexusBridge: Bridge } }

const unwrap = async (p: Promise<Result<unknown>>) => {
  const r = await p
  if (!r.ok) throw new Error(r.error)
  return r.value
}

export const nexus = {
  ...Object.fromEntries(INVOKE_CHANNELS.map((ch) => [ch, (...a: unknown[]) => unwrap(window.nexusBridge.calls[ch](...a))])),
  attachFiles: (f: File[]) => unwrap(window.nexusBridge.attachFiles(f))
} as unknown as NexusApi
export const on: Bridge['on'] = (ch, fn) => window.nexusBridge.on(ch, fn)
