import { BrowserWindow, app, dialog, ipcMain, session, shell } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AIConfig, AIDraft, AppState, Conversation, NexusApi, NexusEvents, Project, Result, Spending } from '@shared/types'
import { INVOKE_CHANNELS, importedId } from '@shared/types'
import { CATALOG, catalogOf } from '@shared/catalog'
import { callAI, drawAI, listModels, testAI, transcribeAI } from './ai'
import { accountSetup, accountStatus } from './ai/accounts'
import { AIError } from './ai/types'
import { importAttachment, loadAttachment, readText } from './attachments'
import { Engine, uid } from './engine/engine'
import { Ledger, Meter, type MeterData } from './meter'
import { readJSON } from './fsx'
import { Imports, readExport } from './importer'
import { Secrets } from './secrets'
import { Store } from './store'
import { Updater } from './updater'
import type { IndexClient } from './vault/indexer-client'
import { openIndex } from './vault/indexer-client'
import { Vault } from './vault/vault'

const here = path.dirname(fileURLToPath(import.meta.url))
if (process.env.NEXUS_DATA_DIR) app.setPath('userData', process.env.NEXUS_DATA_DIR)
if (!app.requestSingleInstanceLock()) app.quit()

let win: BrowserWindow | null = null
let store: Store
let meter = new Meter()
let ledger = new Ledger()
const updater = new Updater(() => store.settings.autoUpdate, (update) => emit('state', { update }))
let imports: Imports
const secrets = new Secrets()

const emit = <K extends keyof NexusEvents>(ch: K, data: NexusEvents[K]) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data) }

// ───────────────────────── autorizações ─────────────────────────
const approvals = new Map<string, (yes: boolean) => void>()
const approve = (title: string, detail: string, confirm: string, deny: string) => new Promise<boolean>((resolve) => {
  const id = uid()
  approvals.set(id, resolve)
  emit('approval', { id, title, detail, confirm, deny })
})

// ───────────────────────── serviços ─────────────────────────
const vault = new Vault({
  settings: () => store.settings,
  project: (id) => store.project(id),
  openIndex: (...a): IndexClient => openIndex(...a),
  approve,
  status: (s) => emit('state', { vault: s }),
  touched: (item) => {
    if ('messages' in item) persist(item)
    else { store.saveProjects(); emit('state', { projects: store.projects }) }
  }
})

// Os trechos chegam às dezenas por segundo; agrupá-los mantém a interface fluida.
const deltas = new Map<string, NexusEvents['delta']>()
let deltaTimer: NodeJS.Timeout | null = null
const flushDeltas = () => {
  if (deltaTimer) clearTimeout(deltaTimer)
  deltaTimer = null
  for (const d of deltas.values()) emit('delta', d)
  deltas.clear()
}

function persist(c: Conversation) {
  if (store.saveConversation(c)) emit('state', { conversations: store.summaries })
  flushDeltas()
  emit('conversation', c)
}

const engine = new Engine({
  settings: () => store.settings,
  project: (id) => store.project(id),
  call: (ai, req, onDelta, signal) => callAI(ai, secrets.get(ai.id), req, onDelta, signal),
  draw: (ai, prompt, signal) => drawAI(ai, secrets.get(ai.id), prompt, signal),
  get meter() { return meter },
  spent: (ai, cost, tokens, images) => ledger.add(ai, cost, tokens, images),
  async saveImage(c, name, data) {
    const id = uid()
    await store.putBlob(id, data)
    const saved = await vault.saveImage(c, name, data).catch(() => null)
    return { id, name: `${name.slice(0, 60)}.png`, ...(saved ?? {}) }
  },
  recall: (q, c) => vault.recall(q, c),
  userInstructions: () => vault.instructions(),
  projectContext,
  loadAttachment: (a) => loadAttachment(store, a),
  changed: persist,
  delta: (convId, runId, stepId, text) => {
    const key = `${runId}:${stepId}`
    const d = deltas.get(key)
    if (d) d.text += text
    else deltas.set(key, { convId, runId, stepId, text })
    deltaTimer ??= setTimeout(flushDeltas, 33)
  },
  finished: (c, run, msg, files) => {
    vault.saveConversation(c)
    vault.saveRun(c, run, msg)
    if (msg.memorized) {
      if (vault.connected && store.settings.vault.autosave.memoria) vault.remember(c, msg.memorized)
      else msg.memorized = undefined
    }
    if (files.length) void vault.saveFiles(c, files).then((saved) => {
      if (saved.length) { msg.files = saved; persist(c) }
    }).catch((e) => { run.reason = `Não foi possível gravar um arquivo: ${(e as Error).message}`; persist(c) })
  }
})

