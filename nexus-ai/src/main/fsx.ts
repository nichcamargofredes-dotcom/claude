import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES'])

/** O arquivo mudou entre a leitura e a gravação. */
export class ChangedMeanwhile extends Error {}

/**
 * Gravação atômica: ou o arquivo inteiro é trocado, ou nada muda.
 * No Windows, antivírus, OneDrive e o próprio Obsidian podem segurar o arquivo por instantes; por isso as novas tentativas.
 */
export async function writeAtomic(file: string, data: string | Buffer, expectMtime?: number | null): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = path.join(path.dirname(file), `.nexus-${randomBytes(5).toString('hex')}.tmp`)
  try {
    await fs.writeFile(tmp, data)
    for (let i = 0; ; i++) {
      if (expectMtime !== undefined) {
        const now = await fs.stat(file).then((s) => s.mtimeMs, () => null)
        if (now !== expectMtime) throw new ChangedMeanwhile()
      }
      try { return await fs.rename(tmp, file) } catch (e) {
        if (i >= 6 || !BUSY.has((e as NodeJS.ErrnoException).code ?? '')) throw e
        await sleep(60 * 2 ** i)
      }
    }
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => {})
  }
}

export async function readJSON<T>(file: string, fallback: T): Promise<T> {
  let raw: string
  try { raw = await fs.readFile(file, 'utf8') } catch { return fallback }
  try { return JSON.parse(raw) as T } catch {
    // Guarda o arquivo danificado em vez de perdê-lo na próxima gravação.
    await fs.rename(file, `${file}.danificado-${Date.now()}`).catch(() => {})
    return fallback
  }
}
