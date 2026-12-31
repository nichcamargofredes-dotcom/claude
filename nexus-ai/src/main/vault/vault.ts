import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Conversation, MemoryRef, Message, Project, Run, SavedFile, Settings, Step, VaultCandidate, VaultStatus, VaultTest } from '@shared/types'
import { ChangedMeanwhile, writeAtomic } from '../fsx'
import { extractOutput } from '../engine/parse'
import { ROOT, VaultDenied, readable, writable } from './guard'
import type { NoteId, SearchOptions } from './indexer'
import {
  type ConversationHead, type NoteMessage, hash, isoDate, isoTime, managedNote, newConversationNote, newProjectNote, normalize, parseMessages,
  patchConversationNote, patchManagedNote, patchProjectNote, readFront, readProjectNote, safeName
} from './notes'
import { type Hit, fold } from './search'

export interface IndexClient {
  search(q: string, o: SearchOptions): Promise<Hit[]>
  notes(): Promise<NoteId[]>
  refresh(rel: string): Promise<void>
  close(): void
}
export interface VaultDeps {
  settings(): Settings
  project(id: string | null): Project | null
  openIndex(vault: string, folders: string[], onStatus: (s: { indexed: number; indexing: boolean }) => void, onError: (e: string) => void): IndexClient
  /** Pede autorização antes de substituir um arquivo existente. */
  approve(title: string, detail: string, confirm: string, deny: string): Promise<boolean>
  status(s: VaultStatus): void
  /** Dados locais (caminho da nota, impressões digitais) mudaram e precisam ser persistidos. */
  touched(item: Conversation | Project): void
}

const DIRS = { conv: 'Conversas', proj: 'Projetos', task: 'Tarefas', research: 'Pesquisas', result: 'Resultados', memory: 'Memória', config: 'Configurações' }
const INSTRUCTIONS = `${ROOT}/${DIRS.config}/Instruções para as IAs.md`
const WELCOME = `${ROOT}/Bem-vindo ao NEXUS AI.md`
const OUT_EXT = /\.(md|txt|csv|tsv|json|ya?ml|xml|html|css|svg|js|ts|tsx|jsx|py|sql|java|c|cpp|cs|go|rs|rb|php|tex|srt|vtt|ics)$/i
const KIND: Record<Step['kind'], string> = { pesquisa: 'pesquisa', analise: 'análise', criacao: 'criação', codigo: 'código', imagem: 'imagem', revisao: 'revisão', correcao: 'correção', sintese: 'síntese' }
const RUN_LABEL: Record<string, string> = { done: 'concluída', stopped: 'interrompida', limit: 'parou no limite', error: 'falhou' }

const wikilink = (rel: string, label?: string) => `[[${rel.replace(/\.md$/, '')}${label ? `|${label.replace(/[[\]|]/g, ' ')}` : ''}]]`

export class Vault {
  private index: IndexClient | null = null
  private jobs = new Map<string, () => Promise<void>>()
  private running: Promise<void> | null = null
  private retry: NodeJS.Timeout | null = null
  /** Notas recém-criadas, que o índice pode ainda não ter visto. */
  private recent = new Map<string, string>()
  private state: VaultStatus = { connected: false, path: null, name: null, indexed: 0, indexing: false, pending: 0, error: null }

  constructor(private d: VaultDeps) {}

  get status() { return this.state }
  get connected() { return this.state.connected }
  private get root() { return this.d.settings().vault.path! }
  private get save() { return this.d.settings().vault.autosave }
  private patchStatus(p: Partial<VaultStatus>) { this.state = { ...this.state, ...p }; this.d.status(this.state) }

  // ───────────────────────── conexão ─────────────────────────

  /** Lê a lista de Vaults que o próprio Obsidian mantém. Serve só de sugestão: quem escolhe é a pessoa. */
  static async detect(configDirs: string[]): Promise<VaultCandidate[]> {
    for (const dir of configDirs) {
      try {
        const data = JSON.parse(await fs.readFile(path.join(dir, 'obsidian.json'), 'utf8')) as { vaults?: Record<string, { path: string; open?: boolean }> }
        const list: VaultCandidate[] = []
        for (const v of Object.values(data.vaults ?? {}))
          if (await fs.stat(v.path).then((s) => s.isDirectory(), () => false)) list.push({ path: v.path, name: path.basename(v.path), open: !!v.open })
        return list
      } catch { /* tenta o próximo local */ }
    }
    return []
  }

