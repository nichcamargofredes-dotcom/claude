import { promises as fs } from 'node:fs'
import path from 'node:path'
import yauzl from 'yauzl'
import type { ImportIndex, ImportSource } from '@shared/types'
import { readJSON, writeAtomic } from './fsx'

export interface ImportedChat { id: string; title: string; createdAt: number; updatedAt: number; projectId?: string; messages: { role: 'user' | 'ai'; content: string; at: number }[] }
export interface ImportedProject { id: string; name: string; description: string; instructions: string; createdAt: number; docs: { name: string; content: string }[] }
export interface Parsed { source: ImportSource | null; chats: ImportedChat[]; projects: ImportedProject[] }

type Obj = Record<string, any>
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : [])
const key = (v: unknown) => str(v).replace(/[^\w-]/g, '').slice(0, 44)
const time = (v: unknown, fallback = Date.now()) => { const n = typeof v === 'number' ? v * 1000 : Date.parse(str(v)); return Number.isFinite(n) ? n : fallback }

/** Junta falas seguidas do mesmo lado e descarta as vazias. */
function tidy(raw: ImportedChat['messages']) {
  const out: ImportedChat['messages'] = []
  for (const m of raw) {
    const content = m.content.trim()
    if (!content) continue
    const last = out.at(-1)
    if (last?.role === m.role) last.content += `\n\n${content}`
    else out.push({ ...m, content })
  }
  return out
}

function claudeChat(c: Obj): ImportedChat {
  const createdAt = time(c.created_at)
  const messages = tidy(list(c.chat_messages).map((m) => {
    const blocks = list(m.content).filter((b) => b.type === 'text').map((b) => str(b.text)).join('\n\n')
    const names = [...list(m.attachments), ...list(m.files)].map((a) => str(a.file_name)).filter(Boolean)
    return { role: m.sender === 'human' ? 'user' as const : 'ai' as const, content: (blocks || str(m.text)) + (names.length ? `\n\n[anexos: ${[...new Set(names)].join(', ')}]` : ''), at: time(m.created_at, createdAt) }
  }))
  const project = key(c.project_uuid ?? c.project?.uuid)
  return { id: key(c.uuid), title: str(c.name).trim(), createdAt, updatedAt: time(c.updated_at, createdAt), messages, ...(project ? { projectId: project } : {}) }
}

function chatgptChat(c: Obj): ImportedChat {
  const createdAt = time(c.create_time)
  const map = c.mapping as Record<string, Obj>
  // A conversa é uma árvore de versões; o ramo que a pessoa via é o que termina no nó atual.
  const branch: Obj[] = []
  const seen = new Set<string>()
  let at = str(c.current_node) || Object.keys(map).find((k) => !map[k]?.children?.length) || ''
  while (at && map[at] && !seen.has(at)) { seen.add(at); branch.unshift(map[at]); at = str(map[at].parent) }
  const messages = tidy(branch.map((n) => n.message as Obj | null).filter((m): m is Obj =>
    !!m && ['user', 'assistant'].includes(m.author?.role) && ['text', 'multimodal_text'].includes(m.content?.content_type) && !m.metadata?.is_visually_hidden_from_conversation
  ).map((m) => ({
    role: m.author.role === 'user' ? 'user' as const : 'ai' as const, at: time(m.create_time, createdAt),
    content: (Array.isArray(m.content.parts) ? m.content.parts : []).map((p: unknown) => (typeof p === 'string' ? p : '[imagem ou arquivo]')).join('\n').replace(/\ue200[\s\S]*?\ue201/g, '')
  })))
  return { id: key(c.conversation_id ?? c.id), title: str(c.title).trim(), createdAt, updatedAt: time(c.update_time, createdAt), messages }
}

/** Reconhece pelo formato, não pelo nome do arquivo: as exportações mudam de organização com frequência. */
export function parseExport(docs: unknown[]): Parsed {
  const out: Parsed = { source: null, chats: [], projects: [] }
  for (const doc of docs) for (const o of Array.isArray(doc) ? list(doc) : list([doc])) {
    try {
      if (Array.isArray(o.chat_messages)) { out.source ??= 'anthropic'; out.chats.push(claudeChat(o)) }
      else if (o.mapping && typeof o.mapping === 'object') { out.source ??= 'openai'; out.chats.push(chatgptChat(o)) }
      else if (o.uuid && o.name && ('prompt_template' in o || Array.isArray(o.docs))) {
        out.source ??= 'anthropic'
        out.projects.push({ id: key(o.uuid), name: str(o.name), description: str(o.description), instructions: str(o.prompt_template), createdAt: time(o.created_at),
          docs: list(o.docs).map((d) => ({ name: str(d.filename) || 'documento.md', content: str(d.content) })).filter((d) => d.content) })
      }
    } catch { /* um item fora do formato não impede os demais */ }
  }
  out.chats = out.chats.filter((c) => c.id && c.messages.length).map((c) => ({ ...c, title: c.title || c.messages[0].content.replace(/\s+/g, ' ').slice(0, 60) }))
  return out
}

