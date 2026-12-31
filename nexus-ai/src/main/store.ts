import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { Conversation, ConversationSummary, Project, Settings } from '@shared/types'
import { aiDefaults, catalogOf } from '@shared/catalog'
import { Engine } from './engine/engine'
import { readJSON, writeAtomic } from './fsx'

export const DEFAULTS: Settings = {
  ais: [], coordinatorId: null, approvePlan: true, onboarded: false, ignoredIds: [], autoUpdate: true,
  limits: { maxSteps: 12, maxCycles: 3, maxCostUSD: 1, maxMinutes: 20, maxParallel: 3 },
  vault: { path: null, readFolders: [], autosave: { conversas: true, tarefas: true, pesquisas: true, resultados: true, memoria: true } }
}

const validId = (id: string) => /^[\w-]{1,64}$/.test(id)

/** Cópia local rápida. O Vault é a memória de longo prazo; isto mantém o app funcionando sem ele. */
export class Store {
  settings: Settings = structuredClone(DEFAULTS)
  projects: Project[] = []
  private index: ConversationSummary[] = []
  private cache = new Map<string, Conversation>()
  private timers = new Map<string, NodeJS.Timeout>()
  private writes = Promise.resolve()

  constructor(private dir: string) {}
  private file(name: string) { return path.join(this.dir, name) }
  private convFile(id: string) { return this.file(path.join('conversas', `${id}.json`)) }

  async load() {
    const s = await readJSON<Partial<Settings>>(this.file('configuracoes.json'), {})
    this.settings = {
      ...structuredClone(DEFAULTS), ...s, ais: (s.ais ?? []).map((a) => ({ ...a, ...aiDefaults(catalogOf(a.catalogId)), ...a })), limits: { ...DEFAULTS.limits, ...s.limits },
      vault: { ...DEFAULTS.vault, ...s.vault, autosave: { ...DEFAULTS.vault.autosave, ...s.vault?.autosave } }
    }
    this.projects = await readJSON<Project[]>(this.file('projetos.json'), [])
    this.index = await readJSON<ConversationSummary[]>(this.file('conversas.json'), [])
    for (const x of this.index.filter((i) => !i.ais)) { const c = await this.conversation(x.id); if (c) this.summarize(c) }
    // Reconstrói entradas que faltem no índice, caso ele tenha se perdido.
    const have = new Set(this.index.map((c) => c.id))
    for (const f of await fs.readdir(this.file('conversas')).catch(() => [])) {
      const id = f.replace(/\.json$/, '')
      if (f.endsWith('.json') && !have.has(id)) { const c = await this.conversation(id); if (c) this.summarize(c) }
    }
  }

  private later(key: string, fn: () => Promise<void>) {
    clearTimeout(this.timers.get(key))
    this.timers.set(key, setTimeout(() => { this.timers.delete(key); this.push(fn) }, 300))
    this.pending.set(key, fn)
  }
  private pending = new Map<string, () => Promise<void>>()
  private push(fn: () => Promise<void>) {
    for (const [k, f] of this.pending) if (f === fn) this.pending.delete(k)
    this.writes = this.writes.then(fn).catch((e) => console.error('Falha ao gravar dados locais', e))
  }
  async flush() {
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    for (const fn of [...this.pending.values()]) this.push(fn)
    await this.writes
  }

  usageFile() { return this.file('uso.json') }
  saveUsage(d: unknown) { this.later('usage', () => writeAtomic(this.usageFile(), JSON.stringify(d))) }
  spendingFile() { return this.file('gastos.json') }
  saveSpending(d: unknown) { this.later('spending', () => writeAtomic(this.spendingFile(), JSON.stringify(d))) }
  saveSettings() { this.later('settings', () => writeAtomic(this.file('configuracoes.json'), JSON.stringify(this.settings, null, 2))) }
  saveProjects() { this.later('projects', () => writeAtomic(this.file('projetos.json'), JSON.stringify(this.projects))) }

  get summaries() { return [...this.index].sort((a, b) => b.updatedAt - a.updatedAt) }
  project(id: string | null) { return this.projects.find((p) => p.id === id) ?? null }

  private summarize(c: Conversation) {
    const s = { id: c.id, title: c.title, projectId: c.projectId, updatedAt: c.updatedAt, ais: [...new Set(c.messages.flatMap((m) => (m.aiId ? [m.aiId] : [])))] }
    const i = this.index.findIndex((x) => x.id === c.id)
    const changed = i < 0 || JSON.stringify(this.index[i]) !== JSON.stringify(s)
    if (i < 0) this.index.push(s)
    else this.index[i] = s
    if (changed) this.later('index', () => writeAtomic(this.file('conversas.json'), JSON.stringify(this.index)))
    return changed
  }

  async conversation(id: string): Promise<Conversation | null> {
    if (!validId(id)) return null
    const hit = this.cache.get(id)
    if (hit) return hit
    const c = await readJSON<Conversation | null>(this.convFile(id), null)
    // Outra leitura pode ter terminado antes desta; todos precisam usar o mesmo objeto.
    const raced = this.cache.get(id)
    if (raced) return raced
    if (!c) return null
    Engine.recover(c)
    this.cache.set(id, c)
    return c
  }

  /** Devolve true quando algo visível na lista mudou. */
  saveConversation(c: Conversation): boolean {
    if (!validId(c.id)) return false
    this.cache.set(c.id, c)
    if (!c.messages.length) return false
    this.later(`c:${c.id}`, () => writeAtomic(this.convFile(c.id), JSON.stringify(c)))
    return this.summarize(c)
  }

  async deleteConversation(id: string) {
    clearTimeout(this.timers.get(`c:${id}`))
    this.pending.delete(`c:${id}`)
    this.cache.delete(id)
    this.index = this.index.filter((c) => c.id !== id)
    this.later('index', () => writeAtomic(this.file('conversas.json'), JSON.stringify(this.index)))
    await this.writes
    if (validId(id)) await fs.rm(this.convFile(id), { force: true })
  }

  // Anexos e arquivos de projeto quando não há Vault.
  blob(id: string) { if (!validId(id)) throw new Error('Arquivo inválido.'); return this.file(path.join('arquivos', id)) }
  async putBlob(id: string, data: Buffer) { await writeAtomic(this.blob(id), data) }
}