const PROJECT_TEXT = 40_000

async function projectContext(p: Project): Promise<string> {
  await vault.pullProject(p)
  const out = [`Nome: ${p.name}`, p.description && `Descrição: ${p.description}`, p.instructions && `Instruções: ${p.instructions}`].filter(Boolean)
  let left = PROJECT_TEXT
  for (const f of p.files) {
    const text = f.vaultPath ? await vault.readFile(f.vaultPath) : await fs.readFile(store.blob(f.id)).then(readText, () => null)
    if (text === null) continue
    if (left <= 0) { out.push(`[arquivo “${f.name}” não incluído por falta de espaço]`); continue }
    out.push(`<arquivo_do_projeto nome="${f.name}">\n${text.slice(0, left)}${text.length > left ? '\n[… cortado por tamanho]' : ''}\n</arquivo_do_projeto>`)
    left -= text.length
  }
  return out.join('\n')
}

const settingsView = (): AppState['settings'] => ({
  ...store.settings, ais: store.settings.ais.map((a) => ({ ...a, hasKey: !!secrets.get(a.id), needsKey: catalogOf(a.catalogId).needsKey }))
})
const usageView = () => Object.fromEntries(store.settings.ais.map((a) => [a.id, meter.usage(a)]))
const settingsChanged = () => { store.saveSettings(); emit('state', { settings: settingsView(), usage: usageView() }) }

async function syncFromVault() {
  const s = store.settings
  if (!vault.connected) return
  const known = new Set([...store.summaries.map((c) => c.id), ...store.projects.map((p) => p.id), ...s.ignoredIds])
  const found = await vault.restore(known)
  store.projects.push(...found.projects)
  for (const c of found.conversations) store.saveConversation(c)
  if (found.projects.length) store.saveProjects()
  if (found.projects.length || found.conversations.length) emit('state', { projects: store.projects, conversations: store.summaries })
}

const need = async (id: string) => {
  const c = await store.conversation(id)
  if (!c) throw new Error('Conversa não encontrada.')
  return c
}
const draftKey = (d: AIDraft) => d.key?.trim() || secrets.get(d.config.id)

const http = (u: string) => { try { return ['http:', 'https:'].includes(new URL(u).protocol) } catch { return false } }

function cleanConfig(c: AIConfig): AIConfig {
  const entry = catalogOf(c.catalogId)
  const price = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null)
  const baseURL = c.baseURL?.trim() || undefined
  if (baseURL && !http(baseURL)) throw new Error('O endereço da API precisa começar com http:// ou https://.')
  if (!c.model?.trim()) throw new Error('Escolha um modelo.')
  return {
    id: c.id, catalogId: entry.id, name: c.name.trim().slice(0, 40) || entry.name, model: c.model.trim(), enabled: !!c.enabled, hue: Number(c.hue) || 0,
    web: !!c.web && entry.web, strengths: c.strengths.slice(0, 300), use: ['livre', 'poupar'].includes(c.use) ? c.use : 'normal',
    dailyTokens: price(c.dailyTokens) || null, dailyImages: price(c.dailyImages), imageModel: entry.images ? String(c.imageModel ?? '').trim() : '', priceIn: price(c.priceIn), priceOut: price(c.priceOut), ...(baseURL ? { baseURL } : {})
  }
}

