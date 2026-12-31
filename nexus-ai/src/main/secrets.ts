import { safeStorage } from 'electron'
import path from 'node:path'
import { readJSON, writeAtomic } from './fsx'

/**
 * Chaves de API cifradas pelo sistema operacional (DPAPI no Windows). Nunca saem do processo principal.
 * Sem cifragem disponível, a chave vale só até o app fechar: nunca é gravada em texto puro.
 */
export class Secrets {
  private keys = new Map<string, string>()
  private stored: Record<string, string> = {}
  constructor(private file = '') {}

  static get secure() {
    return safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  }

  async load(dir: string) {
    this.file = path.join(dir, 'chaves.json')
    this.stored = await readJSON<Record<string, string>>(this.file, {})
    if (!Secrets.secure) return
    for (const [id, enc] of Object.entries(this.stored)) {
      try { this.keys.set(id, safeStorage.decryptString(Buffer.from(enc, 'base64'))) } catch { /* outra conta do Windows: pede a chave de novo */ }
    }
  }
  get(id: string) { return this.keys.get(id) ?? null }

  async set(id: string, key: string | null) {
    if (key) this.keys.set(id, key)
    else this.keys.delete(id)
    delete this.stored[id]
    if (key && Secrets.secure) this.stored[id] = safeStorage.encryptString(key).toString('base64')
    await writeAtomic(this.file, JSON.stringify(this.stored))
  }
}
