import createWorker from './worker?nodeWorker'
import type { IndexClient } from './vault'
export type { IndexClient }

/** Fala com o índice, que roda em outra thread para a busca nunca travar o chat. */
export function openIndex(
  vault: string, folders: string[], onStatus: (s: { indexed: number; indexing: boolean }) => void, onError: (e: string) => void
): IndexClient {
  const worker = createWorker({ workerData: { vault, folders } })
  const waiting = new Map<number, { ok: (v: never) => void; no: (e: Error) => void }>()
  let seq = 0
  let closed = false
  const fail = (e: string) => {
    for (const w of waiting.values()) w.no(new Error(e))
    waiting.clear()
    if (!closed) onError(e)
  }
  worker.on('message', (m: { id?: number; value?: never; error?: string; status?: { indexed: number; indexing: boolean }; failed?: string }) => {
    if (closed) return
    if (m.status) return onStatus(m.status)
    if (m.failed) return onError(m.failed)
    const w = waiting.get(m.id!)
    waiting.delete(m.id!)
    if (m.error) w?.no(new Error(m.error))
    else w?.ok(m.value!)
  })
  worker.on('error', (e) => { fail(String((e as Error).message ?? e)); closed = true })
  const ask = <T>(op: string, ...args: unknown[]) => new Promise<T>((ok, no) => {
    if (closed) return no(new Error('Índice fechado.'))
    waiting.set(++seq, { ok, no })
    worker.postMessage({ id: seq, op, args })
  })
  return {
    search: (q, o) => ask('search', q, o),
    notes: () => ask('notes'),
    refresh: (rel) => ask<void>('refresh', rel).catch(() => {}),
    close: () => { closed = true; for (const w of waiting.values()) w.no(new Error('Índice fechado.')); waiting.clear(); void worker.terminate() }
  }
}