type Handlers = Omit<NexusApi, 'attachFiles'> & { attachPaths(paths: string[]): ReturnType<NexusApi['attachFiles']> }

const importAll = (files: string[]) => Promise.all(files.slice(0, 10).map((f) => importAttachment(store, f)))

const api: Handlers = {
  async getState() {
    return {
      version: app.getVersion(), settings: settingsView(), catalog: CATALOG, conversations: store.summaries, projects: store.projects,
      vault: vault.status, secureStorage: Secrets.secure, usage: usageView(), imports: imports.index, spending: ledger.data, update: updater.ready
    }
  },
  async finishOnboarding() { store.settings.onboarded = true; settingsChanged() },
  async updateSettings(p) {
    const s = store.settings
    if (p.coordinatorId !== undefined) s.coordinatorId = p.coordinatorId
    if (p.approvePlan !== undefined) s.approvePlan = p.approvePlan
    if (p.autoUpdate !== undefined) s.autoUpdate = !!p.autoUpdate
    if (p.limits) {
      const lim = (v: number, min: number, max: number, old: number) => (Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : old)
      const o = s.limits
      s.limits = {
        maxSteps: Math.round(lim(p.limits.maxSteps, 1, 100, o.maxSteps)), maxCycles: Math.round(lim(p.limits.maxCycles, 1, 20, o.maxCycles)),
        maxCostUSD: lim(p.limits.maxCostUSD, 0.01, 500, o.maxCostUSD), maxMinutes: lim(p.limits.maxMinutes, 1, 600, o.maxMinutes),
        maxParallel: Math.round(lim(p.limits.maxParallel, 1, 8, o.maxParallel))
      }
    }
    settingsChanged()
  },

  async createConversation(projectId) {
    const now = Date.now()
    const c: Conversation = {
      id: uid(), title: 'Nova conversa', objective: '', projectId: store.project(projectId) ? projectId : null, createdAt: now, updatedAt: now,
      mode: 'manual', participants: null, messages: [], runs: {}, synced: {}
    }
    store.saveConversation(c)
    return c
  },
  async getConversation(id) {
    const c = await store.conversation(id)
    if (!c) return null
    // Os trechos ainda não enviados já estão nesta cópia; mandá-los depois duplicaria o texto.
    flushDeltas()
    // Abre na hora com a cópia local; se a nota foi editada no Obsidian, a tela se atualiza em seguida.
    if (!engine.isActive(id)) void vault.pullConversation(c).catch(() => {})
    return c
  },
  async updateConversation(id, p) {
    const c = await need(id)
    if (p.title?.trim()) c.title = p.title.trim().slice(0, 80)
    if (p.mode) c.mode = p.mode
    if (p.participants !== undefined) c.participants = p.participants?.length ? p.participants : null
    if (p.projectId !== undefined) c.projectId = p.projectId
    persist(c)
    if (p.title || p.projectId !== undefined) vault.saveConversation(c)
  },
  async deleteConversation(id, trashNote) {
    const c = await need(id)
    // Espera a execução encerrar, para que ela não grave a conversa de novo depois de excluída.
    engine.stop(id)
    while (engine.isActive(id)) await new Promise((r) => setTimeout(r, 20))
    await vault.flush()
    if (c.vaultPath && vault.connected) {
      if (trashNote) await shell.trashItem(vault.absolute(c.vaultPath)).catch(() => { throw new Error('Não foi possível mover a nota para a Lixeira.') })
      else store.settings.ignoredIds.push(id)
      store.saveSettings()
    }
    await store.deleteConversation(id)
    emit('state', { conversations: store.summaries })
  },

  async send(id, text, attachments) {
    const c = await need(id)
    if (!text.trim() && !attachments.length) throw new Error('Escreva uma mensagem.')
    if (!engine.isActive(id)) await vault.pullConversation(c).catch(() => false)
    engine.send(c, text.trim() || 'Analise os arquivos anexados.', attachments)
    // A pergunta já fica guardada, mesmo que a resposta falhe.
    vault.saveConversation(c)
  },
  async pause(id) { engine.pause(id) },
  async resume(id, runId) { engine.resume(await need(id), runId) },
  async stop(id) { engine.stop(id) },
  async takeOver(id) { engine.takeOver(id) },
  async approve(id, runId, steps) { engine.approve(await need(id), runId, steps) },
  async guide(id, text) { if (text.trim()) engine.guide(id, text.trim()) },

  async pickAttachments() {
    const r = await dialog.showOpenDialog(win!, { title: 'Anexar arquivos', properties: ['openFile', 'multiSelections'] })
    return r.canceled ? [] : importAll(r.filePaths)
  },
  async attachPaths(paths) { return importAll(paths) },

  async saveAI(d) {
    const c = cleanConfig(d.config)
    if (catalogOf(c.catalogId).needsKey && !draftKey(d)) throw new Error('Cole a chave de API.')
    if (d.key?.trim()) await secrets.set(c.id, d.key.trim())
    const list = store.settings.ais
    const i = list.findIndex((a) => a.id === c.id)
    if (i < 0) list.push(c)
    else list[i] = c
    settingsChanged()
  },
  async removeAI(id) {
    await secrets.set(id, null)
    store.settings.ais = store.settings.ais.filter((a) => a.id !== id)
    if (store.settings.coordinatorId === id) store.settings.coordinatorId = null
    settingsChanged()
  },
  async testAI(d) { const r = await testAI(cleanConfig(d.config), draftKey(d)); meter.unblock(d.config.id); return r },
  async accountStatus(kind) { return kind === 'claude' || kind === 'codex' ? accountStatus(kind) : { installed: false, loggedIn: false } },
  async accountSetup(kind) { if (kind === 'claude' || kind === 'codex') await accountSetup(kind) },
  async listModels(d) { return listModels(cleanConfig({ ...d.config, model: d.config.model || '-' }), draftKey(d)) },

  async transcribe(raw) {
    const wav = Buffer.from(raw)
    if (wav.length < 3200 || wav.length > 12_000_000 || wav.toString('latin1', 0, 4) !== 'RIFF') throw new Error('A gravação ficou curta demais. Fale por mais tempo.')
    // Primeiro quem costuma ter uso gratuito; se falhar, tenta a próxima.
    const ais = store.settings.ais.filter((a) => a.enabled && catalogOf(a.catalogId).voice && meter.tokensLeft(a) > 0)
      .sort((a, b) => Number(meter.usage(a).level === 'blocked') - Number(meter.usage(b).level === 'blocked') || Number(b.catalogId === 'gemini') - Number(a.catalogId === 'gemini'))
    if (!ais.length) throw new Error('Conecte o Gemini ou o ChatGPT para falar por voz.')
    const errors: string[] = []
    for (const ai of ais) try {
      const r = await transcribeAI(ai, secrets.get(ai.id), wav, AbortSignal.timeout(90_000))
      ledger.add(ai, r.cost, r.tokens)
      meter.add(ai.id, r.tokens)
      meter.unblock(ai.id)
      if (!r.text) throw new Error('Não entendi nenhuma fala na gravação.')
      return r.text
    } catch (e) {
      if (!(e instanceof AIError)) throw e
      if (e.waitMs) meter.block(ai.id, e.waitMs)
      errors.push(`${ai.name}: ${e.message}`)
    }
    throw new Error(errors.join('\n'))
  },
  async checkUpdate() { return updater.check() },
  async installUpdate() {
    if (!updater.ready) throw new Error('A atualização ainda está sendo baixada.')
    if (store.summaries.some((c) => engine.isActive(c.id))) throw new Error('As IAs ainda estão trabalhando. Espere terminarem ou interrompa antes de atualizar.')
    // Grava tudo antes: o instalador encerra o app sem esperar.
    await vault.flush()
    await store.flush()
    closing = true
    updater.install()
  },

  async importChats() {
    const r = await dialog.showOpenDialog(win!, { title: 'Escolha o arquivo de exportação', buttonLabel: 'Trazer conversas', filters: [{ name: 'Exportação do ChatGPT ou do Claude', extensions: ['zip', 'json'] }], properties: ['openFile', 'multiSelections'] })
    if (r.canceled) return null
    const p = await readExport(r.filePaths)
    const source = await imports.add(p)
    emit('state', { imports: imports.index })
    return { source, chats: p.chats.length, projects: p.projects.length }
  },
  async openImported(source, id, aiId) {
    const nid = importedId(source, id)
    if (await store.conversation(nid)) return nid
    const c = await imports.chat(source, id)
    const ai = store.settings.ais.find((a) => a.id === aiId)
    if (!c || !ai) throw new Error('Esta conversa não está mais disponível.')
    persist({
      id: nid, title: c.title.slice(0, 80), objective: c.messages[0].content.slice(0, 500), projectId: null, createdAt: c.createdAt, updatedAt: c.updatedAt,
      mode: 'manual', participants: [ai.id], runs: {}, synced: {},
      messages: c.messages.map((m) => ({ id: uid(), ...m, ...(m.role === 'ai' ? { aiId: ai.id, aiName: ai.name } : {}) }))
    })
    return nid
  },
  async bringProject(source, id) {
    const nid = importedId(source, id)
    if (store.project(nid)) return nid
    const x = await imports.project(source, id)
    if (!x) throw new Error('Este projeto não está mais disponível.')
    const p: Project = { id: nid, name: x.name.trim().slice(0, 80) || 'Projeto', description: x.description, instructions: x.instructions, createdAt: x.createdAt, files: [] }
    store.projects.push(p)
    vault.saveProject(p)
    await vault.flush()
    for (const d of x.docs) {
      const data = Buffer.from(d.content)
      const name = /\.(md|txt|csv|json)$/i.test(d.name) ? d.name : `${d.name}.md`
      const file: Project['files'][number] = { id: uid(), name, size: data.length }
      const rel = await vault.addProjectFile(p, name, data)
      if (rel) file.vaultPath = rel
      else await store.putBlob(file.id, data)
      p.files.push(file)
    }
    store.saveProjects()
    emit('state', { projects: store.projects })
    return nid
  },
  async removeImport(source) { await imports.remove(source); emit('state', { imports: imports.index }) },

  async detectVaults() {
    const base = app.getPath('appData')
    return Vault.detect([path.join(base, 'obsidian'), path.join(app.getPath('home'), '.config', 'obsidian')])
  },
  async chooseVault() {
    const r = await dialog.showOpenDialog(win!, { title: 'Escolha a pasta do seu Vault', buttonLabel: 'Usar este Vault', properties: ['openDirectory', 'createDirectory'] })
    return r.canceled ? null : r.filePaths[0]
  },
  async connectVault(p) {
    if (!path.isAbsolute(p)) throw new Error('Caminho inválido.')
    const t = await Vault.test(p)
    if (!t.ok) return t
    if (store.settings.vault.path !== p) {
      // Outro Vault: as pastas liberadas e os caminhos das notas antigas não valem mais.
      const changing = !!store.settings.vault.path
      store.settings.vault = { ...store.settings.vault, path: p, readFolders: [] }
      if (changing) {
        for (const s of store.summaries) { const c = await store.conversation(s.id); if (c) { c.vaultPath = undefined; c.synced = {}; store.saveConversation(c) } }
        for (const pr of store.projects) pr.vaultPath = undefined
      }
    }
    settingsChanged()
    await vault.open()
    await syncFromVault()
    for (const pr of store.projects) if (!pr.vaultPath) vault.saveProject(pr)
    for (const s of store.summaries) { const c = await store.conversation(s.id); if (c && !c.vaultPath) vault.saveConversation(c) }
    return t
  },
  async disconnectVault() {
    await vault.flush()
    vault.close()
    store.settings.vault = { ...store.settings.vault, path: null, readFolders: [] }
    settingsChanged()
    emit('state', { vault: vault.status })
  },
  async listVaultFolders() { return vault.connected ? vault.folders() : [] },
  async updateVault(p) {
    const v = store.settings.vault
    if (p.autosave) v.autosave = { ...v.autosave, ...p.autosave }
    if (p.readFolders) { v.readFolders = p.readFolders; await vault.flush(); await vault.open() }
    settingsChanged()
  },
  async openNote(rel) {
    const abs = vault.absolute(rel)
    if (/\.md$/i.test(abs)) await shell.openExternal(`obsidian://open?path=${encodeURIComponent(abs)}`).catch(() => shell.showItemInFolder(abs))
    else shell.showItemInFolder(abs)
  },
  async getImage(id) { return fs.readFile(store.blob(id)).then((b) => `data:image/png;base64,${b.toString('base64')}`, () => null) },
  async remember(id, text) {
    if (!vault.connected) throw new Error('Conecte um Vault para usar a memória.')
    vault.remember(await need(id), [text.trim().slice(0, 2000)], true)
  },

  async saveProject(p) {
    if (!p.name.trim()) throw new Error('Dê um nome ao projeto.')
    let cur = store.projects.find((x) => x.id === p.id)
    const fields = { name: p.name.trim().slice(0, 80), description: p.description.trim(), instructions: p.instructions.trim() }
    if (cur) Object.assign(cur, fields)
    else { cur = { id: uid(), ...fields, createdAt: Date.now(), files: [] }; store.projects.push(cur) }
    store.saveProjects()
    vault.saveProject(cur)
    emit('state', { projects: store.projects })
    return cur
  },
  async deleteProject(id) {
    const p = store.project(id)
    if (!p) return
    if (p.vaultPath) store.settings.ignoredIds.push(id)
    store.projects = store.projects.filter((x) => x.id !== id)
    for (const s of store.summaries) if (s.projectId === id) { const c = await store.conversation(s.id); if (c) { c.projectId = null; persist(c) } }
    store.saveProjects()
    store.saveSettings()
    emit('state', { projects: store.projects, conversations: store.summaries })
  },
  async addProjectFiles(id) {
    const p = store.project(id)
    if (!p) throw new Error('Projeto não encontrado.')
    const r = await dialog.showOpenDialog(win!, { title: 'Adicionar arquivos de texto ao projeto', properties: ['openFile', 'multiSelections'] })
    if (r.canceled) return
    for (const f of r.filePaths) {
      const data = await fs.readFile(f)
      const name = path.basename(f)
      if (data.length > 400_000 || data.subarray(0, 8000).includes(0)) throw new Error(`“${name}” não é um arquivo de texto de até 400 KB. Anexe-o direto em uma conversa.`)
      const file = { id: uid(), name, size: data.length } as Project['files'][number]
      const rel = await vault.addProjectFile(p, name, data)
      if (rel) file.vaultPath = rel
      else await store.putBlob(file.id, data)
      p.files.push(file)
    }
    store.saveProjects()
    emit('state', { projects: store.projects })
  },
  async removeProjectFile(id, fileId) {
    const p = store.project(id)
    const f = p?.files.find((x) => x.id === fileId)
    if (!p || !f) return
    if (f.vaultPath) {
      const yes = await approve(`Mover “${f.name}” para a Lixeira?`, 'O arquivo sai do projeto e da pasta dele no Vault. Você ainda poderá recuperá-lo na Lixeira do Windows.', 'Mover para a Lixeira', 'Cancelar')
      if (!yes) return
      const abs = vault.absolute(f.vaultPath)
      if (await fs.stat(abs).then(() => true, () => false)) await shell.trashItem(abs)
    } else await fs.rm(store.blob(f.id), { force: true })
    p.files = p.files.filter((x) => x !== f)
    store.saveProjects()
    emit('state', { projects: store.projects })
  },

  async answerApproval(id, yes) { approvals.get(id)?.(yes); approvals.delete(id); emit('approvalClosed', { id }) },
  async openExternal(url) { if (http(url)) await shell.openExternal(url) }
}