  /** Verifica leitura e gravação com uma nota de exemplo, sem tocar em nada que já exista. */
  static async test(vault: string): Promise<VaultTest> {
    const steps: VaultTest['steps'] = []
    const isVault = await fs.stat(path.join(vault, '.obsidian')).then((s) => s.isDirectory(), () => false)
    const step = async (label: string, fn: () => Promise<string | void>) => {
      if (steps.some((s) => !s.ok)) return
      try { steps.push({ label, ok: true, detail: (await fn()) || undefined }) } catch (e) { steps.push({ label, ok: false, detail: (e as Error).message }) }
    }
    const note = welcomeNote()
    let file = ''
    let temporary = false
    await step('Pasta encontrada', async () => { if (!(await fs.stat(vault)).isDirectory()) throw new Error('O caminho não é uma pasta.') })
    await step('Nota de exemplo gravada', async () => {
      file = await writable(vault, WELCOME)
      if (await fs.stat(file).then(() => true, () => false)) {
        temporary = true
        file = await writable(vault, `${ROOT}/.teste-de-conexao.md`)
      }
      await writeAtomic(file, note)
      return temporary ? 'nota temporária, já removida' : WELCOME
    })
    await step('Nota lida de volta', async () => { if ((await fs.readFile(file, 'utf8')) !== note) throw new Error('O conteúdo lido é diferente do gravado.') })
    if (temporary && file) await fs.rm(file, { force: true }).catch(() => {})
    return { ok: steps.every((s) => s.ok), isVault, steps }
  }

  async open() {
    this.close()
    const { path: root, readFolders } = this.d.settings().vault
    if (!root) return
    const there = await fs.stat(root).then((s) => s.isDirectory(), () => false)
    if (!there) { this.patchStatus({ connected: false, path: root, name: path.basename(root), error: 'A pasta do Vault não foi encontrada.' }); return }
    this.patchStatus({ connected: true, path: root, name: path.basename(root), error: null, indexed: 0, indexing: true })
    this.index = this.d.openIndex(root, readFolders, (s) => this.patchStatus(s), (e) => this.patchStatus({ indexing: false, error: `Busca no Vault indisponível: ${e}` }))
    const inst = await writable(root, INSTRUCTIONS)
    if (!(await fs.stat(inst).then(() => true, () => false))) this.enqueue('instrucoes', () => this.write(INSTRUCTIONS, instructionsNote()))
  }

  close() {
    this.index?.close()
    this.index = null
    if (this.retry) clearTimeout(this.retry)
    this.retry = null
    this.jobs.clear()
    this.recent.clear()
    this.state = { connected: false, path: null, name: null, indexed: 0, indexing: false, pending: 0, error: null }
  }