const WANTED = /(^|\/)(conversations[^/]*|projects?[^/]*|projects?\/[^/]+)\.json$/i
const MAX = 450 * 1024 * 1024

/** Lê só os arquivos de conversa e de projeto; imagens e o resto do .zip nem são abertos. */
function readZip(file: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(new Error('Não consegui abrir este .zip. Baixe a exportação de novo e tente outra vez.'))
      const out: unknown[] = []
      const fail = (e: Error) => { zip.close(); reject(e) }
      zip.on('error', fail)
      zip.on('end', () => resolve(out))
      zip.on('entry', (entry: yauzl.Entry) => {
        if (!WANTED.test(entry.fileName)) return zip.readEntry()
        if (entry.uncompressedSize > MAX) return fail(new Error('Esta exportação é grande demais para ser lida de uma vez.'))
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return fail(e ?? new Error('Falha ao ler o .zip.'))
          const parts: Buffer[] = []
          stream.on('data', (b: Buffer) => parts.push(b)).on('error', fail).on('end', () => {
            try { out.push(JSON.parse(Buffer.concat(parts).toString('utf8'))) } catch { /* ignora arquivo danificado */ }
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    })
  })
}

export async function readExport(files: string[]): Promise<Parsed> {
  const docs: unknown[] = []
  for (const f of files) {
    if (/\.zip$/i.test(f)) docs.push(...await readZip(f))
    else {
      if ((await fs.stat(f)).size > MAX) throw new Error('Este arquivo é grande demais para ser lido de uma vez.')
      try { docs.push(JSON.parse((await fs.readFile(f, 'utf8')).replace(/^\ufeff/, ''))) } catch { throw new Error(`“${path.basename(f)}” não é um arquivo de exportação válido.`) }
    }
  }
  return parseExport(docs)
}

/** Cópia local do que foi trazido de cada serviço. Só vai para o Vault quando a pessoa continua a conversa. */
export class Imports {
  index: Partial<Record<ImportSource, ImportIndex>> = {}
  constructor(private dir: string) {}
  private file(...p: string[]) { return path.join(this.dir, 'importado', ...p) }

  async load() { for (const s of ['openai', 'anthropic'] as const) { const i = await readJSON<ImportIndex | null>(this.file(s, 'indice.json'), null); if (i) this.index[s] = i } }

  async add(p: Parsed): Promise<ImportSource> {
    if (!p.source || !(p.chats.length + p.projects.length)) throw new Error('Não encontrei conversas neste arquivo. Escolha o .zip que o ChatGPT ou o Claude enviou por e-mail.')
    const s = p.source
    const old = this.index[s]
    const all = [...p.chats.map((c) => [`c-${c.id}.json`, c] as const), ...p.projects.map((x) => [`p-${x.id}.json`, x] as const)]
    for (let i = 0; i < all.length; i += 40) await Promise.all(all.slice(i, i + 40).map(([name, data]) => writeAtomic(this.file(s, name), JSON.stringify(data))))
    const chats = new Map((old?.chats ?? []).map((c) => [c.id, c]))
    for (const { id, title, updatedAt, projectId } of p.chats) chats.set(id, { id, title, updatedAt, ...(projectId ? { projectId } : {}) })
    const projects = new Map((old?.projects ?? []).map((x) => [x.id, x]))
    for (const { id, name } of p.projects) projects.set(id, { id, name })
    this.index[s] = { at: Date.now(), chats: [...chats.values()].sort((a, b) => b.updatedAt - a.updatedAt), projects: [...projects.values()].sort((a, b) => a.name.localeCompare(b.name)) }
    await writeAtomic(this.file(s, 'indice.json'), JSON.stringify(this.index[s]))
    return s
  }
  chat(s: ImportSource, id: string) { return this.index[s]?.chats.some((c) => c.id === id) ? readJSON<ImportedChat | null>(this.file(s, `c-${id}.json`), null) : Promise.resolve(null) }
  project(s: ImportSource, id: string) { return this.index[s]?.projects.some((c) => c.id === id) ? readJSON<ImportedProject | null>(this.file(s, `p-${id}.json`), null) : Promise.resolve(null) }
  async remove(s: ImportSource) { if (!this.index[s]) return; delete this.index[s]; await fs.rm(this.file(s), { recursive: true, force: true }) }
}