for (const ch of [...INVOKE_CHANNELS, 'attachPaths'] as const) {
  ipcMain.handle(ch, async (e, ...args): Promise<Result<unknown>> => {
    if (!win || e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame) return { ok: false, error: 'Origem não autorizada.' }
    try { return { ok: true, value: await (api[ch] as (...a: unknown[]) => Promise<unknown>)(...args) } } catch (err) {
      return { ok: false, error: (err as Error).message || 'Falha inesperada.' }
    }
  })
}

// ───────────────────────── janela ─────────────────────────
function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 820, minWidth: 720, minHeight: 520, show: false, backgroundColor: '#090c14', title: 'NEXUS AI',
    icon: path.join(here, '../../build/icon.png'), autoHideMenuBar: true,
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#8d99b3', height: 40 },
    webPreferences: { preload: path.join(here, '../preload/index.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true }
  })
  win.setMenu(null)
  win.once('ready-to-show', () => win?.show())
  win.on('closed', () => { win = null })
  win.webContents.setWindowOpenHandler(({ url }) => { if (http(url)) void shell.openExternal(url); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  if (process.env.ELECTRON_RENDERER_URL && !app.isPackaged) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(path.join(here, '../renderer/index.html'))
}

app.on('second-instance', () => { if (win?.isMinimized()) win.restore(); win?.focus() })
app.on('window-all-closed', () => app.quit())

let closing = false
app.on('before-quit', (e) => {
  if (closing || !store) return
  e.preventDefault()
  closing = true
  engine.stopAll()
  // Dá tempo de gravar o que falta, sem prender o fechamento.
  void Promise.race([
    (async () => { await new Promise((r) => setTimeout(r, 50)); await vault.flush(); await store.flush() })(),
    new Promise((r) => setTimeout(r, 4000))
  ]).finally(() => app.quit())
})

void app.whenReady().then(async () => {
  app.setAppUserModelId('ai.nexus.desktop')
  session.defaultSession.setPermissionRequestHandler((w, perm, cb, d) => {
    // Só o microfone, só para a janela do app; câmera, localização e o resto continuam negados.
    const kinds = 'mediaTypes' in d ? d.mediaTypes : undefined
    cb(perm === 'media' && w === win?.webContents && d.isMainFrame && !!kinds?.length && kinds.every((k) => k === 'audio'))
  })
  const dir = app.getPath('userData')
  store = new Store(path.join(dir, 'dados'))
  await store.load()
  imports = new Imports(path.join(dir, 'dados'))
  await imports.load()
  await secrets.load(path.join(dir, 'dados'))
  let usageTimer: NodeJS.Timeout | null = null
  const tell = () => { usageTimer = null; emit('state', { usage: usageView() }) }
  meter = new Meter(await readJSON<MeterData | undefined>(store.usageFile(), undefined), (d) => { store.saveUsage(d); usageTimer ??= setTimeout(tell, 250) })
  let spendTimer: NodeJS.Timeout | null = null
  ledger = new Ledger(await readJSON<Spending | undefined>(store.spendingFile(), undefined), (d) => { store.saveSpending(d); spendTimer ??= setTimeout(() => { spendTimer = null; emit('state', { spending: d }) }, 250) })
  // Bloqueios vencem e o dia vira sem que nenhuma chamada aconteça.
  setInterval(tell, 60_000)
  createWindow()
  updater.start()
  await vault.open().then(syncFromVault).catch((e) => console.error('Vault', e))
})