  async folders(): Promise<string[]> {
    const list = await fs.readdir(this.root, { withFileTypes: true })
    return list.filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== ROOT).map((e) => e.name).sort((a, b) => a.localeCompare(b, 'pt-BR'))
  }

  // ───────────────────────── fila de gravação ─────────────────────────

  /** Grava em segundo plano, uma nota por vez. Um novo pedido para a mesma nota substitui o anterior. */
  private enqueue(key: string, job: () => Promise<void>) {
    if (!this.connected) return
    this.jobs.set(key, job)
    this.patchStatus({ pending: this.jobs.size })
    this.running ??= this.drain().finally(() => { this.running = null })
  }

  private async drain() {
    await Promise.resolve()
    const failed = new Map<string, () => Promise<void>>()
    let error: string | null = null
    for (let next = this.jobs.entries().next(); !next.done; next = this.jobs.entries().next()) {
      const [key, job] = next.value
      this.jobs.delete(key)
      try { await job() } catch (e) {
        error = `Não foi possível gravar no Vault: ${(e as Error).message}`
        if (!(e instanceof VaultDenied)) failed.set(key, job)
      }
    }
    for (const [k, j] of failed) if (!this.jobs.has(k)) this.jobs.set(k, j)
    if (!this.connected) return
    this.patchStatus({ pending: this.jobs.size, error })
    if (failed.size && !this.retry) this.retry = setTimeout(() => {
      this.retry = null
      this.running ??= this.drain().finally(() => { this.running = null })
    }, 15_000)
  }

  async flush() { while (this.running) await this.running }

  private async read(rel: string): Promise<{ note: string; mtime: number } | null> {
    try {
      const abs = path.join(this.root, rel)
      const st = await fs.stat(abs)
      return { note: await fs.readFile(abs, 'utf8'), mtime: st.mtimeMs }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw e
    }
  }

  /** Só cria; nunca substitui. */
  private async write(rel: string, data: string | Buffer) {
    await writeAtomic(await writable(this.root, rel), data, null)
    const id = typeof data === 'string' && readFront(data)['nexus-id']
    if (id) this.recent.set(id, rel)
    void this.index?.refresh(rel)
  }

  /** Lê, transforma e grava. Se alguém salvar a nota nesse intervalo, recomeça a partir da versão nova. */
  private async edit(rel: string, fn: (note: string) => string) {
    for (let i = 0; ; i++) {
      const cur = await this.read(rel)
      if (!cur) throw new Error(`A nota “${rel}” não existe mais.`)
      const next = fn(cur.note)
      if (next === cur.note) return
      try {
        await writeAtomic(await writable(this.root, rel), next, cur.mtime)
        void this.index?.refresh(rel)
        return
      } catch (e) { if (!(e instanceof ChangedMeanwhile) || i >= 4) throw e }
    }
  }

  private async freePath(dir: string, name: string, ext = '.md') {
    for (let i = 1; ; i++) {
      const rel = `${dir}/${name}${i > 1 ? ` ${i}` : ''}${ext}`
      if (!(await fs.stat(path.join(this.root, rel)).then(() => true, () => false))) return rel
    }
  }

  /** Encontra a nota de um item mesmo que ela tenha sido movida ou renomeada no Obsidian. */
  private async locate(id: string, known?: string): Promise<string | null> {
    for (const rel of [known, this.recent.get(id)]) {
      const f = rel && (await this.read(rel))
      if (f && readFront(f.note)['nexus-id'] === id) return rel
    }
    return (await this.index?.notes())?.find((n) => n.id === id)?.path ?? null
  }

  private projectDir(p: Project | null) { return p?.vaultPath ? path.posix.dirname(p.vaultPath) : null }

  // ───────────────────────── conversas ─────────────────────────

  private head(c: Conversation): ConversationHead {
    const p = this.d.project(c.projectId)
    return {
      id: c.id, title: c.title, objective: c.objective, createdAt: c.createdAt, updatedAt: c.updatedAt, mode: c.mode === 'auto' ? 'automático' : 'manual',
      ais: [...new Set(c.messages.map((m) => m.aiName).filter((n): n is string => !!n))], projectId: c.projectId,
      projectLink: p?.vaultPath ? wikilink(p.vaultPath, p.name) : p?.name ?? null, result: ''
    }
  }
  private noteMessages(c: Conversation): NoteMessage[] {
    return c.messages.filter((m) => m.content || m.attachments?.length).map((m) => ({
      id: m.id, role: m.role, author: m.role === 'user' ? 'Você' : m.aiName ?? 'IA', model: m.model ?? '', at: m.at,
      attachments: (m.attachments ?? []).map((a) => a.name), content: m.content
    }))
  }

  saveConversation(c: Conversation, force = false) {
    if ((!this.save.conversas && !force) || !c.messages.length) return
    if (c.projectId) { const p = this.d.project(c.projectId); if (p && !p.vaultPath) this.saveProject(p) }
    this.enqueue(`conv:${c.id}`, async () => {
      const title = c.title
      const messages = this.noteMessages(c)
      const rel = await this.locate(c.id, c.vaultPath)
      if (rel) {
        let synced = c.synced
        await this.edit(rel, (note) => {
          const r = patchConversationNote(note, this.head(c), messages, c.synced)
          synced = r.synced
          return r.note
        })
        Object.assign(c, { vaultPath: rel, synced })
      } else {
        const base = this.projectDir(this.d.project(c.projectId))
        const target = await this.freePath(base ? `${base}/${DIRS.conv}` : `${ROOT}/${DIRS.conv}`, `${isoDate(c.createdAt)} ${safeName(c.title)}`)
        const note = newConversationNote(this.head(c), messages)
        await this.write(target, note)
        c.vaultPath = target
        c.synced = Object.fromEntries(parseMessages(note).blocks.map((b) => [b.msg.id, hash(b.msg.content)]))
      }
      c.syncedTitle = title
      this.d.touched(c)
    })
  }

  /** Traz para o app o que foi mudado na nota: edições, remoções e mensagens vindas de outro computador. */
  async pullConversation(c: Conversation): Promise<boolean> {
    if (!this.connected || !c.vaultPath || this.jobs.has(`conv:${c.id}`)) return false
    const rel = await this.locate(c.id, c.vaultPath)
    const file = rel && (await this.read(rel))
    if (!rel || !file) return false
    const { blocks, complete } = parseMessages(file.note)
    if (!complete || !blocks.length) return false
    let changed = c.vaultPath !== rel
    c.vaultPath = rel
    const seen = new Set<string>()
    for (const { msg } of blocks) {
      seen.add(msg.id)
      const h = hash(msg.content)
      const mine = c.messages.find((m) => m.id === msg.id)
      if (!mine) { c.messages.push(fromNote(msg)); changed = true }
      else if (c.synced[msg.id] && h !== c.synced[msg.id]) { mine.content = msg.content; changed = true }
      else if (c.synced[msg.id]) continue
      c.synced[msg.id] = h
    }
    const before = c.messages.length
    c.messages = c.messages.filter((m) => seen.has(m.id) || !c.synced[m.id])
    if (c.messages.length !== before) changed = true
    if (changed) c.messages.sort((a, b) => a.at - b.at)
    const title = readFront(file.note).titulo
    if (title && title !== (c.syncedTitle ?? title)) { c.title = title; changed = true }
    if (title) c.syncedTitle = title
    if (changed) this.d.touched(c)
    return changed
  }

  /** Recria conversas e projetos que existem no Vault e não neste computador. */
  async restore(known: Set<string>): Promise<{ conversations: Conversation[]; projects: Project[] }> {
    const conversations: Conversation[] = []
    const projects: Project[] = []
    const seen = new Set(known)
    for (const n of (await this.index?.notes()) ?? []) {
      if (seen.has(n.id) || (n.type !== 'conversa' && n.type !== 'projeto')) continue
      const file = await this.read(n.path).catch(() => null)
      if (!file) continue
      seen.add(n.id)
      const f = readFront(file.note)
      const created = Date.parse(f.criado) || file.mtime
      if (n.type === 'projeto') {
        projects.push({ id: n.id, name: f.titulo || 'Projeto', description: '', instructions: '', createdAt: created, files: await this.listProjectFiles(n.path), vaultPath: n.path, ...readProjectNote(file.note) })
        continue
      }
      const { blocks } = parseMessages(file.note)
      if (!blocks.length) continue
      conversations.push({
        id: n.id, title: f.titulo || 'Conversa', objective: f.objetivo ?? '', projectId: f['nexus-projeto'] || null, createdAt: created,
        updatedAt: Date.parse(f.atualizado) || file.mtime, syncedTitle: f.titulo, mode: 'manual', participants: null, runs: {}, vaultPath: n.path,
        messages: blocks.map((b) => fromNote(b.msg)), synced: Object.fromEntries(blocks.map((b) => [b.msg.id, hash(b.msg.content)]))
      })
    }
    return { conversations, projects }
  }

  // ───────────────────────── tarefas, pesquisas, memória ─────────────────────────

  saveRun(c: Conversation, run: Run, msg: Message) {
    if (run.direct) return
    const names = new Map(this.d.settings().ais.map((a) => [a.id, a.name]))
    const by = (id: string) => names.get(id) ?? 'IA'
    if (this.save.tarefas) this.enqueue(`task:${run.id}`, async () => {
      const conv = c.vaultPath ? wikilink(c.vaultPath, c.title) : c.title
      const body = [
        `# ${c.title}`, `Conversa: ${conv}`,
        `**Situação:** ${RUN_LABEL[run.status] ?? run.status}${run.reason ? ` — ${run.reason}` : ''}`,
        `**Modo:** ${run.mode === 'auto' ? 'automático' : 'manual'} · **Custo estimado:** US$ ${run.cost.toFixed(4)}${run.costPartial ? ' (parcial)' : ''} · **Tokens:** ${run.tokens}`,
        `## Instrução\n\n${run.goal}`,
        run.guidance.length ? `## Orientações durante a execução\n\n${run.guidance.map((g) => `- ${g}`).join('\n')}` : '',
        `## Colaboração`,
        ...run.steps.map((s) => ({ ...s, output: extractOutput(s.output).text })).map((s, i) => `### ${i + 1}. ${s.title}\n\n*${by(s.aiId)} · ${KIND[s.kind]}${s.why ? ` · escolhida porque: ${s.why.replace(/[*\n]/g, ' ')}` : ''}${s.dependsOn.length ? ` · usou: ${s.dependsOn.map((d) => run.steps.find((x) => x.id === d)?.title).join(', ')}` : ''}*\n\n${
          s.error ? `Falhou: ${s.error}` : s.output && s.output.length < 6000 ? demote(s.output) : s.output ? `${demote(s.output.slice(0, 6000))}\n\n*(trecho; ${s.output.length} caracteres no total)*` : 'Não executada.'}`),
        run.reviews.length ? `## Avaliações\n\n${run.reviews.map((r) => `- Ciclo ${r.cycle}, ${by(r.aiId)}: ${r.done ? 'aprovado' : 'pediu correções'}. ${r.verdict}${r.issues.map((x) => `\n  - ${x}`).join('')}`).join('\n')}` : '',
        `## Resultado final\n\n${msg.content ? demote(msg.content) : 'Sem resultado.'}`
      ].filter(Boolean).join('\n\n')
      await this.generated(run.id, DIRS.task, 'tarefa', c, run.startedAt, body, { situacao: RUN_LABEL[run.status] ?? run.status, ias: [...new Set(run.steps.map((s) => by(s.aiId)))] })
    })
    if (this.save.pesquisas) for (const s of run.steps.filter((x) => x.kind === 'pesquisa' && x.status === 'done')) {
      this.enqueue(`research:${run.id}:${s.id}`, () => this.generated(`${run.id}-${s.id}`, DIRS.research, 'pesquisa', c, s.endedAt ?? run.startedAt,
        `# ${s.title}\n\nPor ${by(s.aiId)}, em ${c.vaultPath ? wikilink(c.vaultPath, c.title) : c.title}\n\n${demote(extractOutput(s.output).text)}`, { ias: [by(s.aiId)] }, s.title))
    }
  }

  private async generated(id: string, dir: string, type: string, c: Conversation, at: number, body: string, front: Record<string, string | string[]>, title = c.title) {
    const values = { 'nexus-id': id, 'nexus-tipo': type, titulo: title, criado: isoTime(at), ...front, tags: ['nexus-ai', type] }
    const rel = await this.locate(id)
    if (rel) return this.edit(rel, (n) => patchManagedNote(n, values, body))
    const base = this.projectDir(this.d.project(c.projectId))
    await this.write(await this.freePath(base ? `${base}/${dir}` : `${ROOT}/${dir}`, `${isoDate(at)} ${safeName(title)}`), managedNote(values, body))
  }

  remember(c: Conversation, items: string[], force = false) {
    if (!items.length || (!this.save.memoria && !force)) return
    this.enqueue(`memory:${c.id}:${hash(items.join('|'))}`, async () => {
      const project = this.d.project(c.projectId)
      const base = this.projectDir(project)
      const rel = base ? `${base}/Memória.md` : `${ROOT}/${DIRS.memory}/Memória geral.md`
      const from = c.vaultPath ? ` (${wikilink(c.vaultPath, c.title)})` : ''
      const line = (t: string) => `- ${isoDate(Date.now())}: ${normalize(t).replace(/\s*\n\s*/g, ' ')}${from}`
      if (!(await this.read(rel))) {
        await this.write(rel, `# Memória${project ? ` de ${project.name}` : ' geral'}\n\nDecisões, preferências e fatos que as IAs consultam. Edite ou apague linhas à vontade.\n\n${items.map(line).join('\n')}\n`)
        return
      }
      await this.edit(rel, (note) => {
        const have = fold(note)
        const fresh = items.filter((t) => !have.includes(fold(normalize(t).replace(/\s*\n\s*/g, ' '))))
        return fresh.length ? `${note.trimEnd()}\n${fresh.map(line).join('\n')}\n` : note
      })
    })
  }

  /** Grava os arquivos produzidos pelas IAs. Substituir um arquivo existente depende de autorização. */
  async saveImage(c: Conversation, name: string, data: Buffer): Promise<SavedFile | null> {
    if (!this.connected || !this.save.resultados) return null
    const base = this.projectDir(this.d.project(c.projectId))
    const rel = await this.freePath(base ? `${base}/Arquivos` : `${ROOT}/${DIRS.result}`, safeName(name).slice(0, 60).trim(), '.png')
    await this.write(rel, data)
    return { name: path.posix.basename(rel), path: rel }
  }

  async saveFiles(c: Conversation, files: { name: string; content: string }[]): Promise<SavedFile[]> {
    if (!this.connected || !this.save.resultados) return []
    const base = this.projectDir(this.d.project(c.projectId))
    const dir = base ? `${base}/Arquivos` : `${ROOT}/${DIRS.result}`
    const saved: SavedFile[] = []
    for (const f of files) {
      const raw = path.posix.basename(f.name.replace(/\\/g, '/'))
      const full = OUT_EXT.test(raw) ? raw : `${raw}.md`
      const ext = path.posix.extname(full)
      const name = safeName(full.slice(0, -ext.length))
      const rel = `${dir}/${name}${ext}`
      const cur = await this.read(rel)
      if (!cur) await this.write(rel, f.content)
      else if (normalize(cur.note) !== normalize(f.content)) {
        const yes = await this.d.approve(`Substituir “${name}${ext}”?`,
          `As IAs geraram uma nova versão deste arquivo em ${dir}. A versão atual será perdida se você substituir.`, 'Substituir', 'Guardar como nova versão')
        if (yes) await this.edit(rel, () => f.content)
        else {
          const free = await this.freePath(dir, name, ext)
          await this.write(free, f.content)
          saved.push({ name: path.posix.basename(free), path: free })
          continue
        }
      }
      saved.push({ name: `${name}${ext}`, path: rel })
    }
    return saved
  }

  // ───────────────────────── projetos ─────────────────────────

  saveProject(p: Project) {
    this.enqueue(`proj:${p.id}`, async () => {
      const rel = await this.locate(p.id, p.vaultPath)
      if (rel) { await this.edit(rel, (n) => patchProjectNote(n, p)); p.vaultPath = rel }
      else {
        const name = safeName(p.name)
        let dir = `${ROOT}/${DIRS.proj}/${name}`
        for (let i = 2; await fs.stat(path.join(this.root, dir)).then(() => true, () => false); i++) dir = `${ROOT}/${DIRS.proj}/${name} ${i}`
        await this.write(`${dir}/${name}.md`, newProjectNote(p))
        p.vaultPath = `${dir}/${name}.md`
      }
      this.d.touched(p)
    })
  }

  /** Descrição e instruções editadas no Obsidian prevalecem sobre as do app. */
  async pullProject(p: Project): Promise<void> {
    if (!this.connected || this.jobs.has(`proj:${p.id}`)) return
    const rel = await this.locate(p.id, p.vaultPath)
    const f = rel && (await this.read(rel))
    if (!rel || !f) return
    const files = await this.listProjectFiles(rel)
    const next = { ...readProjectNote(f.note), vaultPath: rel }
    const have = new Set(p.files.map((x) => x.vaultPath))
    const added = files.filter((x) => !have.has(x.vaultPath))
    if (added.length || Object.entries(next).some(([k, v]) => p[k as keyof Project] !== v)) {
      Object.assign(p, next)
      p.files.push(...added)
      this.d.touched(p)
    }
  }

  private async listProjectFiles(rel: string) {
    const dir = `${path.posix.dirname(rel)}/Arquivos`
    const list = await fs.readdir(path.join(this.root, dir), { withFileTypes: true }).catch(() => [])
    return Promise.all(list.filter((e) => e.isFile() && !e.name.startsWith('.')).map(async (e) => ({
      id: hash(`${dir}/${e.name}`), name: e.name, vaultPath: `${dir}/${e.name}`, size: (await fs.stat(path.join(this.root, dir, e.name))).size
    })))
  }

  /** Copia um arquivo para o projeto no Vault, sem tocar no original. */
  async addProjectFile(p: Project, name: string, data: Buffer): Promise<string | null> {
    await this.flush()
    const base = this.projectDir(p)
    if (!this.connected || !base) return null
    const ext = path.extname(name)
    const rel = await this.freePath(`${base}/Arquivos`, safeName(path.basename(name, ext)), ext)
    await this.write(rel, data)
    return rel
  }

  async readFile(rel: string): Promise<string | null> {
    if (!this.connected || !readable(rel, this.d.settings().vault.readFolders)) return null
    return (await this.read(rel).catch(() => null))?.note ?? null
  }

  // ───────────────────────── leitura para as IAs ─────────────────────────

  async recall(query: string, c: Conversation): Promise<{ text: string; refs: MemoryRef[] }> {
    if (!this.index) return { text: '', refs: [] }
    const total = c.messages.reduce((n, m) => n + m.content.length, 0)
    const base = this.projectDir(this.d.project(c.projectId))
    const hits = await this.index.search(query, {
      // As mensagens recentes desta conversa já vão no histórico.
      exclude: [...(c.vaultPath && total < 60_000 ? [c.vaultPath] : []), WELCOME, INSTRUCTIONS],
      maxChars: 6000, limit: 6, ...(base ? { prefer: base } : {})
    })
    const refs = [...new Map(hits.map((h) => [h.path, { path: h.path, title: h.title }])).values()]
    const text = hits.map((h) => `<nota origem="${h.path}"${h.heading ? ` secao="${h.heading.replace(/"/g, "'")}"` : ''}>\n${h.text}\n</nota>`).join('\n')
    return { text, refs }
  }

  async instructions(): Promise<string> {
    if (!this.connected) return ''
    const f = await this.read(INSTRUCTIONS).catch(() => null)
    return f ? normalize(f.note.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/%%[\s\S]*?%%/g, '').replace(/^# .*$/m, '')).slice(0, 8000) : ''
  }

  absolute(rel: string) {
    const abs = path.resolve(this.root, rel)
    if (!abs.startsWith(path.resolve(this.root) + path.sep)) throw new VaultDenied('Caminho fora do Vault.')
    return abs
  }
}

