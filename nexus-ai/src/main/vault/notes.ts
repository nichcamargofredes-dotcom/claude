import { createHash } from 'node:crypto'

/** Formato das notas. Os marcadores %%…%% são comentários do Obsidian: não aparecem no modo de leitura. */

export const hash = (s: string) => createHash('sha1').update(normalize(s)).digest('hex').slice(0, 16)
export const normalize = (s: string) => s.replace(/\r\n/g, '\n').trim()

const pad = (n: number) => String(n).padStart(2, '0')
export const isoDate = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
export const isoTime = (ms: number) => { const d = new Date(ms); return `${isoDate(ms)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` }
export const humanTime = (ms: number) => new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })

/** Nome de arquivo válido no Windows e em links do Obsidian. */
export function safeName(raw: string, max = 80): string {
  const s = raw.replace(/[<>:"/\\|?*#^[\]\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).replace(/^[. ]+|[. ]+$/g, '')
  return !s || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s) ? `Sem título ${s}`.trim() : s
}

export type FrontValue = string | number | string[]
const yaml = (v: FrontValue) => (typeof v === 'number' ? String(v) : Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(', ')}]` : JSON.stringify(v))

const FRONT = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

export function readFront(note: string): Record<string, string> {
  const m = FRONT.exec(note)
  const out: Record<string, string> = {}
  if (!m) return out
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([\w-]+):\s*(.*)$/.exec(line)
    if (!kv) continue
    let v = kv[2].trim()
    if (v.startsWith('"')) { try { v = JSON.parse(v) } catch { /* mantém como está */ } }
    else if (/^'.*'$/.test(v)) v = v.slice(1, -1).replace(/''/g, "'")
    out[kv[1]] = v
  }
  return out
}

/** Atualiza só as chaves informadas; propriedades criadas pela pessoa ficam intactas. */
export function setFront(note: string, values: Record<string, FrontValue>): string {
  const m = FRONT.exec(note)
  const lines = m ? m[1].split(/\r?\n/) : []
  for (const [k, v] of Object.entries(values)) {
    const line = `${k}: ${yaml(v)}`
    const i = lines.findIndex((l) => l.startsWith(`${k}:`))
    if (i < 0) { lines.push(line); continue }
    // O Obsidian pode ter reescrito uma lista em várias linhas; elas pertencem a esta chave.
    let n = 1
    while (i + n < lines.length && /^(\s+\S|- )/.test(lines[i + n])) n++
    lines.splice(i, n, line)
  }
  return `---\n${lines.join('\n')}\n---\n${m ? note.slice(m[0].length) : '\n' + note}`
}

// ───────────────────────── conversas ─────────────────────────

export interface NoteMessage {
  id: string; role: 'user' | 'ai'; author: string; model: string; at: number; attachments: string[]; content: string
}

const MARK = /^%%nexus:msg (\{.*\})%%[ \t]*\r?$/gm
const END = '%%nexus:fim%%'
const neutral = (s: string) => s.replace(/%%nexus:/g, '%% nexus:')

export function renderMessage(m: NoteMessage): string {
  const meta = JSON.stringify({ id: m.id, de: m.role, autor: m.author, modelo: m.model, em: m.at, ...(m.attachments.length ? { anexos: m.attachments } : {}) })
  const extra = [m.model, humanTime(m.at), m.attachments.length ? `anexos: ${m.attachments.join(', ')}` : ''].filter(Boolean).join(' · ')
  return `%%nexus:msg ${neutral(meta).replace(/%%/g, '% %')}%%\n### ${m.author} · ${extra}\n\n${neutral(normalize(m.content))}\n`
}

interface Block { msg: NoteMessage; start: number; end: number }

