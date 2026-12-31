import MiniSearch from 'minisearch'

export interface Chunk { id: string; path: string; title: string; heading: string; text: string; mtime: number }
export interface Hit { path: string; title: string; heading: string; text: string; score: number }

const STOP = new Set(('a o as os um uma uns umas de do da dos das em no na nos nas por pelo pela para pra com sem sob sobre e ou mas que se como quando onde qual quais ' +
  'quem isso isto esse essa este esta aquele aquela ele ela eles elas eu tu voce voces nos me te lhe meu minha meus minhas seu sua seus suas ao aos ja nao sim mais menos muito ' +
  'ser foi era sao esta estao estava ter tem tinha ha havia fazer faz faca quero preciso pode poderia deve the of and to in is for on it nexus ai').split(' '))

export const fold = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
/** Redução simples de plural e gênero, suficiente para casar variações comuns em português. */
const stem = (t: string) => (t.length > 4 ? t.replace(/(oes|aes)$/, 'ao').replace(/(as|os|es|a|o|e|s)$/, '') : t)
const term = (t: string) => { const f = fold(t); return f.length < 2 || STOP.has(f) ? null : stem(f) }

const MAX_CHUNK = 1400

/** Divide a nota por títulos e parágrafos, removendo metadados do NEXUS. */
export function chunk(path: string, note: string, mtime: number): Chunk[] {
  const title = path.split('/').pop()!.replace(/\.[^.]+$/, '')
  const body = note.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n/, '').replace(/^%%nexus:.*%%\r?$/gm, '').replace(/\r/g, '')
  const out: Chunk[] = []
  let heading = ''
  let buf = ''
  let bare = false
  const flush = () => {
    // Um título sem texto abaixo também é informação.
    const text = buf.trim() || (bare ? heading : '')
    bare = false
    if (text.length > 1) out.push({ id: `${path}#${out.length}`, path, title, heading, text, mtime })
    buf = ''
  }
  for (const para of body.split(/\n(?=#{1,6} )|\n{2,}/)) {
    const h = /^#{1,6} (.+)/.exec(para)
    if (h) { flush(); heading = h[1].trim(); bare = true; const rest = para.slice(h[0].length).trim(); if (rest) buf = rest; continue }
    if (buf.length + para.length > MAX_CHUNK) flush()
    for (let i = 0; i < para.length; i += MAX_CHUNK) { if (i) flush(); buf += (buf ? '\n\n' : '') + para.slice(i, i + MAX_CHUNK) }
  }
  flush()
  return out
}

export class SearchIndex {
  private mini = new MiniSearch<Chunk>({
    fields: ['title', 'heading', 'text'], storeFields: ['path', 'title', 'heading', 'text', 'mtime'],
    processTerm: term, searchOptions: { boost: { title: 3, heading: 1.5 }, prefix: (t) => t.length > 4, combineWith: 'OR' }
  })
  private files = new Map<string, string[]>()

  get size() { return this.files.size }
  has(path: string) { return this.files.has(path) }
  paths() { return [...this.files.keys()] }

  put(path: string, note: string, mtime: number) {
    this.remove(path)
    const chunks = chunk(path, note, mtime)
    this.mini.addAll(chunks)
    this.files.set(path, chunks.map((c) => c.id))
  }
  remove(path: string) {
    const ids = this.files.get(path)
    if (!ids) return
    this.mini.discardAll(ids)
    this.files.delete(path)
  }

  /** Só devolve trechos que casam com parte relevante da pergunta, dentro do limite de caracteres. */
  search(query: string, o: { exclude?: string[]; maxChars: number; limit: number; prefer?: string }): Hit[] {
    const words = [...new Set(query.split(/[^\p{L}\p{N}]+/u).map(term).filter((t): t is string => !!t))].slice(0, 40)
    if (!words.length) return []
    const need = words.length === 1 ? 1 : words.length <= 4 ? 2 : 3
    const skip = new Set(o.exclude ?? [])
    const results = this.mini.search(query, {
      filter: (r) => !skip.has(r.path),
      boostDocument: (_id, _t, f) => (o.prefer && String(f?.path).startsWith(o.prefer) ? 1.6 : 1) * (String(f?.path).includes('Memória') ? 1.4 : 1)
    }).filter((r) => {
      const matched = r.queryTerms.length
      return matched >= Math.min(need, words.length)
    })
    const top = results[0]?.score ?? 0
    const hits: Hit[] = []
    const perFile = new Map<string, number>()
    let chars = 0
    for (const r of results) {
      if (hits.length >= o.limit || r.score < top * 0.3) break
      if ((perFile.get(r.path) ?? 0) >= 2) continue
      if (chars + r.text.length > o.maxChars) continue
      chars += r.text.length
      perFile.set(r.path, (perFile.get(r.path) ?? 0) + 1)
      hits.push({ path: r.path, title: r.title, heading: r.heading, text: r.text, score: r.score })
    }
    return hits
  }
}