const fromNote = (m: NoteMessage): Message => ({
  id: m.id, role: m.role, content: m.content, at: m.at, ...(m.role === 'ai' ? { aiName: m.author, model: m.model || undefined } : {}),
  ...(m.attachments.length ? { attachments: m.attachments.map((name) => ({ id: '', name, kind: 'text' as const, mime: '', size: 0 })) } : {})
})

/** Rebaixa títulos do conteúdo para não quebrar a estrutura da nota. */
const demote = (s: string) => {
  let fence = false
  return s.split('\n').map((l) => { if (/^\s*```/.test(l)) fence = !fence; return !fence && /^#{1,4} /.test(l) ? `##${l}` : l }).join('\n')
}

const welcomeNote = () => `# Bem-vindo ao NEXUS AI

O NEXUS AI gravou esta nota para confirmar que consegue ler e escrever neste Vault. Pode apagá-la.

Tudo o que o aplicativo cria fica dentro da pasta **${ROOT}**, em Markdown comum:

- **${DIRS.conv}**: cada conversa em uma nota. Se você editar uma mensagem aqui, as IAs passam a usar a versão editada.
- **${DIRS.proj}**: uma pasta por projeto, com descrição, instruções, memória, arquivos e conversas.
- **${DIRS.task}**: como as IAs dividiram e executaram cada tarefa.
- **${DIRS.research}** e **${DIRS.result}**: pesquisas e arquivos produzidos.
- **${DIRS.memory}**: decisões, preferências e fatos que as IAs consultam depois.
- **${DIRS.config}**: a nota “Instruções para as IAs” vale para todas as conversas.

As linhas entre \`%%\` são marcações do NEXUS. Elas não aparecem no modo de leitura e servem para ligar cada trecho ao aplicativo.
`
const instructionsNote = () => `# Instruções para as IAs

%%
Escreva abaixo o que todas as IAs devem saber sobre você ou seguir sempre.
Exemplo: "Prefiro respostas curtas. Trabalho com moda e vendo pela internet."
O que está entre estes sinais de porcentagem é ignorado.
%%

`