export function parseMessages(note: string): { blocks: Block[]; complete: boolean } {
  const endAt = note.lastIndexOf(END)
  const limit = endAt < 0 ? note.length : endAt
  const marks = [...note.matchAll(MARK)].filter((m) => m.index! < limit)
  const blocks: Block[] = []
  marks.forEach((m, i) => {
    const start = m.index!
    const end = marks[i + 1]?.index ?? limit
    try {
      const meta = JSON.parse(m[1])
      const body = note.slice(start + m[0].length, end).replace(/^\s*###[^\n]*\n?/, '')
      blocks.push({
        start, end,
        msg: {
          id: String(meta.id), role: meta.de === 'user' ? 'user' : 'ai', author: String(meta.autor ?? ''), model: String(meta.modelo ?? ''),
          at: Number(meta.em) || 0, attachments: Array.isArray(meta.anexos) ? meta.anexos.map(String) : [], content: normalize(body)
        }
      })
    } catch { /* marcador danificado: o bloco é preservado, mas não é lido */ }
  })
  return { blocks, complete: endAt >= 0 && blocks.length === marks.length }
}

export interface ConversationHead {
  id: string; title: string; objective: string; createdAt: number; updatedAt: number
  mode: string; ais: string[]; projectId: string | null; projectLink: string | null; result: string
}

const headFront = (h: ConversationHead): Record<string, FrontValue> => ({
  'nexus-id': h.id, 'nexus-tipo': 'conversa', titulo: h.title, criado: isoTime(h.createdAt), atualizado: isoTime(h.updatedAt),
  objetivo: h.objective.replace(/\s+/g, ' ').slice(0, 300), modo: h.mode, ias: h.ais,
  ...(h.projectId ? { 'nexus-projeto': h.projectId, projeto: h.projectLink ?? '' } : {})
})

const quote = (s: string) => normalize(s).split('\n').map((l) => `> ${l}`).join('\n')

export function newConversationNote(h: ConversationHead, messages: NoteMessage[]): string {
  const body = `# ${h.title}\n\n> [!abstract] Objetivo\n${quote(neutral(h.objective))}\n\n## Conversa\n\n${messages.map(renderMessage).join('\n')}\n${END}\n`
  return setFront(body.replace(/^/, ''), { ...headFront(h), tags: ['nexus-ai', 'conversa'] })
}

export interface PatchResult { note: string; synced: Record<string, string> }

/**
 * Atualiza uma nota existente sem reescrevê-la: acrescenta mensagens novas e só troca um bloco
 * se ele ainda está exatamente como o NEXUS o gravou. O que a pessoa editou prevalece.
 */
export function patchConversationNote(
  note: string, h: ConversationHead, messages: NoteMessage[], synced: Record<string, string>
): PatchResult {
  const next = { ...synced }
  const { blocks } = parseMessages(note)
  const inFile = new Map(blocks.map((b) => [b.msg.id, b]))
  const edits: { start: number; end: number; text: string }[] = []
  const fresh: NoteMessage[] = []
  for (const m of messages) {
    const b = inFile.get(m.id)
    const local = hash(neutral(m.content))
    if (b) {
      const file = hash(b.msg.content)
      if (file === local) next[m.id] = local
      else if (file === synced[m.id]) { edits.push({ start: b.start, end: b.end, text: renderMessage(m) + '\n' }); next[m.id] = local }
    } else if (!synced[m.id]) { fresh.push(m); next[m.id] = local }
  }
  let out = note
  for (const e of edits.reverse()) out = out.slice(0, e.start) + e.text + out.slice(e.end)
  if (fresh.length) {
    const text = fresh.map(renderMessage).join('\n') + '\n'
    const at = out.lastIndexOf(END)
    out = at < 0 ? `${out.trimEnd()}\n\n${text}${END}\n` : `${out.slice(0, at)}${out.slice(0, at).endsWith('\n\n') ? '' : '\n'}${text}${out.slice(at)}`
  }
  const old = readFront(note).titulo
  if (old && old !== h.title) out = out.replace(`\n# ${old}\n`, () => `\n# ${h.title}\n`)
  return { note: setFront(out, headFront(h)), synced: next }
}

// ───────────────────────── notas geradas (tarefas, pesquisas) ─────────────────────────

const OPEN = '%%nexus:inicio%%'

/** Nota com uma área gerenciada. Fora dela, tudo pertence à pessoa. */
export function managedNote(front: Record<string, FrontValue>, body: string): string {
  const inner = neutral(normalize(body))
  return setFront(`${OPEN}\n${inner}\n${END}\n`, { ...front, 'nexus-hash': hash(inner) })
}

/** Atualiza a área gerenciada; se a pessoa a editou, acrescenta a nova versão ao fim em vez de sobrescrever. */
export function patchManagedNote(note: string, front: Record<string, FrontValue>, body: string, now = Date.now()): string {
  const inner = neutral(normalize(body))
  const a = note.indexOf(OPEN)
  const b = note.indexOf(END, a)
  if (a >= 0 && b > a) {
    const current = note.slice(a + OPEN.length, b)
    if (hash(current) === hash(inner)) return note
    if (hash(current) === readFront(note)['nexus-hash'])
      return setFront(`${note.slice(0, a)}${OPEN}\n${inner}\n${note.slice(b)}`, { ...front, 'nexus-hash': hash(inner) })
  }
  return `${note.trimEnd()}\n\n## Atualização de ${humanTime(now)}\n\n${inner}\n`
}

// ───────────────────────── projetos ─────────────────────────

export interface ProjectNote { id: string; name: string; description: string; instructions: string; createdAt: number }
const DESC = '## Descrição'
const INST = '## Instruções para as IAs'

export const newProjectNote = (p: ProjectNote) => setFront(
  `# ${p.name}\n\n${DESC}\n\n${p.description}\n\n${INST}\n\n${p.instructions}\n\n## Minhas notas\n\n`,
  { 'nexus-id': p.id, 'nexus-tipo': 'projeto', titulo: p.name, criado: isoTime(p.createdAt), tags: ['nexus-ai', 'projeto'] })

function section(note: string, head: string): { start: number; end: number } | null {
  const m = new RegExp(`^${head}[ \\t]*\\r?$`, 'm').exec(note)
  if (!m) return null
  const start = m.index + m[0].length
  const next = /^#{1,2} /m.exec(note.slice(start))
  return { start, end: next ? start + next.index : note.length }
}

export function readProjectNote(note: string): Partial<Pick<ProjectNote, 'description' | 'instructions'>> {
  const d = section(note, DESC)
  const i = section(note, INST)
  return { ...(d ? { description: normalize(note.slice(d.start, d.end)) } : {}), ...(i ? { instructions: normalize(note.slice(i.start, i.end)) } : {}) }
}

export function patchProjectNote(note: string, p: ProjectNote): string {
  let out = note
  for (const [head, text] of [[INST, p.instructions], [DESC, p.description]] as const) {
    const s = section(out, head)
    if (s) out = `${out.slice(0, s.start)}\n\n${text}\n\n${out.slice(s.end)}`
    else out = `${out.trimEnd()}\n\n${head}\n\n${text}\n`
  }
  const old = readFront(note).titulo
  if (old && old !== p.name) out = out.replace(`\n# ${old}\n`, () => `\n# ${p.name}\n`)
  return setFront(out, { titulo: p.name })
}
