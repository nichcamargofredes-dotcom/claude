import { type FSWatcher, promises as fs, watch } from 'node:fs'
import path from 'node:path'
import { ROOT, readable } from './guard'
import { readFront } from './notes'
import { type Hit, SearchIndex } from './search'

const TEXT = /\.(md|txt|csv)$/i
const MAX_BYTES = 1_000_000

export interface NoteId { id: string; type: string; path: string }
export type SearchOptions = Parameters<SearchIndex['search']>[1]

/** Mantém o índice em memória e acompanha as mudanças feitas no Obsidian. Roda em uma thread própria. */
export class Indexer {
  private index = new SearchIndex()
  private ids = new Map<string, NoteId>()
  private watcher: FSWatcher | null = null
  private timers = new Map<string, NodeJS.Timeout>()
  private closed = false

  constructor(private vault: string, private folders: string[], private notify: (s: { indexed: number; indexing: boolean }) => void) {}

  async start() {
    this.notify({ indexed: 0, indexing: true })
    this.watch()
    await this.walk('')
    if (!this.closed) this.notify({ indexed: this.index.size, indexing: false })
  }

  private watch() {
    try {
      this.watcher = watch(this.vault, { recursive: true }, (_e, file) => {
        if (!file) return
        const rel = file.toString().split(path.sep).join('/')
        clearTimeout(this.timers.get(rel))
        this.timers.set(rel, setTimeout(() => {
          this.timers.delete(rel)
          void this.refresh(rel).then(() => { if (!this.closed) this.notify({ indexed: this.index.size, indexing: false }) })
        }, 400))
      })
      this.watcher.on('error', () => { this.watcher?.close(); this.watcher = null })
    } catch { /* sem observação: refresh explícito e reindexação ao abrir continuam funcionando */ }
  }

  private async walk(rel: string) {
    const entries = await fs.readdir(path.join(this.vault, rel), { withFileTypes: true }).catch(() => [])
    for (const e of entries) {
      if (this.closed) return
      const child = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (!e.name.startsWith('.') && readable(`${child}/x`, this.folders)) await this.walk(child)
      } else if (e.isFile()) await this.load(child)
    }
  }

  private async load(rel: string) {
    if (!TEXT.test(rel) || !readable(rel, this.folders)) return
    try {
      const abs = path.join(this.vault, rel)
      const st = await fs.lstat(abs)
      if (!st.isFile() || st.size > MAX_BYTES) return
      const note = await fs.readFile(abs, 'utf8')
      this.index.put(rel, note, st.mtimeMs)
      this.ids.delete(rel)
      if (rel.startsWith(`${ROOT}/`)) {
        const f = readFront(note)
        if (f['nexus-id']) this.ids.set(rel, { id: f['nexus-id'], type: f['nexus-tipo'] ?? '', path: rel })
      }
    } catch { this.drop(rel) }
  }

  private drop(rel: string) {
    for (const p of this.index.paths()) if (p === rel || p.startsWith(`${rel}/`)) { this.index.remove(p); this.ids.delete(p) }
  }

  async refresh(rel: string) {
    const st = await fs.stat(path.join(this.vault, rel)).catch(() => null)
    if (!st) this.drop(rel)
    else if (st.isDirectory()) { if (readable(`${rel}/x`, this.folders)) await this.walk(rel) }
    else await this.load(rel)
  }

  search(q: string, o: SearchOptions): Hit[] { return this.index.search(q, o) }
  notes(): NoteId[] { return [...this.ids.values()] }
  close() { this.closed = true; this.watcher?.close(); for (const t of this.timers.values()) clearTimeout(t) }
}
