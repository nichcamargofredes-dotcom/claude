import { parentPort, workerData } from 'node:worker_threads'
import { Indexer } from './indexer'

const port = parentPort!
const ix = new Indexer(workerData.vault, workerData.folders, (s) => port.postMessage({ status: s }))
const ready = ix.start().catch((e) => port.postMessage({ failed: String(e) }))

port.on('message', async (m: { id: number; op: 'search' | 'notes' | 'refresh'; args: never[] }) => {
  try {
    if (m.op === 'notes') await ready
    const value = await (ix[m.op] as (...a: never[]) => unknown)(...m.args)
    port.postMessage({ id: m.id, value })
  } catch (e) { port.postMessage({ id: m.id, error: String(e) }) }
})
